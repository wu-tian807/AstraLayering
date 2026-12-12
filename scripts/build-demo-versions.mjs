// Build independent, movable projects from one full export and its historical differences.
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { exportCompletedRun } from '../.agents/skills/live2d-maker/workflow/export.ts';
import { safeTaskPath } from '../.agents/skills/live2d-maker/shared/task-paths.ts';

const demos = resolve(import.meta.dirname, '../demos');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async (root, path) => JSON.parse(await readFile(await safeTaskPath(root, path), 'utf8'));

async function put(root, path, bytes) {
  if (path.split('/').some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part))) throw Error('无效的示例路径 ' + path);
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: 'wx' });
}

async function transfer(from, into, path, expected, target = path) {
  const bytes = await readFile(await safeTaskPath(from, path));
  if (bytes.length !== expected.bytes || sha(bytes) !== expected.sha256) throw Error('示例文件校验失败 ' + path);
  await put(into, target, bytes);
}

export function inheritedFiles(manifest, delta) {
  const shared = {};
  const digest = createHash('sha256');
  for (const path of Object.keys(manifest.files).sort()) {
    if (Object.hasOwn(delta.files, path)) continue;
    const marker = path.endsWith('/.completed') && !/^(?:body-)?nine-axis\//.test(path);
    if (!marker && !delta.inherit.some(p => p.endsWith('/') ? path.startsWith(p) : path === p)) continue;
    shared[path] = manifest.files[path];
    digest.update(path + '\0' + shared[path].sha256 + '\n');
  }
  if (digest.digest('hex') !== delta.inheritedSha256) throw Error('共享依赖已变化，请核对旧版依赖 ' + delta.base);
  return shared;
}

async function buildPair(name, output, work) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw Error('无效的示例名');
  const old = name + '-old', base = join(demos, name), changes = join(demos, old);
  const manifest = await json(base, 'manifest.json'), delta = await json(changes, 'delta.json');
  if (manifest.name !== name || delta.version !== 1 || delta.base !== name || !delta.run.archive) throw Error('示例版本不匹配 ' + name);
  const shared = inheritedFiles(manifest, delta);
  const current = join(output, name), previous = join(work, old);
  for (const [path, entry] of Object.entries(manifest.files)) {
    await transfer(base, current, path, entry);
    if (Object.hasOwn(shared, path)) await transfer(current, previous, path, entry);
  }
  await put(current, 'manifest.json', Buffer.from(JSON.stringify(manifest) + '\n'));
  for (const [path, entry] of Object.entries(delta.files)) {
    if (!/^(?:body-)?nine-axis\//.test(path) || entry.sha256 === manifest.files[path]?.sha256) throw Error('无效的旧版差异 ' + path);
    await transfer(changes, previous, path, entry);
  }
  for (const [target, source] of Object.entries(delta.copies)) {
    await transfer(previous, previous, source, delta.files[source], target);
  }
  await put(previous, 'run.json', Buffer.from(JSON.stringify(delta.run, null, 2) + '\n'));
  const result = await exportCompletedRun({ name: old, dir: work, output: join(output, old) });
  if (result.warnings.length) throw Error(result.warnings.join('\n'));
  const built = await json(result.output, 'manifest.json');
  for (const [path, entry] of Object.entries({ ...shared, ...delta.files })) {
    // transfer verified the original bytes. Older archives may still use indented JSON.
    const expected = path.endsWith('.json') ? sha(JSON.stringify(await json(previous, path)) + '\n') : entry.sha256;
    if (built.files[path]?.sha256 !== expected) throw Error('旧版导出丢失或改变依赖 ' + path);
  }
  for (const [path, source] of Object.entries(delta.copies)) {
    if (built.files[path]?.sha256 !== delta.files[source].sha256) throw Error('旧版导出缺少画稿 ' + path);
  }
}

export async function buildDemoVersions(output, name) {
  const target = resolve(output);
  if (await lstat(target).then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false; })) throw Error('输出目录已存在 ' + target);
  const names = name ? [name] : (await readdir(demos)).filter(n => n.endsWith('-old')).map(n => n.slice(0, -4));
  await mkdir(dirname(target), { recursive: true });
  const work = await mkdtemp(join(dirname(target), '.demo-versions-'));
  try {
    const ready = join(work, 'ready');
    for (const base of names) await buildPair(base, ready, work);
    await rename(ready, target);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { output: { type: 'string' }, name: { type: 'string' } } });
  if (!values.output) throw Error('请指定 --output <新目录>，可选 --name <示例名>');
  await buildDemoVersions(values.output, values.name);
  console.log('已构建新旧示例', resolve(values.output));
}
