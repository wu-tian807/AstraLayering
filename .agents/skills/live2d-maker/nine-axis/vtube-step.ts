import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { trackingMap } from '../shared/deformer/tracking.ts';
import { headModels, headVtubeStep } from '../shared/nine-axis.ts';

export async function writeHeadVtube(task: string) {
  const stage = headModels.stage(headVtubeStep);
  const catalog = parseKraCatalog(await readFile(join(task, stage.artwork!)));
  const { base, seed } = await openSnapshotStage(task, stage, catalog);
  return seed({ ...base, vtube: trackingMap(base.parameters) });
}
