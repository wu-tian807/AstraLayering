import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStep } from '../shared/step-chain.ts';
import { facialRigSteps } from '../shared/facial-rig.ts';
import { resolveStepKraPath } from '../shared/deformer/kra-catalog.ts';
import { currentFacialVerification, discoverFacialUpstream, facialArtworkSource, facialCleanOverlaysSource,
  artworkVersion, facialSource, stepContentVersion } from './preparation.ts';
import { readInheritance } from './inheritance.ts';

/** 选择已交付的嘴部、眉部或完整五官。已开始重做的交付不能回退到更早的模型。 */
export async function facialDeliveryStep(root: string) {
  for (const id of ['step95_legacy-verify', 'step04_brows', 'step03_mouth']) {
    const path = 'facial-rig/' + id;
    const { status } = await readStep(join(root, path));
    if (status === 'completed') return path;
    if (status !== 'absent') throw Error(path + ' 尚未完成');
  }
  throw Error('未找到已完成的 facial-rig/step03_mouth、step04_brows 或 step95_legacy-verify。旧六步工程请显式迁移。');
}

/** 生产和导出复用五官已有的上游与继承记录，不在下游另存摘要。 */
export async function validateFacialDelivery(root: string, step: string, official?: string) {
  const scoped = step === 'facial-rig/step03_mouth' || step === 'facial-rig/step04_brows';
  const source = scoped ? await facialCleanOverlaysSource(root) : await facialSource(root);
  if (!source || (await readStep(join(root, step))).status !== 'completed') throw Error(step + ' 缺少有效来源或完成标记');
  const upstream = official ?? await discoverFacialUpstream(root);
  const document = await resolveStepKraPath(root, upstream);
  if (source.step !== upstream || (source.upstreamDocument ?? source.document) !== document) {
    throw Error(step + ' 的正式九轴来源已变化');
  }
  // 早期验收快照没有版本字段，保留原导出兼容路径。
  if (!scoped && source.inputVersion === undefined) return source;
  const artwork = await facialArtworkSource(root);
  const clean = await facialCleanOverlaysSource(root);
  if (scoped || artwork || clean) {
    if (!artwork || !clean || artwork.step !== upstream || clean.step !== upstream || clean.document !== source.document
      || (clean.artworkVersion && clean.artworkVersion !== await artworkVersion(root, clean.document))
      || artwork.inputVersion !== await stepContentVersion(root, upstream, document)
      || clean.inputVersion !== await stepContentVersion(root, 'facial-rig/step01_artwork', artwork.document)) {
      throw Error(step + ' 五官画稿来源已变化');
    }
  }
  if (!scoped && source.inputVersion !== await stepContentVersion(root, upstream, source.document)) {
    throw Error(step + ' 五官准备来源已变化');
  }
  let previous: string | undefined;
  for (const id of facialRigSteps) {
    const current = 'facial-rig/' + id;
    if ((await readStep(join(root, current))).status !== 'completed') throw Error(current + ' 尚未完成');
    if (previous && id !== 'step02_clean-overlays' && id !== 'step91_legacy-preparation'
      && (await readInheritance(root, current))?.version !== await stepContentVersion(root, previous)) {
      throw Error(current + ' 五官继承记录已失效');
    }
    if (scoped && (id === 'step03_mouth' || id === 'step04_brows')) {
      const report = JSON.parse(await readFile(join(root, current, 'validation.json'), 'utf8'));
      if (report.stage !== id.slice(7) || !Array.isArray(report.authoredPoses) || !report.authoredPoses.length
        || report.diagnostics?.some((item: { severity: string }) => item.severity === 'error')) {
        throw Error(current + ' 缺少有效的制作记录');
      }
    }
    if (step === current) break;
    previous = current;
  }
  if (!scoped && !await currentFacialVerification(root, step)) throw Error(step + ' 五官验收记录已失效');
  return source;
}
