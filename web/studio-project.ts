import { isModelStep } from '../.agents/skills/live2d-maker/shared/workflow-graph.ts';
import { createReadStream } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { posix } from 'node:path';
import { cacheFileRevisions } from '../.agents/skills/live2d-maker/shadow/preview-cache.ts';
import { studioArtifacts } from '../.agents/skills/live2d-maker/shared/studio-artifacts.ts';
import { requireCurrentLayout } from '../.agents/skills/live2d-maker/workflow/layout.ts';
import { readExecution } from '../.agents/skills/live2d-maker/workflow/executions.ts';
import { exportableRun } from '../.agents/skills/live2d-maker/workflow/export.ts';
import { observeRun } from '../.agents/skills/live2d-maker/workflow/state.ts';
import { normalDepthDirectory, shadowArtifacts } from '../.agents/skills/live2d-maker/shared/shadow.ts';
import { inspectDraftPreview } from '../.agents/skills/live2d-maker/shadow/preview.ts';
import { STEP_FILES } from '../.agents/skills/live2d-maker/shared/deformer/snapshot.js';
import { shadowBindingsPath } from '../.agents/skills/live2d-maker/nine-axis/angle-artwork.ts';
import { computeRigVersion, discoverRigSteps, resolveStepKraPath } from './rig-materials.ts';
import { modelVersion } from '../.agents/skills/live2d-maker/workflow/model-files.ts';
import { safePath } from './files.ts';

type Selection = { version: number; mode: 'mask' | 'normal-depth'; sourceKraHash: string; sourceColorHash: string };
const previewModes = ['mask', 'normal-depth', 'mixed'] as const;
const { selection: _selection, ...shadowOutputs } = shadowArtifacts;

export const studioPaths = new Set<string>([
  ...Object.values(studioArtifacts),
  ...Object.values(shadowOutputs),
]);

const CUBISM_ARTIFACT_RE = /^(?:deformers\.json|parameters\.json|physics\.json|vtube\.json|motions\.json|expressions\.json|shadows\.json|animations\/[\p{L}\p{N}_.-]+\.motion3\.json|expressions\/[\p{L}\p{N}_.-]+\.exp3\.json|character\.kra|[\w.-]+\.kra|forms\/[\w.-]+\.json)$/u;

// Parse once for both URL validation and version selection. A step is a
// logical revision, never a directory to look up on the current filesystem.
function studioTarget(path: string) {
  if (path.split(/[\\/]/).includes('..')) return;
  const clean = posix.normalize(path.replace(/\\/g, '/'));
  if (studioPaths.has(clean) || CUBISM_ARTIFACT_RE.test(clean)) return { file: clean };
  const [section, step, ...tail] = clean.split('/');
  const key = section + '/' + step, file = tail.join('/');
  if (isModelStep(key) && CUBISM_ARTIFACT_RE.test(file)) return { key, file };
}

export const isStudioPath = (path: string) => !!studioTarget(path);

export async function studioFile(directory: string, selected: string) {
  const target = studioTarget(selected);
  if (!target) throw Error('无效的工作台产物');
  return safePath(target.key ? await modelVersion(directory, target.key) : directory, target.file);
}

export const artifactVersion = (info: { mtimeMs: number; size: number }) => `${info.mtimeMs}:${info.size}`;
export type Artifact = {
  path: string;
  version: string | null;
  available: boolean;
  status?: 'stale' | 'error';
  error?: string;
};

async function artifactFile(directory: string, path: string): Promise<Artifact> {
  try {
    const info = await lstat(await safePath(directory, path));
    if (!info.isFile()) throw Error('项目产物不是文件：' + path);
    return { path, available: info.size > 0, version: artifactVersion(info) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { path, available: false, version: null, status: 'error', error: (error as Error).message };
    }
    return { path, available: false, version: null };
  }
}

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
  } finally {
    await file.close();
  }
});

function describe<T extends Artifact>(file: T) {
  return { ...file, status: file.status ?? (file.available ? 'ready' : 'missing') };
}

