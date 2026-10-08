import { normalizePath } from '../../workspace/pathUtils';
import { renderOfficeTemplate } from './templateEngine';
import type { BatchTemplateJob } from './templateTypes';

export const batchGenerateOfficeDocs = async (job: BatchTemplateJob) => {
  const generated: Awaited<ReturnType<typeof renderOfficeTemplate>>[] = [];
  for (const item of job.items) {
    const outputPath = normalizePath(`${job.outputDir}/${item.filename}`);
    const one = await renderOfficeTemplate({
      templatePath: job.templatePath,
      outputPath,
      variables: item.variables,
    });
    generated.push(one);
  }
  return { generated };
};
