import { STEP_KRA_NAME } from '../.agents/skills/live2d-maker/shared/kra/document.ts';
import { companionPng } from '../.agents/skills/live2d-maker/shared/kra/workflow.ts';
import { isWorkflowKra, latestProjectKra, projectStepKra, workflowKraDirs } from './kra-inputs.ts';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { posix, relative } from 'node:path';
import { cacheFileRevisions, previewFileHash } from '../.agents/skills/live2d-maker/shadow/preview-cache.ts';
import { studioArtifacts } from '../.agents/skills/live2d-maker/shared/studio-artifacts.ts';
import { legacyNormalDepthDirectory, normalDepthDirectory, shadowArtifacts, shadowMode } from '../.agents/skills/live2d-maker/shared/shadow.ts';
import { inspectDraftPreview } from '../.agents/skills/live2d-maker/shadow/preview.ts';
import { safePath, webFilePath } from './files.ts';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { nineAxisArtifacts, nineAxisDeformerPaths, nineAxisStages, type NineAxisStage } from '../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { modelDocument, modelVersion } from '../.agents/skills/live2d-maker/nine-axis/source.ts';
import { bodyNineAxisArtifacts } from '../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { fromTaskPath } from '../.agents/skills/live2d-maker/shared/task-paths.ts';

type Selection = { version: number; mode: 'mask' | 'normal-depth'; sourceKraHash: string; sourceColorHash: string };
const previewModes = ['mask', 'normal-depth', 'mixed'] as const;
const { selection: _selection, ...shadowOutputs } = shadowArtifacts;
// Every output the studio may read from a project folder.
export const bodyNineAxisStages = {
  bodyLean: bodyNineAxisArtifacts.bodyLeanDeformers,
  bodyZ: bodyNineAxisArtifacts.bodyZDeformers, bodyX: bodyNineAxisArtifacts.bodyXDeformers,
  bodyY: bodyNineAxisArtifacts.bodyYDeformers, preparation: bodyNineAxisArtifacts.preparationDeformers,
} as const;
export const studioPaths = new Set<string>([...workflowKraDirs.map(dir => webFilePath(companionPng(dir + '/' + STEP_KRA_NAME))), ...Object.values(studioArtifacts), ...Object.values(shadowOutputs), ...Object.values(nineAxisArtifacts),
  ...['normal.png', 'depth.png'].map(name => legacyNormalDepthDirectory + '/' + name),
  ...Object.values(bodyNineAxisStages), bodyNineAxisArtifacts.bodyYRig, bodyNineAxisArtifacts.bodyYState, bodyNineAxisArtifacts.bodyXState,
  bodyNineAxisArtifacts.bodyZState, bodyNineAxisArtifacts.bodyLeanState, bodyNineAxisArtifacts.bodyPlan]);
// Nine-axis layer textures: numbered by draw order, or named by the jaw step's new parts.
export const isStudioPath = (path: string) => studioPaths.has(path) || isWorkflowKra(path)
  || /^nine-axis\/(?:step01_preparation|step04_angles\/model(?:\/(?:left|up|down|merged))?|step06_angle-xy|step07_jaw-line|step08_hair|step09_head-accessories|step10_head-pitch(?:\/(?:up|down))?|step11_head-angle-xy|step12_head-roll)\/layers\/[\w-]+\.png$/.test(path);

