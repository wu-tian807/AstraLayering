import { createReadStream } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { cacheFileRevisions, previewFileHash } from '../.agents/skills/live2d-maker/shadow/preview-cache.ts';
import { studioArtifacts } from '../.agents/skills/live2d-maker/shared/studio-artifacts.ts';
import { legacyNormalDepthDirectory, normalDepthDirectory, shadowArtifacts, shadowMode } from '../.agents/skills/live2d-maker/shared/shadow.ts';
import { inspectDraftPreview } from '../.agents/skills/live2d-maker/shadow/preview.ts';
import { STEP_FILES } from '../.agents/skills/live2d-maker/shared/deformer/snapshot.js';
import { facialEyeRounds } from '../.agents/skills/live2d-maker/shared/facial-rig.ts';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { continuationPrefix } from '../.agents/skills/live2d-maker/shared/step-continuation.ts';
import { shadowBindingsPath } from '../.agents/skills/live2d-maker/nine-axis/angle-artwork.ts';
import { computeRigVersion, discoverRigSteps, resolveStepKraPath } from './rig-materials.ts';
import { safePath } from './files.ts';

type Selection = { version: number; mode: 'mask' | 'normal-depth'; sourceKraHash: string; sourceColorHash: string };
const previewModes = ['mask', 'normal-depth', 'mixed'] as const;
const { selection: _selection, ...shadowOutputs } = shadowArtifacts;

// Fixed outputs + any Cubism v3 5-file step artifacts inside the project folder.
export const studioPaths = new Set<string>([
  ...Object.values(studioArtifacts),
  ...Object.values(shadowOutputs),
  ...['normal.png', 'depth.png'].map(name => legacyNormalDepthDirectory + '/' + name),
]);

const CUBISM_ARTIFACT_RE = /^(?:(?:nine-axis\/[\w.-]+(?:\/[\w.-]+)?|body-nine-axis\/[\w.-]+|facial-rig\/[\w.-]+|expressions\/[\w.-]+)\/)?(?:deformers\.json|parameters\.json|physics\.json|vtube\.json|character\.kra|[\w.-]+\.kra|forms\/[\w.-]+\.json|expressions\.json|validation\.json|expressions-overview\.(?:svg|png))$/;

