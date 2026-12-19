import { stepExpressionFiles, stepFormFiles, stepMotionFiles } from './deformer/snapshot.js';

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