// A legacy author may pin an older KRA next to the canonical step document.
export async function isStudioArtifact(root: string, path: string) {
  if (!isWorkflowKra(path)) return isStudioPath(path);
  const owned = await projectStepKra(root, posix.dirname(path));
  if (!owned || owned === path) return true;
  for (const model of [...nineAxisDeformerPaths, ...Object.values(bodyNineAxisStages)]) {
    try {
      const value = JSON.parse(await readFile(await safePath(root, model), 'utf8'));
      const document = modelDocument(root, value);
      if (document && webFilePath(relative(root, document)) === path) return true;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
  }
  return false;
}

export function studioBodyRecords(modelPath: string) {
  const { bodyYRig, bodyYState, bodyXState, bodyZState, bodyLeanState, bodyPlan } = bodyNineAxisArtifacts;
  const lean = modelPath === bodyNineAxisStages.bodyLean;
  const z = lean || modelPath === bodyNineAxisStages.bodyZ;
  const x = z || modelPath === bodyNineAxisStages.bodyX;
  const y = x || modelPath === bodyNineAxisStages.bodyY;
  return {
    rig: modelPath === bodyNineAxisStages.preparation ? posix.join(posix.dirname(modelPath), 'rig.json') : bodyYRig,
    ...(y ? { yState: bodyYState } : {}),
    ...(x ? { xState: bodyXState, plan: bodyPlan } : {}),
    ...(z ? { zState: bodyZState } : {}),
    ...(lean ? { leanState: bodyLeanState } : {}),
  };
}

export const artifactVersion = (info: { mtimeMs: number; size: number }) => `${info.mtimeMs}:${info.size}`;
type Artifact = { path: string; version: string | null; available: boolean; status?: 'stale' | 'error'; error?: string };

async function artifactFile(directory: string, path: string): Promise<Artifact> {
  try {
    const info = await lstat(await safePath(directory, path));
    if (!info.isFile()) throw Error('项目产物不是文件：' + path);
    return { path, available: info.size > 0, version: artifactVersion(info) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { path, available: false, version: null, status: 'error', error: (error as Error).message };
    return { path, available: false, version: null };
  }
}

// Legacy maps have no provenance digest. When a model substitutes another KRA,
// compare the two documents once per revision, stopping at the first difference.
const sameArtwork = cacheFileRevisions(async (left, right) => {
  if ((await lstat(left)).size !== (await lstat(right)).size) return false;
  const file = await open(left, 'r');
  try {
    const block = Buffer.allocUnsafe(64 * 1024);
    for await (const chunk of createReadStream(right, { highWaterMark: block.length })) {
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesRead } = await file.read(block, offset, chunk.length - offset);
        if (!bytesRead) return false;
        offset += bytesRead;
      }
      if (!block.subarray(0, offset).equals(chunk)) return false;
    }
    return true;
  } finally { await file.close(); }
});

// The materializers also consume projection relations. Give them only the
// snapshot approved for their own KRA, including an empty list when unavailable.
export async function studioMaterialShadows(root: string, document: string, expected: string | null) {
  if (!expected) return [];
  const file = await safePath(root, shadowArtifacts.bindings);
  if (artifactVersion(await lstat(file)) !== expected) throw Object.assign(Error('投影关系版本已更新'), { status: 409 });
  const maskPath = await projectStepKra(root, posix.dirname(shadowArtifacts.maskDocument));
  if (!maskPath) return [];
  const mask = await safePath(root, maskPath);
  if (document !== mask && !await sameArtwork(mask, document)) return [];
  const bytes = await readFile(file);
  if (artifactVersion(await lstat(file)) !== expected) throw Object.assign(Error('投影关系版本已更新'), { status: 409 });
  return JSON.parse(bytes.toString('utf8')).shadows;
}