export const isStudioPath = (path: string) => {
  const clean = posix.normalize(path.replace(/\\/g, '/'));
  if (clean.startsWith('..') || clean.startsWith('/')) return false;
  return studioPaths.has(clean) || CUBISM_ARTIFACT_RE.test(clean)
    || shadowBindingsPath('.', posix.dirname(clean)) === clean;
};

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
  const errors: Record<string, string> = {};
  async function record(path: string, expectedMode?: Selection['mode']): Promise<Selection | undefined> {
    try {
      const value = JSON.parse(await readFile(await safePath(directory, path), 'utf8'));
      if (value?.version !== 1 || !/^[a-f0-9]{64}$/.test(value.sourceKraHash) || !/^[a-f0-9]{64}$/.test(value.sourceColorHash)) {
        throw Error('无效的阴影交付记录');
      }
      shadowMode(value.mode);
      if (expectedMode && value.mode !== expectedMode) throw Error('阴影交付记录与分支不一致');
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors[path] = (error as Error).message;
    }
  }
  const file = (path: string) => artifactFile(directory, path);
  const [selection, maskRecord, mapsRecord] = await Promise.all([
    record(shadowArtifacts.selection),
    record('shadow/step01_mask/source.json', 'mask'),
    record(normalDepthDirectory + '/source.json', 'normal-depth').then(
      value => value ?? record(legacyNormalDepthDirectory + '/source.json', 'normal-depth'),
    ),
  ]);
  async function hash(path: string) {
    try { return await previewFileHash(await safePath(directory, path)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors[path] = (error as Error).message;
      return null;
    }
  }
  const maskSource = maskRecord ?? (selection?.mode === 'mask' ? selection : undefined);
  const mapsSource = mapsRecord ?? (selection?.mode === 'normal-depth' ? selection : undefined);
  const sourceHashes = maskSource || mapsSource
    ? await Promise.all([studioArtifacts.document, studioArtifacts.color].map(hash))
    : [];
  const stale = (r: Selection | undefined) => !!r && (sourceHashes[0] !== r.sourceKraHash || sourceHashes[1] !== r.sourceColorHash);
  const maskStale = stale(maskSource), mapsStale = stale(mapsSource);
  let mapError = errors[normalDepthDirectory + '/source.json']
    ?? errors[legacyNormalDepthDirectory + '/source.json']
    ?? (!mapsRecord && errors[shadowArtifacts.selection]);
  const maskError = errors['shadow/step01_mask/source.json'] ?? (!maskRecord && errors[shadowArtifacts.selection]);
  const paths = {
    ...studioArtifacts,
    maskDocument: shadowArtifacts.maskDocument,
    maskColor: shadowArtifacts.maskColor,
    bindings: shadowBindingsPath(directory),
    draftNormal: shadowArtifacts.draftNormal,
    draftDepth: shadowArtifacts.draftDepth,
  };
  const all = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => [key, await file(path)])));
  const maskAvailable = !!maskSource && !maskError && !maskStale && all.maskDocument.available && all.bindings.available;
  const publishedMaps = !mapError && !mapsStale && (!!mapsSource || !selection) && (all.normal.available || all.depth.available);
  let draftRecord;
  if (!mapsSource && !publishedMaps) {
    const draftDirectory = all.draftNormal.available && all.draftDepth.available ? normalDepthDirectory : legacyNormalDepthDirectory;
    if (draftDirectory === legacyNormalDepthDirectory) {
      [all.draftNormal, all.draftDepth] = await Promise.all(
        ['normal.png', 'depth.png'].map(fileName => file(draftDirectory + '/' + fileName)),
      );
    }
    if (all.draftNormal.available && all.draftDepth.available) {
      try {
        await safePath(directory, 'part-layering/references');
        draftRecord = await inspectDraftPreview(name, dir, draftDirectory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') mapError = (error as Error).message;
      }
    }
  }
  if (draftRecord && !sourceHashes.length) {
    sourceHashes.push(...await Promise.all([studioArtifacts.document, studioArtifacts.color].map(hash)));
  }
  const draftValid = !mapError && !!draftRecord && !stale(draftRecord);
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

  // Discover Cubism v3 5-file step snapshots (deformers.json v3 + parameters.json v1 + optional physics/vtube)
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
  let vtube: Artifact = { path: '', available: false, version: null };

  if (selectedStep) {
    try {
      if (rigStep && !discoveredSteps.includes(selectedStep)) {
        throw Error('指定的模型步骤不存在或不是有效的 Cubism v3 快照：' + selectedStep);
      }
      const kraRel = await resolveStepKraPath(directory, selectedStep);
      const docEntry = await file(kraRel);
      if (!docEntry.available) throw Error('模型步骤引用的 KRA 不可用：' + kraRel);
      files.bindings = await file(shadowBindingsPath(directory, selectedStep));
      const rigVer = await computeRigVersion(directory, selectedStep, kraRel);
      rig = {
        path: posix.join(selectedStep, STEP_FILES.deformers),
        stepDir: selectedStep,
        available: true,
        version: rigVer,
      };
      if (kraRel !== files.document.path) {
        files.document = docEntry;
        files.color = await file(kraRel.replace(/\.kra$/i, '.png'));
        rigDocument = true;
        const attachments = ['normal', 'depth'] as const;
        if (attachments.some(key => files[key].available)) {
          const presented = await safePath(directory, kraRel);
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
      [physics, vtube] = await Promise.all([
        file(posix.join(selectedStep, STEP_FILES.physics)),
        file(posix.join(selectedStep, STEP_FILES.vtube)),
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
  for (const step of discoveredSteps) {
    try {
      const stepKra = await resolveStepKraPath(directory, step);
      rigStepVersions[step] = await computeRigVersion(directory, step, stepKra);
    } catch {
      // Individual step errors are surfaced when selected
    }
    rigStepBindings[step] = step === selectedStep ? files.bindings : await file(shadowBindingsPath(directory, step));
    rigStepVTube[step] = step === selectedStep ? vtube : await file(posix.join(step, STEP_FILES.vtube));
  }
  let eyeProgress: { complete: boolean; accepted: string[] } | undefined;
  const eyeStep = discoveredSteps.includes('facial-rig/step04_eyes')
    ? 'facial-rig/step04_eyes'
    : discoveredSteps.includes('facial-rig/step03_eyes') ? 'facial-rig/step03_eyes' : 'facial-rig/step02_eyes';
  if (discoveredSteps.includes(eyeStep)) {
    const { status } = await readStep(await safePath(directory, eyeStep));
    const rounds = Object.keys(facialEyeRounds).map(id => ({ id }));
    const saved = await safePath(directory, eyeStep + '/rounds.json').then(path => readFile(path, 'utf8')).then(JSON.parse)
      .catch(() => []);
    eyeProgress = { complete: status === 'completed', accepted: Array.isArray(saved) && continuationPrefix(rounds, saved) ? saved : [] };
  }
  // 表情差分是运行包附加产物，不改变模型快照；单独暴露给 Studio 面板。
  const expressionStep = 'expressions/step04_verify';
  const [expressions, overviewSvg, overviewPng] = await Promise.all([
    file(posix.join(expressionStep, 'expressions.json')),
    file(posix.join(expressionStep, 'expressions-overview.svg')),
    file(posix.join(expressionStep, 'expressions-overview.png')),
  ]);
  const expressionsOverview = overviewPng.available ? overviewPng : overviewSvg;

  return {
    name,
    dir,
    files: describeFiles(files),
    baseFiles: describeFiles(baseFiles),
    rig: describe(rig),
    rigSteps: discoveredSteps,
    rigStepVersions,
    rigStepVTube,
    eyeProgress,
    rigStepBindings,
    expressions: describe(expressions),
    expressionsOverview: describe(expressionsOverview),
    expressionsStep: expressionStep,
    rigDocument,
    physics: describe(physics),
    vtube: describe(vtube),
    previewMode: mode,
    previewModes: availableModes,
    maskStale,
    mapsStale,
    previewDraft: useDraft,
    ...(useDraft ? { previewReview: draftRecord!.status, previewReviewReason: draftRecord!.reason } : {}),
    ...(selection ? { shadowMode: selection.mode, shadowStale: stale(selection) } : {}),
  };
}