export async function studioProject(
  directory: string,
  name: string,
  dir: string,
  preview?: string | null,
  rigStep?: string | null,
) {
  if (preview && !previewModes.includes(preview as (typeof previewModes)[number])) {
    throw Error('预览方式必须为 mask、normal-depth 或 mixed');
  }
  const file = (path: string) => artifactFile(directory, path);
  const atStep = async (step: string, path: string) => {
    const base = await modelVersion(directory, step);
    const artifact = await artifactFile(base, path);
    return base === directory ? artifact : { ...artifact, path: posix.join(step, path) };
  };
  const run = await requireCurrentLayout(directory);
  const assembly = 'character-assembly/step01';
  const source = run?.executions?.[assembly];
  const version = async (key: string) => {
    const id = run?.executions?.[key];
    if (!id) return;
    const execution = await readExecution(directory, id);
    if (execution.step !== key) throw new Error('交付记录与步骤不匹配 ' + key);
    return execution;
  };
  const [mask, maps] = await Promise.all([version('shadow/step01_mask'), version(normalDepthDirectory)]);
  const activity = run ? await observeRun(directory, run) : undefined;
  const canExport = !!run && !activity?.runnerAlive && !activity?.lockHeld && !!await exportableRun(directory, run);
  const maskStale = !!mask && mask.sources?.[assembly] !== source;
  const mapsStale = !!maps && maps.sources?.[assembly] !== source;
  const paths = {
    ...studioArtifacts,
    maskDocument: shadowArtifacts.maskDocument,
    maskColor: shadowArtifacts.maskColor,
    bindings: shadowBindingsPath(directory),
    draftNormal: shadowArtifacts.draftNormal,
    draftDepth: shadowArtifacts.draftDepth,
  };
  const all = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => [key, await file(path)])));
  const maskAvailable = (!run || run.archive || mask?.state === 'completed') && !maskStale && all.maskDocument.available && all.bindings.available;
  const publishedMaps = !mapsStale && (!run || run.archive || maps?.state === 'completed') && (all.normal.available || all.depth.available);
  let draftRecord, mapError: string | undefined;
  if (maps && !publishedMaps && !mapsStale && all.normal.available && all.depth.available) {
    try { draftRecord = await inspectDraftPreview(name, dir); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') mapError = (error as Error).message;
    }
  }
  const draftValid = !!draftRecord;
  const mapsAvailable = (publishedMaps && all.normal.available && all.depth.available) || draftValid;
  const availableModes = { mask: maskAvailable, 'normal-depth': mapsAvailable, mixed: maskAvailable && mapsAvailable };
  const mode = preview || (maskAvailable ? mapsAvailable ? 'mixed' : 'mask' : 'normal-depth');
  if ((mode === 'mask' || mode === 'mixed') && !availableModes[mode]) {
    throw Error(mode === 'mixed' ? '混合预览需要同一组装版本的蒙版和法线／深度产物' : '投影蒙版尚未交付或源工程已变化');
  }
  const useMask = mode !== 'normal-depth', useDraft = !publishedMaps && draftValid;
  const useMaps = publishedMaps || useDraft;
  const normal = useDraft ? all.draftNormal : all.normal, depth = useDraft ? all.draftDepth : all.depth;
  const mapStatus = mapError ? { status: 'error' as const, error: mapError } : mapsStale ? { status: 'stale' as const } : {};
  const files: Record<'document' | 'color' | 'normal' | 'depth' | 'bindings', Artifact> = {
    document: useMask ? all.maskDocument : all.document,
    color: useMask ? all.maskColor : all.color,
    normal: { ...normal, ...mapStatus, available: useMaps && normal.available },
    depth: { ...depth, ...mapStatus, available: useMaps && depth.available },
    bindings: all.bindings,
  };
  const baseFiles = { ...files };

  // Discover cumulative Cubism v3 snapshots and their optional tables.
  const discoveredSteps = await discoverRigSteps(directory);
  const selectedStep = rigStep
    ? posix.normalize(rigStep.replace(/\\/g, '/')).replace(/^\/+|\/+$/g, '') || '.'
    : (discoveredSteps[0] ?? null);
  let rig: Artifact & { stepDir: string | null } = {
    path: selectedStep ? posix.join(selectedStep, STEP_FILES.deformers) : '',
    stepDir: selectedStep,
    available: false,
    version: null,
  };
  let rigDocument = false;
  let physics: Artifact = { path: '', available: false, version: null };
  let motions: Artifact = { path: '', available: false, version: null };
  let expressions: Artifact = { path: '', available: false, version: null };
  let vtube: Artifact = { path: '', available: false, version: null };

  if (selectedStep) {
    try {
      if (rigStep && !discoveredSteps.includes(selectedStep)) {
        throw Error('指定的模型步骤不存在或不是有效的 Cubism v3 快照：' + selectedStep);
      }
      const selectedRoot = await modelVersion(directory, selectedStep);
      const kraRel = await resolveStepKraPath(selectedRoot, '.');
      const docEntry = await atStep(selectedStep, kraRel);
      if (!docEntry.available) throw Error('模型步骤引用的 KRA 不可用：' + kraRel);
      files.bindings = await atStep(selectedStep, 'shadows.json');
      const rigVer = await computeRigVersion(selectedRoot, '.', kraRel);
      rig = {
        path: (await atStep(selectedStep, STEP_FILES.deformers)).path,
        stepDir: selectedStep,
        available: true,
        version: rigVer,
      };
      if (docEntry.path !== files.document.path) {
        files.document = docEntry;
        files.color = await atStep(selectedStep, kraRel.replace(/\.kra$/i, '.png'));
        rigDocument = true;
        const attachments = ['normal', 'depth'] as const;
        if (attachments.some(key => files[key].available)) {
          const presented = await safePath(selectedRoot, kraRel);
          const matches = async (path: string) => {
            try { return await sameArtwork(presented, await safePath(directory, path)); }
            catch { return false; }
          };
          const matchesBase = await matches(baseFiles.document.path);
          if (!matchesBase) {
            const matchesAssembly = baseFiles.document.path !== studioArtifacts.document
              && (files.normal.available || files.depth.available)
              && await matches(studioArtifacts.document);
            for (const key of attachments) {
              if (files[key].available && !matchesAssembly) {
                files[key] = { ...files[key], available: false, status: 'stale', error: '产物与当前模型画稿版本不匹配' };
              }
            }
          }
        }
      }
      [physics, vtube, motions, expressions] = await Promise.all([
        atStep(selectedStep, STEP_FILES.physics),
        atStep(selectedStep, STEP_FILES.vtube),
        atStep(selectedStep, STEP_FILES.motions),
        atStep(selectedStep, STEP_FILES.expressions),
      ]);
    } catch (error) {
      rig = { ...rig, available: false, status: 'error', error: (error as Error).message };
    }
  }

  const describeFiles = (map: Record<string, Artifact>) =>
    Object.fromEntries(Object.entries(map).map(([key, entry]) => [key, describe(entry)]));

  const rigStepVersions: Record<string, string> = {};
  const rigStepVTube: Record<string, Artifact> = {};
  const rigStepBindings: Record<string, Artifact> = {};
  // Materialize only the selected model. Inline section previews request their own
  // selection when needed, instead of extracting every revision during polling.
  if (selectedStep && rig.available) {
    rigStepVersions[selectedStep] = rig.version!;
    rigStepBindings[selectedStep] = files.bindings;
    rigStepVTube[selectedStep] = vtube;
  }
  return {
    name,
    dir,
    canExport,
    files: describeFiles(files),
    baseFiles: describeFiles(baseFiles),
    rig: describe(rig),
    rigSteps: discoveredSteps,
    rigStepVersions,
    rigStepVTube,
    rigStepBindings,
    rigDocument,
    physics: describe(physics),
    vtube: describe(vtube),
    motions: describe(motions),
    expressions: describe(expressions),
    previewMode: mode,
    previewModes: availableModes,
    maskStale,
    mapsStale,
    previewDraft: useDraft,
    ...(useDraft ? { previewReview: draftRecord!.status, previewReviewReason: draftRecord!.reason } : {}),
    ...(maskAvailable ? { shadowMode: 'mask', shadowStale: maskStale }
      : publishedMaps ? { shadowMode: 'normal-depth', shadowStale: mapsStale } : {}),
  };
}
