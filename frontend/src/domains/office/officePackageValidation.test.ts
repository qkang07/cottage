import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { validateOfficePackage } from './officePackageValidation';

const pack = async (parts: Record<string, string | Uint8Array>) => {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(parts)) zip.file(name, data);
  return zip.generateAsync({ type: 'uint8array' });
};

describe('Office WASM input boundaries', () => {
  it('allows a PPT native-chart workbook but rejects an embedded macro workbook', async () => {
    const workbook = await pack({ 'xl/workbook.xml': '<workbook/>' });
    await expect(validateOfficePackage(await pack({ 'ppt/presentation.xml': '<presentation/>', 'ppt/embeddings/chart.xlsx': workbook }), 'pptx')).resolves.toBeUndefined();
    const macro = await pack({ 'xl/workbook.xml': '<workbook/>', 'xl/vbaProject.bin': 'macro' });
    await expect(validateOfficePackage(await pack({ 'ppt/presentation.xml': '<presentation/>', 'ppt/embeddings/chart.xlsx': macro }), 'pptx')).rejects.toThrow('宏');
  });
  it('rejects a mismatched format and external field resources', async () => {
    await expect(validateOfficePackage(await pack({ 'xl/workbook.xml': '<workbook/>' }), 'docx')).rejects.toThrow('扩展名');
    await expect(validateOfficePackage(await pack({ 'word/document.xml': '<document>INCLUDETEXT</document>' }), 'docx')).rejects.toThrow('外部内容');
  });
  it('counts nested workbook expansion against the same budget', async () => {
    const workbook = await pack({ 'xl/workbook.xml': '<workbook/>' });
    await expect(validateOfficePackage(await pack({ 'ppt/presentation.xml': '<presentation/>', 'ppt/embeddings/chart.xlsx': workbook }), 'pptx', undefined, { remaining: workbook.length + '<presentation/>'.length })).rejects.toThrow('展开总大小');
  });
  it('rejects oversized declared contents before decompression', async () => {
    const bytes = await pack({ 'word/document.xml': '<document/>' });
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < bytes.length - 46; i++) {
      if (view.getUint32(i, true) === 0x02014b50) { view.setUint32(i + 24, 129 * 1024 * 1024, true); break; }
    }
    await expect(validateOfficePackage(bytes, 'docx')).rejects.toThrow('展开总大小');
  });
});
