import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { zipSync } from 'fflate';
import { acquireTaskLock, directoryFor, readRun, taskStatus, type TaskRun } from '../workflow/state.ts';
import { completeRun, sourceFile } from '../workflow/export.ts';
import { workflowKrita } from '../workflow/krita.ts';
import { buildCubismIR } from './ir-builder.ts';
import { readCubismSources, type Diagnostic } from './sources.ts';
import { runCubismWasm, type Format } from './wasm-runner.ts';
import { packCubismTextures } from './texture-atlas.ts';
import type { Mode } from './poses.ts';

export type CubismOptions = { name: string; dir?: string; format: Format; deformerMode: Mode;
  keepNativeRanges?: boolean; allowLoss?: boolean; krita?: string };
type Report = ReturnType<typeof reportFor>;

export class CubismPolicyError extends Error {
  readonly report: Report;
  constructor(report: Report) {
    super(report.hasBlocker ? 'Cubism 导出存在阻塞项' : 'Cubism 导出有转换损失，需要明确确认');
    this.report = report;
  }
}

export function cubismChoices(format = 'cmo3', deformerMode = 'hybrid'): { format: Format; deformerMode: Mode } {
  if (format !== 'cmo3' && format !== 'moc3') throw Error('format 须为 cmo3 或 moc3');
  if (deformerMode !== 'hybrid' && deformerMode !== 'bake' && deformerMode !== 'fit') throw Error('deformer-mode 须为 hybrid、bake 或 fit');
  return { format, deformerMode };
}

function reportFor(diagnostics: Diagnostic[], model: Awaited<ReturnType<typeof buildCubismIR>>['model'], layers = model.assets.length) {
  const hasLoss = diagnostics.some(item => item.severity === 'loss'), hasBlocker = diagnostics.some(item => item.severity === 'blocker');
  return { ok: !hasBlocker && !hasLoss, hasLoss, hasBlocker, diagnostics,
    summary: { canvas: [model.width, model.height], layers, textures: model.assets.length, parts: model.parts.length,
      meshes: model.meshes.length, parameters: model.parameters.length, deformers: model.deformers.length, physics: Boolean(model.physics) } };
}

async function withTask<T>(options: CubismOptions, action: (root: string, run: TaskRun) => Promise<T>) {
  const path = directoryFor(options), info = await lstat(path);
  if (info.isSymbolicLink() || !info.isDirectory()) throw Error('任务必须是实际目录');
  const root = await realpath(path);
  await sourceFile(root, 'run.json');
  const status = await taskStatus(options);
  if (status.runnerAlive || status.lockHeld) throw Error('任务仍在运行或被占用，请在任务结束后导出');
  if (!completeRun(await readRun(root))) throw Error('Cubism 导出需要已完成的正式任务');
  const unlock = await acquireTaskLock(root);
  try {
    const run = await readRun(root);
    if (!run || !completeRun(run)) throw Error('任务状态已改变，请刷新后再导出');
    return await action(root, run);
  } finally {
    await unlock();
  }
}

const mergeDiagnostics = (source: Diagnostic[], codec: (Diagnostic & { object_id?: string })[] = []) =>
  [...source, ...codec.map(item => ({ severity: item.severity, code: item.code, message: item.message, objectId: item.object_id }))];

async function inspect(root: string, run: TaskRun, options: CubismOptions) {
  const sources = await readCubismSources(root, run);
  const draft = await buildCubismIR(sources, options.deformerMode, Boolean(options.keepNativeRanges));
  const result = draft.diagnostics.some(item => item.severity === 'blocker') ? undefined : await runCubismWasm({
    operation: 'inspect', format: options.format, name: options.name, model: draft.model, allowLoss: options.allowLoss === true,
  });
  return { sources, report: reportFor(mergeDiagnostics(draft.diagnostics, result?.diagnostics), draft.model) };
}

export const inspectCubism = (options: CubismOptions) => withTask(options, async (root, run) => (await inspect(root, run, options)).report);

type Package = { files: Record<string, Uint8Array>; bytes: Uint8Array; report: Report };

/**
 * 生成 Cubism 标准参数分组：眨眼与口型同步。
 * 只有模型实际包含对应参数时才写入，避免无效引用。
 * @param ids 模型参数 ID
 * @returns model3.json 的 Groups 条目
 */
