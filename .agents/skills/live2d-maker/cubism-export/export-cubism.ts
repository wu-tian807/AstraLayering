import { createHash } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { zipSync, type Zippable } from 'fflate';
import { acquireTaskLock, directoryFor, readRun, type TaskRun } from '../workflow/state.ts';
import { assertExportReady, exportableRun, exportDestination, sourceFile } from '../workflow/export.ts';
import { workflowKrita } from '../workflow/krita.ts';
import { canAppear, lowerShadowMasks } from './shadow-masks.ts';
import { buildCubismIR } from './ir-builder.ts';
import { readCubismSources, type Diagnostic } from './sources.ts';
import { runCubismWasm, type Format } from './wasm-runner.ts';
import { packCubismTextures } from './texture-atlas.ts';
import { runtimeIcon } from './runtime-icon.ts';
import { hotkeyFile, mergeIdleMotions, standardParameterGroups, triggerFile } from '../shared/deformer/motion.js';
import { resolveExpressionFade } from '../shared/deformer/expression.js';
import type { VTubeDocument, MotionRef, Motion3Document } from '../shared/deformer/types.js';
import type { Mode } from './poses.ts';

export type CubismOptions = { name: string; dir?: string; format: Format; deformerMode: Mode;
  keepNativeRanges?: boolean; krita?: string };
type Report = ReturnType<typeof reportFor>;

export class CubismPolicyError extends Error {
  readonly report: Report;
  constructor(report: Report) {
    super('模型导出失败：' + report.diagnostics.filter(d => d.severity === 'blocker').map(d => d.message).join('、'));
    this.report = report;
  }
}

export function cubismChoices(format = 'cmo3', deformerMode = 'hybrid'): { format: Format; deformerMode: Mode } {
  if (format !== 'cmo3' && format !== 'moc3' && format !== 'zipzi') throw Error('format 须为 cmo3、moc3 或 zipzi');
  if (deformerMode !== 'hybrid' && deformerMode !== 'bake' && deformerMode !== 'fit') throw Error('deformer-mode 须为 hybrid、bake 或 fit');
  return { format, deformerMode };
}

function reportFor(diagnostics: Diagnostic[], model: Awaited<ReturnType<typeof buildCubismIR>>['model'], layers = model.assets.length) {
  // The upstream codec labels omitted channels as losses. Never publish an incomplete model.
  const issues = diagnostics.map(d => d.severity === 'loss' ? { ...d, severity: 'blocker' as const } : d);
  const hasBlocker = issues.some(item => item.severity === 'blocker');
  return { ok: !hasBlocker, hasBlocker, diagnostics: issues,
    summary: { canvas: [model.width, model.height], layers, textures: model.assets.length, parts: model.parts.length,
      meshes: model.meshes.length, parameters: model.parameters.length, deformers: model.deformers.length, physics: Boolean(model.physics) } };
}

async function withTask<T>(options: CubismOptions, action: (root: string, run: TaskRun) => Promise<T>) {
  const path = directoryFor(options), info = await lstat(path);
  if (info.isSymbolicLink() || !info.isDirectory()) throw Error('任务必须是实际目录');
  const root = await realpath(path);
  await sourceFile(root, 'run.json');
  await assertExportReady(root, '模型导出需要已完成的正式任务');
  const unlock = await acquireTaskLock(root);
  try {
    const run = await exportableRun(root, await readRun(root));
    if (!run) throw Error('任务状态已改变，请刷新后再导出');
    return await action(root, run);
  } finally {
    await unlock();
  }
}

const mergeDiagnostics = (source: Diagnostic[], codec: (Diagnostic & { object_id?: string })[] = []) =>
  [...source, ...codec.map(item => ({ severity: item.severity, code: item.code, message: item.message, objectId: item.object_id }))];

function lowerRuntime(ir: RuntimeIR, sources: Awaited<ReturnType<typeof readCubismSources>>, format: Format) {
  if (format !== 'moc3') return;
  lowerModelForMoc3V5(ir.model);
  if (sources.rig) lowerShadowMasks(ir.model, sources.rig.layers, sources.shadows, ir.diagnostics);
}

