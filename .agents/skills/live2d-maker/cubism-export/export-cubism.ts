import { createHash } from 'node:crypto';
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
import { registerRuntime } from '../expressions/export.ts';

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
const ALPHA_COMPOSITION_ATOP = 0x100;

/** Lower Cubism 5.3 Offscreen / rawBlend features into VTube Studio-compatible MOC3 v5. */
export function lowerModelForMoc3V5(model: Awaited<ReturnType<typeof buildCubismIR>>['model']) {
  const partParents = new Map(model.parts.map(p => [p.id, p.parent_id]));
  const masksByPart = new Map<string, string[]>();
  for (const off of model.offscreens) {
    if (off.masks?.length) masksByPart.set(off.part_id, [...(masksByPart.get(off.part_id) ?? []), ...off.masks]);
  }
  const maskIds = new Set<string>();
  for (const masks of masksByPart.values()) for (const id of masks) maskIds.add(id);
  for (const mesh of model.meshes) for (const id of mesh.clipBy) maskIds.add(id);

  // Index visible non-mask, non-inheritAlpha base ArtMeshes under every enclosing partId
  // so Krita inheritAlpha shadow layers clip directly to their group's base ArtMeshes in MOC3 v5.
  const basesByPart = new Map<string, typeof model.meshes>();
  for (const mesh of model.meshes) {
    const raw = (mesh as { rawBlend?: number }).rawBlend ?? 0;
    if (maskIds.has(mesh.id) || mesh.opacity <= 0 || (raw & ALPHA_COMPOSITION_ATOP) !== 0) continue;
    let cur = mesh.partId;
    while (cur) {
      let list = basesByPart.get(cur);
      if (!list) { list = []; basesByPart.set(cur, list); }
      list.push(mesh);
      cur = partParents.get(cur) ?? '';
    }
  }
  for (const list of basesByPart.values()) list.sort((a, b) => a.drawOrder - b.drawOrder);

  for (const mesh of model.meshes) {
    let cur = mesh.partId;
    while (cur) {
      const extra = masksByPart.get(cur);
      if (extra) for (const m of extra) if (m !== mesh.id && !mesh.clipBy.includes(m)) mesh.clipBy.push(m);
      cur = partParents.get(cur) ?? '';
    }
    const raw = (mesh as { rawBlend?: number }).rawBlend;
    if (raw !== undefined && (raw & ALPHA_COMPOSITION_ATOP) !== 0 && mesh.clipBy.length === 0) {
      const bases = (basesByPart.get(mesh.partId) ?? []).filter(s => s.id !== mesh.id && s.drawOrder <= mesh.drawOrder);
      for (const base of bases) if (!mesh.clipBy.includes(base.id)) mesh.clipBy.push(base.id);
    }
    delete (mesh as { rawBlend?: number }).rawBlend;
  }
  model.offscreens = [];
}

async function encode(root: string, run: TaskRun, options: CubismOptions): Promise<Package> {
  const { sources, report } = await inspect(root, run, options);
  if (options.format === 'cmo3' && sources.expressionsRuntime) {
    // 编辑器工程保存模型本体；表情差分属于运行时产物。
    report.diagnostics.push({ severity: 'loss', code: 'EXPRESSIONS_CMO3',
      message: '表情差分只写入 moc3 运行包；cmo3 工程不包含 exp3 文件' });
    report.hasLoss = true;
    report.ok = false;
  }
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
    if (options.format === 'moc3') lowerModelForMoc3V5(ir.model);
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
    // 表情差分随运行包注册；热键与本工作台配置写入扩展元数据。
    if (sources.expressionsRuntime) {
      registerRuntime(metadata, sources.expressionsRuntime);
      for (const [path, document] of Object.entries(sources.expressionsRuntime.files)) {
        files[path] = Buffer.from(JSON.stringify(document, null, 2));
      }
    }
    for (const texture of result.textures!) files[texture.package_path] = ir.pngs.get(texture.asset_id)!;
    const cdi = { Version: 3, Parameters: ir.model.parameters.map(item => ({ Id: item.runtime_id, Name: item.name, GroupId: '' })),
      ParameterGroups: [], Parts: ir.model.parts.map(item => ({ Id: item.runtime_id, Name: item.name })) };
    files[references.DisplayInfo] = Buffer.from(JSON.stringify(cdi, null, 2));
    if (ir.physics) files[references.Physics] = Buffer.from(JSON.stringify(ir.physics, null, 2));
    if (ir.vtube) {
      const modelId = createHash('md5').update(options.name).digest('hex');
      const vts = {
        Version: 1,
        Name: ir.vtube.Name || options.name,
        ModelID: modelId,
        FileReferences: {
          Icon: '',
          Model: options.name + '.model3.json',
          IdleAnimation: '',
          IdleAnimationWhenTrackingLost: '',
        },
        PhysicsSettings: {
          Use: Boolean(ir.physics),
          UseLegacyPhysics: false,
          Live2DPhysicsFPS: 3,
          PhysicsStrength: 50,
          WindStrength: 0,
          DraggingPhysicsStrength: 10,
        },
        ParameterSettings: ir.vtube.ParameterSettings.map(s => ({
          Folder: '',
          Name: s.Name || s.OutputLive2D,
          Input: s.Input,
          InputRangeLower: s.InputRangeLower,
          InputRangeUpper: s.InputRangeUpper,
          OutputRangeLower: s.OutputRangeLower,
          OutputRangeUpper: s.OutputRangeUpper,
          ClampInput: Boolean(s.ClampInput),
          ClampOutput: Boolean(s.ClampOutput),
          UseBlinking: Boolean(s.UseBlinking),
          UseBreathing: Boolean(s.UseBreathing),
          OutputLive2D: s.OutputLive2D,
          Smoothing: s.Smoothing ?? 0,
          Minimized: Boolean(s.Minimized),
        })),
        Hotkeys: [],
      };
      // 表情验收已合并既有映射；存在时使用合并结果，避免差分参数丢失。
      const vtube = sources.expressionsRuntime?.vtube ?? vts;
      files[options.name + '.vtube.json'] = Buffer.from(JSON.stringify(vtube, null, 2));
    } else if (sources.expressionsRuntime?.vtube) {
      files[options.name + '.vtube.json'] = Buffer.from(JSON.stringify(sources.expressionsRuntime.vtube, null, 2));
    }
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
