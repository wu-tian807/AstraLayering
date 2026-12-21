import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { CubismPolicyError, cubismChoices, exportCubism, inspectCubism } from './export-cubism.ts';

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    name: { type: 'string' }, dir: { type: 'string' }, output: { type: 'string' }, krita: { type: 'string' },
    format: { type: 'string' }, 'deformer-mode': { type: 'string' }, 'keep-native-ranges': { type: 'boolean' },
    'inspect-only': { type: 'boolean' }, json: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    console.log([
      'pnpm export --name <任务名> [--dir <运行根目录>] [--output <.cmo3、.zipzi、.zip 或目录>]',
      '  [--format cmo3|moc3|zipzi] [--deformer-mode hybrid|bake|fit] [--keep-native-ranges]',
      '  [--inspect-only] [--krita <可执行路径>] [--json]',
    ].join('\n'));
    return;
  }
  if (!values.name) throw Error('请提供 --name <任务名>');
  const options = { name: values.name, dir: values.dir, krita: values.krita,
    ...cubismChoices(values.format, values['deformer-mode']),
    keepNativeRanges: values['keep-native-ranges'] };
  const output = resolve(values.output ?? values.name + (options.format === 'moc3' ? '.zip' : '.' + options.format));
  try {
    const result = values['inspect-only'] ? await inspectCubism(options) : await exportCubism({ ...options, output });
    const report = 'report' in result ? result.report : result;
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else {
      if ('output' in result) console.log('已导出 ' + result.output);
      for (const item of report.diagnostics) {
        if (item.code === 'ICON_SKIPPED') console.warn(item.message);
        else if (item.severity !== 'info') console.log(`[${item.severity}] ${item.code} ${item.message}`);
      }
      if (values['inspect-only'] && report.ok) console.log('预检通过');
    }
    if (values['inspect-only'] && !report.ok) process.exitCode = 1;
  } catch (error) {
    if (error instanceof CubismPolicyError && values.json) {
      console.log(JSON.stringify({ error: error.message, report: error.report }, null, 2));
    } else if (error instanceof CubismPolicyError) {
      console.error(error.message);
      for (const item of error.report.diagnostics) console.error(`[${item.severity}] ${item.code} ${item.message}`);
    } else throw error;
    process.exitCode = 1;
  }
}

if (import.meta.main) main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