export async function bodyGeometryRevision(root: string, path: string, source?: { document?: string; upstreamHeadModel?: string }) {
  const inputs = [path, ...[source?.document, source?.upstreamHeadModel]
    .filter((value): value is string => typeof value === 'string' && !!value)
    .map(value => webFilePath(relative(root, fromTaskPath(root, value)))).filter(isStudioPath)];
  if (source?.upstreamHeadModel) {
    const head = webFilePath(relative(root, fromTaskPath(root, source.upstreamHeadModel)));
    if (isStudioPath(head)) {
      const model = await safePath(root, head).then(file => readFile(file, 'utf8')).then(JSON.parse).catch(() => null);
      const document = model && modelDocument(root, model);
      const input = document && webFilePath(relative(root, document));
      if (input && isStudioPath(input) && !inputs.includes(input)) inputs.push(input);
    }
  }
  return (await Promise.all(inputs.map(async input => {
    try {
      const info = await lstat(await safePath(root, input));
      return `${input}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return input; }
  }))).join('|');
}

export async function bodyRecordManifest(root: string, path: string) {
  return Object.fromEntries(await Promise.all(Object.entries(studioBodyRecords(path)).map(async ([name, file]) =>
    [name, await artifactFile(root, file)] as const)));
}

export function bodyPreviewRevision(geometry: string | null, records: Record<string, Artifact>) {
  return JSON.stringify([geometry, ...Object.values(records).map(record => [record.path, record.version, record.status])]);
}

function describe<T extends Artifact>(file: T) {
  return { ...file, status: file.status ?? (file.available ? 'ready' : 'missing') };
}

export async function studioProject(directory: string, name: string, dir: string, preview?: string | null, nineStage?: string | null) {
  if (preview && !previewModes.includes(preview as any)) throw Error('预览方式必须为 mask、normal-depth 或 mixed');
  if (nineStage && !Object.hasOwn(nineAxisStages, nineStage)) throw Error('九轴阶段必须为 neutral、x、up、down、y、xy、jaw、hair、accessories、headPitch、headCorners 或 headRoll');
  const errors: Record<string, string> = {};
  async function record(path: string, expectedMode?: Selection['mode']): Promise<Selection | undefined> {
    try {
      const value = JSON.parse(await readFile(await safePath(directory, path), 'utf8'));
      if (value?.version !== 1 || !/^[a-f0-9]{64}$/.test(value.sourceKraHash) || !/^[a-f0-9]{64}$/.test(value.sourceColorHash)) throw Error('无效的阴影交付记录');
      shadowMode(value.mode);
      if (expectedMode && value.mode !== expectedMode) throw Error('阴影交付记录与分支不一致');
      return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors[path] = (error as Error).message; }
  }
  const file = (path: string) => artifactFile(directory, path);
  const [selection, maskRecord, mapsRecord] = await Promise.all([
    record(shadowArtifacts.selection), record('shadow/step01_mask/source.json', 'mask'), record(normalDepthDirectory + '/source.json', 'normal-depth').then(value => value ?? record(legacyNormalDepthDirectory + '/source.json', 'normal-depth')),
  ]);
  // Each shadow mode keeps its own provenance. A newer route never validates an older one.
  async function hash(path: string) {
    try { return await previewFileHash(await safePath(directory, path)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors[path] = (error as Error).message; return null; }
  }
  const maskSource = maskRecord ?? (selection?.mode === 'mask' ? selection : undefined);
  const mapsSource = mapsRecord ?? (selection?.mode === 'normal-depth' ? selection : undefined);
  const assembly = await projectStepKra(directory, posix.dirname(studioArtifacts.document)) ?? studioArtifacts.document;
  const mask = await projectStepKra(directory, posix.dirname(shadowArtifacts.maskDocument)) ?? shadowArtifacts.maskDocument;
  const sourceHashes = maskSource || mapsSource ? await Promise.all([assembly, studioArtifacts.color].map(hash)) : [];
  const stale = (r: Selection | undefined) => !!r && (sourceHashes[0] !== r.sourceKraHash || sourceHashes[1] !== r.sourceColorHash);
  const maskStale = stale(maskSource), mapsStale = stale(mapsSource);
  let mapError = errors[normalDepthDirectory + '/source.json'] ?? errors[legacyNormalDepthDirectory + '/source.json'] ?? (!mapsRecord && errors[shadowArtifacts.selection]);
  const maskError = errors['shadow/step01_mask/source.json'] ?? (!maskRecord && errors[shadowArtifacts.selection]);
  const paths = { ...studioArtifacts, document: assembly, maskDocument: mask, maskColor: shadowArtifacts.maskColor, bindings: shadowArtifacts.bindings,
    draftNormal: shadowArtifacts.draftNormal, draftDepth: shadowArtifacts.draftDepth };
  const all = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => [key, await file(path)])));
  const maskAvailable = !!maskSource && !maskError && !maskStale && all.maskDocument.available && all.bindings.available;
  const publishedMaps = !mapError && !mapsStale && (!!mapsSource || !selection) && (all.normal.available || all.depth.available);
  let draftRecord;
  if (!mapsSource && !publishedMaps) {
    const draftDirectory = all.draftNormal.available && all.draftDepth.available ? normalDepthDirectory : legacyNormalDepthDirectory;
    if (draftDirectory === legacyNormalDepthDirectory) {
      [all.draftNormal, all.draftDepth] = await Promise.all(['normal.png', 'depth.png'].map(fileName => file(draftDirectory + '/' + fileName)));
    }
    if (all.draftNormal.available && all.draftDepth.available) {
      try {
        await safePath(directory, 'part-layering/references');
        draftRecord = await inspectDraftPreview(name, dir, draftDirectory);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') mapError = (error as Error).message; }
    }
  }
  if (draftRecord && !sourceHashes.length) sourceHashes.push(...await Promise.all([assembly, studioArtifacts.color].map(hash)));
  const draftValid = !mapError && !!draftRecord && !stale(draftRecord);
  const mapsAvailable = (publishedMaps && all.normal.available && all.depth.available) || draftValid;
  const availableModes = { mask: maskAvailable, 'normal-depth': mapsAvailable, mixed: maskAvailable && mapsAvailable };
  const mode = preview || (maskAvailable ? mapsAvailable ? 'mixed' : 'mask' : 'normal-depth');
  if ((mode === 'mask' || mode === 'mixed') && !availableModes[mode]) throw Error(mode === 'mixed' ? '混合预览需要同一组装版本的蒙版和法线／深度产物' : '投影蒙版尚未交付或源工程已变化');
  // Preview modes choose the source document, never unload matching data maps.
  // An explicit mask entry starts with lighting off in the UI; its toggle can
  // enable lighting on the same document using the loaded maps.
  const useMask = mode !== 'normal-depth', useDraft = !publishedMaps && draftValid;
  const useMaps = publishedMaps || useDraft;
  const normal = useDraft ? all.draftNormal : all.normal, depth = useDraft ? all.draftDepth : all.depth;
  const mapStatus = mapError ? { status: 'error' as const, error: mapError } : mapsStale ? { status: 'stale' as const } : {};
  const files: Record<'document' | 'color' | 'normal' | 'depth' | 'bindings', Artifact> = {
    document: useMask ? all.maskDocument : all.document,
    color: useMask ? all.maskColor : all.color,
    normal: { ...normal, ...mapStatus, available: useMaps && normal.available },
    depth: { ...depth, ...mapStatus, available: useMaps && depth.available },
    bindings: { ...all.bindings, ...(maskError ? { status: 'error' as const, error: maskError } : maskStale ? { status: 'stale' as const } : {}), available: useMask && maskAvailable },
  };
  // Keep the selected base available if a model-declared KRA fails browser decoding.
  const baseFiles = { ...files };
  const order: NineAxisStage[] = ['headRoll','headCorners','headPitch','accessories','hair', 'jaw', 'xy', 'y', 'x', 'up', 'down', 'neutral'];
  const stageFile = async (stage: NineAxisStage) => {
    const value = await file(nineAxisStages[stage]);
    if (!value.available || (stage !== 'headRoll' && stage !== 'headPitch')) return value;
    try {
      const directoryPath = posix.dirname(nineAxisStages[stage]);
      const step = await readStep(await safePath(directory, directoryPath));
      return step.status === 'completed' ? value : { ...value, available: false };
    } catch (error) {
      return { ...value, available: false, status: 'error' as const, error: (error as Error).message };
    }
  };
  let selectedStage: NineAxisStage = 'neutral', nineAxis = await stageFile('neutral');
  if (nineStage) { selectedStage = nineStage as NineAxisStage; nineAxis = await stageFile(selectedStage); }
  else for (const stage of order) {
    const candidate = await stageFile(stage);
    if (candidate.available) { selectedStage = stage; nineAxis = candidate; break; }
  }
  // Models name their own KRA. A matching PNG is only a display asset.
  let nineAxisDocument = false;
  let headDocument = files.document.path;
  if (nineAxis.available) {
    try {
      const model = JSON.parse(await readFile(await safePath(directory, nineAxis.path), 'utf8'));
      const source = modelDocument(directory, model);
      if (source) {
        const sourcePath = webFilePath(relative(directory, source));
        if (!isStudioPath(sourcePath) || !/\.kra$/i.test(sourcePath)) throw Error('九轴来源必须是任务内已知的 KRA 工程');
        const document = await file(sourcePath);
        if (!document.available) throw Error('九轴引用的 KRA 不可用：' + sourcePath);
        nineAxis = { ...nineAxis, version: await modelVersion(directory, model, nineAxis.version!) };
        files.document = document;
        const canonicalStepKra = await projectStepKra(directory, posix.dirname(sourcePath));
        const colorPath = webFilePath(companionPng(sourcePath));
        files.color = !canonicalStepKra || canonicalStepKra === sourcePath
          ? await file(colorPath)
          : { path: colorPath, available: false, version: null, status: 'stale', error: '伴随预览图与所选旧画稿不匹配' };
        headDocument = sourcePath;
        nineAxisDocument = true;
      }
    } catch (error) {
      nineAxis = { ...nineAxis, available: false, status: 'error', error: (error as Error).message };
    }
  }
  // Explicit previews keep their bound source. The default presents the latest
  // step artwork even before a new author model is ready. Map and binding
  // eligibility stays attached to the source version selected above.
  const latest = !preview && !nineStage ? await latestProjectKra(directory) : null;
  const latestKra = latest && webFilePath(relative(directory, latest.path));
  let latestKraOverrode = false;
  if (latestKra && latestKra !== files.document.path && !(useDraft && latestKra === mask && !maskAvailable)) {
    const entry = await file(latestKra);
    if (entry.available) {
      files.document = entry;
      files.color = await file(webFilePath(companionPng(latestKra)));
      nineAxisDocument = false;
      latestKraOverrode = true;
    }
  }
  const sourcePath = files.document.path;
  const presented = files.document.available ? await safePath(directory, sourcePath) : null;
  const matchesPresented = async (path: string) => {
    if (!presented) return false;
    if (path === sourcePath) return true;
    try { return await sameArtwork(presented, await safePath(directory, path)); }
    catch { return false; }
  };
  if (latestKraOverrode && nineAxis.available && !await matchesPresented(headDocument)) {
    nineAxis = { ...nineAxis, available: false, status: 'stale', error: '模型与当前最新画稿版本不匹配' };
  }
  const attachments = ['normal', 'depth', 'bindings'] as const;
  if (sourcePath !== baseFiles.document.path && attachments.some(key => files[key].available)) {
    const matchesBase = await matchesPresented(baseFiles.document.path);
    // Bindings belong to the native mask document. Maps may also match
    // an exact copy of the assembly from which they were generated.
    if (!matchesBase) {
      const matchesAssembly = baseFiles.document.path !== assembly &&
        (files.normal.available || files.depth.available) && await matchesPresented(assembly);
      for (const key of attachments) {
        if (files[key].available && (key === 'bindings' || !matchesAssembly)) {
          files[key] = { ...files[key], available: false, status: 'stale', error: '产物与当前九轴画稿版本不匹配' };
        }
      }
    }
  }
  let bodyRecords: Record<string, Artifact> = {};
  let bodyGeometryVersion: string | null = null;
  let bodyNineAxis: Artifact & { stage: keyof typeof bodyNineAxisStages } = {
    path: bodyNineAxisStages.preparation, available: false, version: null, stage: 'preparation',
  };
  for (const stage of ['bodyLean', 'bodyZ', 'bodyX', 'bodyY', 'preparation'] as const) {
    const path = bodyNineAxisStages[stage];
    const entry = await file(path);
    if (!entry.available) {
      if (entry.status === 'error') { bodyNineAxis = { ...entry, stage }; break; }
      continue;
    }
    // A malformed body draft is reported by its own materials endpoint.
    try {
      const source = JSON.parse(await readFile(await safePath(directory, path), 'utf8'))?.source;
      const bodyDoc = typeof source?.document === 'string' ? webFilePath(relative(directory, fromTaskPath(directory, source.document))) : null;
      if (latestKraOverrode && bodyDoc && !await matchesPresented(bodyDoc)) {
        bodyNineAxis = { ...entry, stage, available: false, status: 'stale', error: '身体模型与当前最新画稿版本不匹配' };
        break;
      }
      bodyRecords = await bodyRecordManifest(directory, path);
      bodyGeometryVersion = await bodyGeometryRevision(directory, path, source);
      bodyNineAxis = { ...entry, stage, version: bodyPreviewRevision(bodyGeometryVersion, bodyRecords) };
    } catch (error) {
      bodyNineAxis = { ...entry, stage, available: false, status: 'error', error: (error as Error).message };
    }
    break;
  }
  async function headAttachment(path: string, sourcePath: string, allowBodyPreview = false): Promise<Artifact> {
    const entry = await file(path);
    if (!entry.available) return entry;
    if (!nineAxis.available && latestKraOverrode && !(allowBodyPreview && bodyNineAxis.available)) {
      return { ...entry, available: false, status: 'stale', error: '产物与当前最新画稿版本不匹配' };
    }
    try {
      const record = await file(sourcePath);
      if (record.status === 'error') throw Error(record.error);
      const source = record.available ? JSON.parse(await readFile(await safePath(directory, sourcePath), 'utf8')) : null;
      if (record.available && (source?.version !== 1 || typeof source.upstreamModel !== 'string' || typeof source.sourceDocument !== 'string')) throw Error('头部产物来源记录无效');
      if ((source && (source.upstreamModel !== nineAxis.path || webFilePath(relative(directory, fromTaskPath(directory, source.sourceDocument))) !== headDocument)) ||
          (!source && nineStage && nineAxis.path !== nineAxisArtifacts.headRollDeformers)) {
        return { ...entry, available: false, status: 'stale', error: '产物与所选头部模型不匹配' };
      }
      return entry;
    } catch (error) { return { ...entry, available: false, status: 'error', error: (error as Error).message }; }
  }
  const [physics, headCoupling] = await Promise.all([
    headAttachment(nineAxisArtifacts.headPhysics, nineAxisArtifacts.headPhysicsSource, true),
    headAttachment(nineAxisArtifacts.headCoupling, nineAxisArtifacts.headCouplingSource),
  ]);
  const describeFiles = (files: Record<string, Artifact>) => Object.fromEntries(Object.entries(files).map(([key, file]) => [key, describe(file)]));
  return { name, dir, latestKra, files: describeFiles(files), baseFiles: describeFiles(baseFiles), nineAxis: describe({ ...nineAxis, stage: selectedStage }), nineAxisDocument,
    bodyNineAxis: describe(bodyNineAxis), bodyGeometryVersion, bodyRecords: describeFiles(bodyRecords), physics: describe(physics), headCoupling: describe(headCoupling), previewMode: mode, previewModes: availableModes, maskStale, mapsStale,
    previewDraft: useDraft, ...(useDraft ? { previewReview: draftRecord!.status, previewReviewReason: draftRecord!.reason } : {}),
    ...(selection ? { shadowMode: selection.mode, shadowStale: stale(selection) } : {}) };
}
