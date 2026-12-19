import { selectedHeadFrames } from './head-references.ts';
import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { headModels, nineAxisAngleRounds } from './nine-axis.ts';
import { bodyModels } from '../body-nine-axis/physics-stage.ts';
import { isNativeBodyStep } from './body-nine-axis.ts';
import { defaultMotionActiveIdleStep, defaultMotionPlanStep } from './default-motion.ts';
import { snapshotFiles } from './deformer/snapshot-chain.ts';
import { STEP_FILES, stepExpressionFiles, stepFormFiles, stepMotionFiles } from './deformer/snapshot.js';

const present = (path: string) => lstat(path).then(info => info.isFile() && info.size > 0, () => false);

export async function nativeHeadStep(root: string, id: string) {
  return headModels.ids.some(model => model === id) && await present(join(dirname(root), STEP_FILES.parameters));
}

export function headSnapshotFiles(root: string, id: string, strict = false) {
  const model = headModels.ids.find(model => model === id);
  if (!model) throw Error('未知的头部模型步骤：' + id);
  return snapshotFiles(dirname(root), headModels.stage(model), strict);
}

export const videoFiles = ['upper-body.png', 'crop.json', 'videos.json', ...nineAxisAngleRounds.map(g => g + '.mp4')]
  .map(name => 'videos/' + name);

export async function frameFiles(task: string) {
  const directory = join(task, 'frames'), manifest = 'selected-frames.json';
  const selected = await present(join(directory, manifest)) ? await selectedHeadFrames(directory, nineAxisAngleRounds) : undefined;
  const images = nineAxisAngleRounds.flatMap(name => [name + '.png', ...(selected?.[name].references ?? []).map(item => item.path)]);
  return [manifest, 'views.json', ...images.flatMap(image => [image, 'frames/' + image])]
    .map(file => 'frames/' + file);
}

export async function nineAxisDeliveries(root: string, id: string): Promise<string[]> {
  const task = dirname(root);
  if (id === 'step01_video') return videoFiles.map(file => join(task, file));
  if (id === 'step02_frames') return (await frameFiles(task)).map(file => join(task, file));
  return headModels.ids.some(model => model === id) ? headSnapshotFiles(root, id) : [];
}

export async function bodyDeliveries(root: string, id: string) {
  return isNativeBodyStep(id) ? snapshotFiles(dirname(root), bodyModels.stage(id)) : [];
}

export const artworkRoles = {
  step01_artwork: ['facial_rig_artwork', '五官画稿补全'],
  'step02_clean-overlays': ['facial_rig_clean_overlays', '隐藏非基础表情图案'],
  'step05_eye-detail': ['facial_rig_eye_detail', '眼部晶体精修与细节分层'],
} as const;
export const facialManifest = 'facial_parts_manifest.json';
const tables = ['deformers.json', 'parameters.json'];

export function facialFiles(id: string) {
  if (Object.hasOwn(artworkRoles, id)) return [...tables, 'character.kra', facialManifest];
  if (id === 'step07_eye-physics') return [...tables, 'physics.json'];
  if (id === 'step08_facial-vtube') return [...tables, 'vtube.json'];
  if (id === 'step09_expressions') return [...tables, 'expressions.json'];
  return [...tables];
}

export async function facialOutputs(task: string, id: string) {
  return [...new Set([
    ...facialFiles(id), ...await stepFormFiles(task, '.'),
    ...(id === 'step09_expressions' ? await stepExpressionFiles(task, '.') : []),
  ])];
}

export const activeFiles = ['deformers.json', 'parameters.json', 'physics.json', 'motions.json'];
export async function activeOutputs(task: string) {
  return [...new Set([...activeFiles, ...await stepFormFiles(task, '.'), ...await stepMotionFiles(task, '.')])];
}

export async function facialDeliveries(root: string, id: string) {
  const task = dirname(root);
  return (await facialOutputs(task, id)).map(file => join(task, file));
}

export async function motionDeliveries(root: string, id: string) {
  const task = dirname(root);
  if (id === defaultMotionPlanStep) return [join(task, 'motion-plan.json')];
  if (id === defaultMotionActiveIdleStep) return (await activeOutputs(task)).map(file => join(task, file));
  return [];
}
