import { existsSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { artifactPath, matchesHash, readJson, readOptional, readPublishedPartImage } from '../part/artifact-facts.ts';
import { normalizeGroups, walkGroups, writeAtomic } from '../part/groups.ts';
import { groupStep } from '../part/part-steps.ts';
import { readStep, type StepStatus } from '../step-chain.ts';
import type { PartLayeringInput } from './input.ts';

export async function readReusedPartImage(input: PartLayeringInput, id: string) {
  const { directory } = input;
  const step = groupStep(directory, id, 'outline').directory;
  if ((await readStep(step)).status !== 'completed') return;
  const record = await readJson(join(step, 'geometry.json')).catch(error => {
    if (!(error instanceof SyntaxError)) throw error;
  });
  const reuse = record?.reuseImage;
  if (record?.groupId !== id || !reuse) return;
  const { x, y, scale, width, height, sha256 } = reuse;
  if (![x, y, scale, width, height, scale * width, scale * height].every(Number.isFinite)
      || scale <= 0 || width <= 0 || height <= 0) return;
  const [svg, image] = await Promise.all([
    readOptional(artifactPath(directory, id, 'completion')), readPublishedPartImage(directory, id, sha256),
  ]);
  if (!svg || !image || !matchesHash(svg, record.sha256)) return;
  const info = await sharp(image).metadata().catch(() => undefined);
  if (info?.format !== 'png' || info.autoOrient.width !== width || info.autoOrient.height !== height) return;
  return { image, sha256, size: [width, height], placement: [x, y, width * scale, height * scale] };
}

export async function seedReusedPartImages(output: string, input: PartLayeringInput, sourceImage: string, status: StepStatus) {
  if (status === 'completed') return;
  const reusedDir = join(output, 'workspace', 'reused-parts');
  const manifest = join(reusedDir, 'manifest.json');
  const seeded = status !== 'absent' && existsSync(manifest);
  const groups = normalizeGroups((await readJson(join(input.directory, 'groups.json')))?.groups);
  const parts = [];
  for (const { group } of walkGroups(groups)) {
    if (group.groups.length) continue;
    const id = group.id;
    const imagePath = join(reusedDir, `${id}.png`);
    // Once the manifest exists, the drawing session owns every existing copy.
    if (seeded && existsSync(imagePath)) continue;
    const reuse = await readReusedPartImage(input, id);
    if (!reuse) continue;
    const { image, ...details } = reuse;
    await writeAtomic(imagePath, image);
    parts.push({ part_id: id, imagePath, ...details });
  }
  if (!seeded && parts.length) {
    const { autoOrient: { width, height } } = await sharp(sourceImage).metadata();
    await writeAtomic(manifest, JSON.stringify({ version: 1, canvas: [width, height], parts }, null, 2) + '\n');
  }
}
