import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stepAnimationSource, stepExpressionSource, stepFormSource } from '../deformer/snapshot.js';
import type { LegacySnapshot } from '../deformer/types.js';

// Reproduce an old on-disk project for read-only tests. No authoring API can save v1.
export async function installLegacyFixture(root: string, step: string, snapshot: LegacySnapshot) {
  async function put(relative: string, value: unknown) {
    const file = join(root, relative);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value));
  }
  for (const key of ['parameters', 'deformers', 'physics', 'vtube', 'motions', 'expressions'] as const) {
    if (snapshot[key] !== undefined) await put(join(step, key + '.json'), snapshot[key]);
  }
  for (const [source, doc] of snapshot.forms) await put(stepFormSource(step, source), doc);
  for (const [source, doc] of snapshot.animations ?? []) await put(stepAnimationSource(step, source), doc);
  for (const [source, doc] of snapshot.expressionDocs ?? []) await put(stepExpressionSource(step, source), doc);
}
