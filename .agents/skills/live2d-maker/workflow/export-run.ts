import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { exportCompletedRun } from './export.ts';
import { directoryFor } from './state.ts';
import { resolveRunsDirectory } from '../shared/paths.ts';

export function parseExportArguments(args: string[]) {
  const { values } = parseArgs({ args, options: { name: { type: 'string' }, dir: { type: 'string' },
    output: { type: 'string' }, alias: { type: 'string', multiple: true }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, strict: true });
  if (values.help) return undefined;
  if (!values.name) throw new Error('请提供 --name <任务名>。');
  directoryFor({ name: values.name, dir: values.dir });
  // The workbench cannot open projects inside the skill, where pnpm runs.
  const output = values.output ?? resolve(resolveRunsDirectory(values.dir), '..', 'demos', values.name);
  return { name: values.name, dir: values.dir, output: resolve(output), json: values.json };
}
export async function main(args = process.argv.slice(2)) {
  // All model formats use the same parser, preflight and exporter.
  if (args.some(arg => arg === '--format' || arg.startsWith('--format='))) {
    return (await import('../cubism-export/cli.ts')).main(args);
  }
  const options = parseExportArguments(args);
  if (!options) {
    console.log([
      'pnpm export --name <任务名> [--dir <运行根目录>] [--output <目录或.zip>] [--json]',
      '任务停止运行后可导出。静态路线须完成阴影，--live 路线还须完成所选模型阶段，完整流程止于待机动画。',
      '默认在运行根目录的同级 demos/<任务名> 生成只读成果文件夹。输出路径须尚不存在。',
      '加 --format moc3 导出运行时包，--format cmo3 或 --format zipzi 导出对应的可编辑工程。',
      '--json 输出路径、文件数、产物字节数和警告。',
    ].join('\n'));
    return;
  }
  const result = await exportCompletedRun(options);
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`已导出 ${result.output}\n${result.files} 个文件，产物共 ${result.bytes} 字节。`);
    for (const warning of result.warnings) console.warn(warning);
  }
}
if (import.meta.main) main().catch(error => { console.error((error as Error).message); process.exitCode = 1; });