async function inspect(root: string, run: TaskRun, options: CubismOptions) {
  const sources = await readCubismSources(root, run);
  const draft = await buildCubismIR(sources, options.deformerMode, Boolean(options.keepNativeRanges));
  lowerRuntime(draft, sources, options.format);
  const result = draft.diagnostics.some(item => item.severity === 'blocker') ? undefined : await processModel('inspect', options, draft);
  return { sources, report: reportFor(mergeDiagnostics(draft.diagnostics, result?.diagnostics), draft.model) };
}

export const inspectCubism = (options: CubismOptions) => withTask(options, async (root, run) => (await inspect(root, run, options)).report);

type Package = { files: Record<string, Uint8Array>; bytes: Uint8Array; report: Report };

export { standardParameterGroups };

const ALPHA_COMPOSITION_ATOP = 0x100;

/** Lower Cubism 5.3 Offscreen / rawBlend features into VTube Studio-compatible MOC3 v5. */
export function lowerModelForMoc3V5(model: Awaited<ReturnType<typeof buildCubismIR>>['model']) {
  const partParents = new Map(model.parts.map(p => [p.id, p.parent_id]));
  const masksByPart = new Map<string, string[]>();
  for (const off of model.offscreens) {
    if (off.masks?.length) masksByPart.set(off.part_id, [...(masksByPart.get(off.part_id) ?? []), ...off.masks]);
  }
  const groupMaskIds = new Set<string>();
  for (const masks of masksByPart.values()) for (const id of masks) groupMaskIds.add(id);
  const owners = new Map(model.meshes.map(mesh => [mesh.id, mesh.partId]));
  function inGroup(id: string, group: string) {
    for (let part = owners.get(id); part; part = partParents.get(part)) if (part === group) return true;
    return false;
  }

  // A visible base can supply both an explicit clipBy and the inherited alpha
  // of other shadows in its own group or any enclosing group.
  const basesByPart = new Map<string, typeof model.meshes>();
  for (const mesh of model.meshes) {
    const raw = (mesh as { rawBlend?: number }).rawBlend ?? 0;
    if (groupMaskIds.has(mesh.id) || !canAppear(mesh) || (raw & ALPHA_COMPOSITION_ATOP) !== 0) continue;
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
    const raw = mesh.rawBlend ?? 0;
    const inherits = (raw & ALPHA_COMPOSITION_ATOP) !== 0;
    let cur = mesh.partId;
    while (cur) {
      const extra = masksByPart.get(cur);
      if (extra && !groupMaskIds.has(mesh.id)) {
        // Cubism combines the raw mask textures by union. A receiver inside
        // this group is itself clipped by the group aperture. Adding its raw
        // silhouette would reopen the aperture as the receiver moves behind it.
        if (inherits && !mesh.invertMask && mesh.clipBy.every(id => inGroup(id, cur))) {
          mesh.clipBy = [...extra];
        } else {
          for (const m of extra) if (!mesh.clipBy.includes(m)) mesh.clipBy.push(m);
        }
      }
      cur = partParents.get(cur) ?? '';
    }
    if (inherits && mesh.clipBy.length === 0 && !groupMaskIds.has(mesh.id)) {
      const bases = (basesByPart.get(mesh.partId) ?? []).filter(s => s.id !== mesh.id && s.drawOrder <= mesh.drawOrder);
      for (const base of bases) if (!mesh.clipBy.includes(base.id)) mesh.clipBy.push(base.id);
    }
    delete mesh.rawBlend;
  }
  model.offscreens = [];
}

type RuntimeIR = Awaited<ReturnType<typeof buildCubismIR>>;
type RuntimeMotions = { idle?: string; triggers: { file: string; name: string; ref?: MotionRef }[] };
type RuntimeExpressions = { file: string; name: string }[];
const iconFile = 'icon.png';

