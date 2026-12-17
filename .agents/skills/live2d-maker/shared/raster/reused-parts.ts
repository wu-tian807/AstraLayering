import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { partPath, artifactPath, readJson, readOptional } from '../part/artifact-facts.ts';
import { normalizeGroups, walkGroups, writeAtomic } from '../part/groups.ts';
import { type StepStatus } from '../step-chain.ts';
import type { PartLayeringInput } from './input.ts';

export async function seedReusedPartImages(output: string, input: PartLayeringInput, status: StepStatus) {
  if (status === 'completed') return;
  const { directory } = input;
  const reusedDir = join(output, 'reused-parts');
  const groups = normalizeGroups((await readJson(partPath(directory, 'groups')))?.groups);
  for (const { group } of walkGroups(groups)) {
    if (group.groups.length) continue;
    const { id } = group;
    const destination = join(reusedDir, `${id}.png`);
    if (status !== 'absent' && existsSync(destination)) continue;
    if (!existsSync(artifactPath(directory, id, 'completion'))) continue;
    const png = await readOptional(artifactPath(directory, id, 'image'));
    if (png) await writeAtomic(destination, png);
  }
}
