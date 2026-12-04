import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { exportCompletedRun } from './export.ts';
import { directoryFor } from './state.ts';

export function parseExportArguments(args: string[]) {
  const { values } = parseArgs({ args, options: { name: { type: 'string' }, dir: { type: 'string' },
    output: { type: 'string' }, alias: { type: 'string', multiple: true }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, strict: true });
  if (values.help) return undefined;
  if (!values.name) throw new Error('请提供 --name <任务名>。');
  directoryFor({ name: values.name, dir: values.dir });
  return { name: values.name, dir: values.dir, output: resolve(values.output ?? values.name + '.zip'), aliases: values.alias?.map(alias => resolve(alias)), json: values.json };
}
export async function main(args = process.argv.slice(2)) {
  const options = parseExportArguments(args);
  if (!options) {
    console.log([
      'pnpm export --name <任务名> [--dir <运行根目录>] [--output <目录或.zip>] [--alias <旧任务目录>]... [--json]',
      '任务停止运行后可导出。静态路线须完成阴影，--live 路线还须完成头部九轴。',
      '默认在当前目录生成 <任务名>.zip。输出路径须尚不存在。',
      '--dir 指定自定义运行根目录。--alias 将旧任务目录的路径转换为包内相对路径。',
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