// Keep the source clips immutable. A manifest may alias a single document
// under multiple IDs, each with its own fade and loop settings.
function motionDocument(ref: MotionRef, doc: Motion3Document): Motion3Document {
  return { ...doc, Meta: { ...doc.Meta, Loop: ref.loop ?? ref.role === 'idle',
    ...(ref.fadeIn !== undefined && { FadeInTime: ref.fadeIn }),
    ...(ref.fadeOut !== undefined && { FadeOutTime: ref.fadeOut }) } };
}

function expressionDocument({ ref, doc }: NonNullable<RuntimeIR['expressions']>[number]) {
  const { fadeIn, fadeOut } = resolveExpressionFade(ref, doc);
  return { ...doc, FadeInTime: fadeIn, FadeOutTime: fadeOut };
}

export function processModel(operation: 'inspect' | 'encode', { format, name }: Pick<CubismOptions, 'format' | 'name'>, ir: RuntimeIR) {
  // Keep editable clips separate, including independent idle tracks.
  const sidecars = format === 'zipzi' && (ir.motions?.length || ir.expressions?.length) ? {
    motions: (ir.motions ?? []).map(({ ref, doc }) => ({
      name: ref.name || ref.id, text: JSON.stringify(motionDocument(ref, doc)),
    })),
    expressions: (ir.expressions ?? []).map(entry => ({
      name: entry.ref.name || entry.ref.id, text: JSON.stringify(expressionDocument(entry)),
    })),
  } : undefined;
  const textures = operation === 'encode' ? ir.model.assets.map(asset => ir.pngs.get(asset.id)!) : [];
  return runCubismWasm({ operation, format, name, model: ir.model, sidecars }, textures);
}

function packageMotions(ir: RuntimeIR, files: Record<string, Uint8Array>): RuntimeMotions {
  const entries = ir.motions ?? [];
  const idle = entries.filter(e => e.ref.role === 'idle');
  const result: RuntimeMotions = { triggers: [] };
  const used = new Set<string>();
  if (idle.length) {
    const defaults = Object.fromEntries(ir.model.parameters.map(p => [p.runtime_id, p.default_value]));
    result.idle = 'animations/idle.motion3.json';
    const docs = idle.map(({ ref, doc }) => ({ ref, doc: motionDocument(ref, doc) }));
    files[result.idle] = Buffer.from(JSON.stringify(mergeIdleMotions(docs, defaults), null, 2));
    used.add(result.idle);
  }
  for (const { ref, doc } of entries) {
    if (ref.role !== 'trigger') continue;
    const file = 'animations/' + triggerFile(ref.id);
    if (used.has(file.toLowerCase())) throw Error('导出动画文件名冲突：' + file);
    used.add(file.toLowerCase());
    const packaged = motionDocument(ref, doc);
    files[file] = Buffer.from(JSON.stringify(packaged, null, 2));
    result.triggers.push({ file, ref, name: ref.name || ref.id });
  }
  return result;
}

function packageExpressions(ir: RuntimeIR, files: Record<string, Uint8Array>): RuntimeExpressions {
  const entries = ir.expressions ?? [];
  const result: RuntimeExpressions = [];
  const used = new Set<string>();
  for (const { ref, doc } of entries) {
    const file = 'expressions/' + ref.id + '.exp3.json';
    if (used.has(file.toLowerCase())) throw Error('导出表情文件名冲突：' + file);
    used.add(file.toLowerCase());
    const packaged = expressionDocument({ ref, doc });
    files[file] = Buffer.from(JSON.stringify(packaged, null, 2));
    result.push({ file, name: ref.name || ref.id });
  }
  return result;
}

