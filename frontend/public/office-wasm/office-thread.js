/* Executed by LibreOffice in its UNO worker, after zeta.js. */
Module.zetajs.then(zeta => {
  const css = zeta.uno.com.sun.star;
  const desktop = css.frame.Desktop.create(zeta.getUnoComponentContext());
  const property = (Name, Value) => new css.beans.PropertyValue({ Name, Value });
  const port = zeta.mainPort;
  let used = false;
  port.onmessage = event => {
    if (used || event.data?.type !== 'convert') return;
    used = true;
    let model;
    try {
      const format = event.data.format;
      const filter = { docx: 'writer_pdf_Export', pptx: 'impress_pdf_Export', xlsx: 'calc_pdf_Export' }[format];
      if (!filter) throw new Error('不支持的文档格式');
      model = desktop.loadComponentFromURL(`file:///tmp/input.${format}`, '_blank', 0, [
        property('Hidden', true), property('ReadOnly', true),
        property('MacroExecutionMode', new zeta.Any(zeta.type.short, 0)),
        property('UpdateDocMode', new zeta.Any(zeta.type.short, 0)),
      ]);
      if (!model) throw new Error('无法打开文档（格式不支持、损坏或需要密码）');
      const data = format === 'pptx' ? [
        property('ExportHiddenSlides', true), property('ExportNotesPages', false), property('ExportOnlyNotesPages', false),
      ] : [];
      model.storeToURL('file:///tmp/output.pdf', [
        property('Overwrite', true), property('FilterName', filter),
        property('FilterData', new zeta.Any(zeta.type.sequence(zeta.type.struct(css.beans.PropertyValue)), data)),
      ]);
      port.postMessage({ type: 'converted', slideMode: format === 'pptx' ? 'all-slides-no-notes' : undefined });
    } catch (error) {
      let message = error?.message || String(error);
      try { message = zeta.fromAny(zeta.catchUnoException(error)).Message || message; } catch { /* ordinary JS error */ }
      port.postMessage({ type: 'error', error: message });
    } finally {
      try { model?.close(true); } catch { /* iframe disposal also releases the model */ }
    }
  };
  port.postMessage({ type: 'ready' });
});
