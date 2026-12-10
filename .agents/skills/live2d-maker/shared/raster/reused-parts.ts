import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { artifactPath, readJson, readOptional } from '../part/artifact-facts.ts';
import { normalizeGroups, walkGroups, writeAtomic } from '../part/groups.ts';
import { groupStep } from '../part/part-steps.ts';
import { readStep, type StepStatus } from '../step-chain.ts';
import type { PartLayeringInput } from './input.ts';

export async function seedReusedPartImages(output: string, input: PartLayeringInput, status: StepStatus) {
  if (status === 'completed') return;
  const { directory } = input;
  const reusedDir = join(output, 'workspace', 'reused-parts');
  const groups = normalizeGroups((await readJson(join(directory, 'groups.json')))?.groups);
  for (const { group } of walkGroups(groups)) {
    if (group.groups.length) continue;
    const { id } = group;
    const destination = join(reusedDir, `${id}.png`);
    if (status !== 'absent' && existsSync(destination)) continue;
    const step = groupStep(directory, id, 'outline').directory;
    if ((await readStep(step)).status !== 'completed') continue;
    const png = await readOptional(artifactPath(directory, id, 'image'));
    if (png) await writeAtomic(destination, png);
  }
}