// Package references belong to the export. Tracking and host movement belong to the final snapshot.
export function runtimeVtube(name: string, vtube: VTubeDocument, hasPhysics: boolean,
  motions: RuntimeMotions = { triggers: [] }, expressions: RuntimeExpressions = []) {
  // Restore the actual on-disk spelling, including on case-sensitive hosts.
  const packaged = new Map([...motions.triggers, ...expressions].map(({ file }) =>
    [hotkeyFile(file).toLowerCase(), hotkeyFile(file)]));
  const hotkeys = Array.isArray(vtube.Hotkeys) ? vtube.Hotkeys.map(key => {
    if ((key?.Action !== 'TriggerAnimation' && key?.Action !== 'ToggleExpression') || typeof key.File !== 'string') return key;
    const file = hotkeyFile(key.File);
    return { ...key, File: packaged.get(file.toLowerCase()) ?? file };
  }) : [];
  for (const trigger of motions.triggers) {
    const file = hotkeyFile(trigger.file);
    if (hotkeys.some(key => key?.Action === 'TriggerAnimation' && key.File === file)) continue;
    hotkeys.push({ HotkeyID: createHash('md5').update(name + '/' + trigger.file).digest('hex'),
      Name: trigger.name, Action: 'TriggerAnimation', File: file, Folder: '', AutoCreated: true, IsActive: true });
  }
  for (const expression of expressions) {
    const file = hotkeyFile(expression.file);
    if (hotkeys.some(key => key?.Action === 'ToggleExpression' && key.File === file)) continue;
    hotkeys.push({ HotkeyID: createHash('md5').update(name + '/' + expression.file).digest('hex'),
      Name: expression.name, Action: 'ToggleExpression', File: file, Folder: '', AutoCreated: true, IsActive: true });
  }
  return {
    Version: 1, ModelID: createHash('md5').update(name).digest('hex'),
    PhysicsSettings: { Use: hasPhysics, UseLegacyPhysics: false, Live2DPhysicsFPS: 3, PhysicsStrength: 50,
      WindStrength: 0, DraggingPhysicsStrength: 10 },
    ...vtube,
    Hotkeys: hotkeys,
    Name: vtube.Name || name,
    FileReferences: { Icon: '', Model: name + '.model3.json', IdleAnimation: basename(motions.idle ?? ''), IdleAnimationWhenTrackingLost: '' },
  };
}
async function encode(root: string, run: TaskRun, options: CubismOptions): Promise<Package> {
  const { sources, report } = await inspect(root, run, options);
  if (!report.ok) throw new CubismPolicyError(report);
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
    if (!upstream.ok) throw new CubismPolicyError(upstream);
    const layers = ir.model.assets.length;
    lowerRuntime(ir, sources, options.format);
    await packCubismTextures(ir);
    const result = await processModel('encode', options, ir);
    const final = reportFor(mergeDiagnostics(ir.diagnostics, result.diagnostics), ir.model, layers);
    if (!final.ok) throw new CubismPolicyError(final);
    if (!result.bytes.length) throw Error('模型编码器未返回产物');
    if (options.format !== 'moc3') {
      const bytes = options.format === 'zipzi' ? packageZipzi(ir.pngs, result) : result.bytes;
      return { files: { [options.name + '.' + options.format]: bytes }, bytes, report: final };
    }
    const icon = await runtimeIcon(sources, ir.materials!);
    return packageRuntime(options.name, ir, result, icon, final);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

// Zipzi container v1 stores PNGs by content hash and deflates only JSON.
export function packageZipzi(pngs: RuntimeIR['pngs'], result: Awaited<ReturnType<typeof runCubismWasm>>) {
  const manifest = {
    format: 'zipzi-project-package', container_version: 1, document: 'project.json',
    document_sha256: createHash('sha256').update(result.bytes).digest('hex'), required_features: [],
  };
  const entries: Zippable = { 'format.json': Buffer.from(JSON.stringify(manifest)), 'project.json': result.bytes };
  for (const { asset_id, package_path } of result.textures!) {
    const png = pngs.get(asset_id);
    if (!png) throw Error('Zipzi 工程缺少贴图 ' + asset_id);
    entries[package_path] = [png, { level: 0 }];
  }
  return zipSync(entries);
}

export function packageRuntime(name: string, ir: RuntimeIR, result: Awaited<ReturnType<typeof runCubismWasm>>,
  icon?: Uint8Array, report = reportFor(ir.diagnostics, ir.model)): Package {
  if (result.bytes.toString('ascii', 0, 4) !== 'MOC3' || result.bytes[4] !== 5) throw Error('需要 MOC3 v5 编码');
  const files: Record<string, Uint8Array> = { [name + '.moc3']: result.bytes };
  const metadata = JSON.parse(result.model3!);
  const references = metadata.FileReferences;
  references.Moc = name + '.moc3';
  references.DisplayInfo = name + '.cdi3.json';
  if (ir.physics) references.Physics = name + '.physics3.json';
  // 标准参数分组让 Cubism / VTube Studio 直接驱动眨眼与口型同步。
  const groups = Array.isArray(metadata.Groups) ? metadata.Groups : [];
  groups.push(...standardParameterGroups(ir.model.parameters.map(item => item.runtime_id)));
  if (groups.length) metadata.Groups = groups;
  for (const texture of result.textures!) files[texture.package_path] = ir.pngs.get(texture.asset_id)!;
  const palette = ir.model.parameterGroups ?? [];
  const membership = new Map(palette.flatMap(group => group.members.map(id => [id, group.id] as const)));
  const cdi = { Version: 3, Parameters: ir.model.parameters.map(item => ({
    Id: item.runtime_id, Name: item.name, GroupId: membership.get(item.runtime_id) ?? '',
  })), ParameterGroups: palette.map(group => ({ Id: group.id, Name: group.name, GroupId: '' })),
    Parts: ir.model.parts.map(item => ({ Id: item.runtime_id, Name: item.name })) };
  files[references.DisplayInfo] = Buffer.from(JSON.stringify(cdi, null, 2));
  if (ir.physics) files[references.Physics] = Buffer.from(JSON.stringify(ir.physics, null, 2));
  const motions = packageMotions(ir, files);
  const expressions = packageExpressions(ir, files);
  if (ir.motions?.length) {
    references.Motions = {
      ...references.Motions,
      ...(motions.idle && { Idle: [{ File: motions.idle }] }),
      ...(motions.triggers.length && { Tap: motions.triggers.map(({ file, ref }) => ({ File: file,
        ...(ref?.fadeIn !== undefined && { FadeInTime: ref.fadeIn }),
        ...(ref?.fadeOut !== undefined && { FadeOutTime: ref.fadeOut }) })) }),
    };
  }
  if (expressions.length) {
    references.Expressions = expressions.map(({ name: expName, file }) => ({ Name: expName, File: file }));
  }
  const vts = runtimeVtube(name, ir.vtube ?? { ParameterSettings: [] }, Boolean(ir.physics), motions, expressions);
  if (icon?.length) {
    files[iconFile] = icon;
    vts.FileReferences.Icon = iconFile;
  } else {
    report.diagnostics.push({ severity: 'info', code: 'ICON_SKIPPED', message: '半身图标生成失败，已跳过图标。' });
  }
  files[name + '.vtube.json'] = Buffer.from(JSON.stringify(vts, null, 2));
  files[name + '.model3.json'] = Buffer.from(JSON.stringify(metadata, null, 2));
  return { files, bytes: zipSync(files, { level: 0 }), report };
}

export const buildCubism = (options: CubismOptions) => withTask(options, (root, run) => encode(root, run, options));

export async function exportCubism(options: CubismOptions & { output: string }) {
  return withTask(options, async (root, run) => {
    const { output, physical } = await exportDestination(root, options.output);
    const project = options.format !== 'moc3';
    if (project && !output.toLowerCase().endsWith('.' + options.format)) {
      throw Error('编辑器工程须使用 .' + options.format + ' 扩展名');
    }
    const artifact = await encode(root, run, options);
    await mkdir(dirname(physical), { recursive: true });
    if (project || output.toLowerCase().endsWith('.zip')) {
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

export async function inspectCubismArtifact(path: string, format: Exclude<Format, 'zipzi'>) {
  return runCubismWasm<Record<string, unknown>>({ operation: 'roundtrip', name: '', format }, [await readFile(path)]);
}