export function standardParameterGroups(ids: Iterable<string>) {
  const runtime = new Set(ids);
  const groups: { Target: 'Parameter'; Name: string; Ids: string[] }[] = [];
  if (runtime.has('ParamEyeLOpen') && runtime.has('ParamEyeROpen')) {
    groups.push({ Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen', 'ParamEyeROpen'] });
  }
  if (runtime.has('ParamMouthOpenY')) {
    groups.push({ Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] });
  }
  return groups;
}
async function encode(root: string, run: TaskRun, options: CubismOptions): Promise<Package> {
  const { sources, report } = await inspect(root, run, options);
  if (report.hasBlocker || report.hasLoss && !options.allowLoss) throw new CubismPolicyError(report);
  const executable = options.krita || run.krita;
  if (!executable) throw Error('导出绘制图层需要 Krita，请在全局设置选择 Krita 或传入 --krita');
  const { executable: krita } = await workflowKrita(executable);
  const temporary = await mkdtemp(join(tmpdir(), 'astra-cubism-'));
  const before = await lstat(sources.document);
  try {
    const ir = await buildCubismIR(sources, options.deformerMode, Boolean(options.keepNativeRanges), { directory: temporary, krita });
    const after = await lstat(sources.document);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw Error('KRA 在导出期间发生变化，请重新预检');
    const upstream = reportFor(ir.diagnostics, ir.model);
    if (upstream.hasBlocker || upstream.hasLoss && !options.allowLoss) throw new CubismPolicyError(upstream);
    const layers = ir.model.assets.length;
    await packCubismTextures(ir);
    const result = await runCubismWasm({ operation: 'encode', format: options.format, name: options.name, model: ir.model,
      allowLoss: options.allowLoss === true }, ir.model.assets.map(asset => ir.pngs.get(asset.id)!));
    const final = reportFor(mergeDiagnostics(ir.diagnostics, result.diagnostics), ir.model, layers);
    if (final.hasBlocker || final.hasLoss && !options.allowLoss) throw new CubismPolicyError(final);
    if (!result.bytes.length) throw Error('Cubism 编码器未返回产物');
    if (options.format === 'cmo3') return { files: { [options.name + '.cmo3']: result.bytes }, bytes: result.bytes, report: final };
    const files: Record<string, Uint8Array> = { [options.name + '.moc3']: result.bytes };
    const metadata = JSON.parse(result.model3!);
    const references = metadata.FileReferences;
    references.Moc = options.name + '.moc3';
    references.DisplayInfo = options.name + '.cdi3.json';
    if (ir.physics) references.Physics = options.name + '.physics3.json';
    // 标准参数分组让 Cubism / VTube Studio 直接驱动眨眼与口型同步。
    const groups = Array.isArray(metadata.Groups) ? metadata.Groups : [];
    groups.push(...standardParameterGroups(ir.model.parameters.map(item => item.runtime_id)));
    if (groups.length) metadata.Groups = groups;
    for (const texture of result.textures!) files[texture.package_path] = ir.pngs.get(texture.asset_id)!;
    const cdi = { Version: 3, Parameters: ir.model.parameters.map(item => ({ Id: item.runtime_id, Name: item.name, GroupId: '' })),
      ParameterGroups: [], Parts: ir.model.parts.map(item => ({ Id: item.runtime_id, Name: item.name })) };
    files[references.DisplayInfo] = Buffer.from(JSON.stringify(cdi, null, 2));
    if (ir.physics) files[references.Physics] = Buffer.from(JSON.stringify(ir.physics, null, 2));
    if (ir.vtube) files[options.name + '.vtube.json'] = Buffer.from(JSON.stringify(ir.vtube, null, 2));
    files[options.name + '.model3.json'] = Buffer.from(JSON.stringify(metadata, null, 2));
    return { files, bytes: zipSync(files, { level: 0 }), report: final };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export const buildCubism = (options: CubismOptions) => withTask(options, (root, run) => encode(root, run, options));

const inside = (root: string, file: string) => {
  const local = relative(root, file);
  return !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep);
};
async function resolvedDestination(path: string): Promise<string> {
  const parent = dirname(path);
  if (parent === path) return realpath(path);
  try { return await realpath(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (await lstat(path).then(() => true, () => false)) throw Error('导出路径不能经过失效的符号链接');
    return resolve(await resolvedDestination(parent), relative(parent, path));
  }
}

export async function exportCubism(options: CubismOptions & { output: string }) {
  return withTask(options, async (root, run) => {
    const output = resolve(options.output), physical = await resolvedDestination(output);
    if ([output, physical].some(path => inside(root, path) || inside(path, root))) throw Error('导出位置不能覆盖或嵌入原任务目录');
    if (await lstat(output).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false; })) {
      throw Error('导出位置已存在：' + output);
    }
    if (options.format === 'cmo3' && !output.toLowerCase().endsWith('.cmo3')) throw Error('编辑器工程须使用 .cmo3 扩展名');
    const artifact = await encode(root, run, options);
    await mkdir(dirname(physical), { recursive: true });
    if (options.format === 'cmo3' || output.toLowerCase().endsWith('.zip')) {
      const temporary = await mkdtemp(join(dirname(physical), '.astra-cubism-'));
      try {
        const file = join(temporary, 'artifact');
        await writeFile(file, artifact.bytes);
        await link(file, physical);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    } else {
      await mkdir(physical);
      try {
        for (const [path, bytes] of Object.entries(artifact.files)) {
          const file = join(physical, path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, bytes, { flag: 'wx' });
        }
      } catch (error) {
        await rm(physical, { recursive: true, force: true });
        throw error;
      }
    }
    return { output, files: Object.keys(artifact.files).length, bytes: artifact.bytes.length, report: artifact.report };
  });
}

export async function inspectCubismArtifact(path: string, format: Format) {
  return runCubismWasm<Record<string, unknown>>({ operation: 'roundtrip', name: '', format, allowLoss: false }, [await readFile(path)]);
}
