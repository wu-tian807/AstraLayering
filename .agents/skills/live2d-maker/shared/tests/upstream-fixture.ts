import { createHash } from 'node:crypto';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { sectionDirectory } from '../paths.ts';
import { artifactPath, svgHash } from '../part/artifact-facts.ts';
import { writeAtomic } from '../part/groups.ts';
import { groupStep } from '../part/part-steps.ts';

export async function seedUpstream(name: string, section: 'part-layering' | 'clothing-part-layering', root?: string): Promise<string> {
  const directory = sectionDirectory(name, section, root);
  const files: Record<string, string> = {
    'parts/fixture.svg': 'fixture part',
    'groups.json': '{"groups":[{"id":"fixture","kind":"part","groups":[]}]}',
    'occlusion.json': JSON.stringify({ version: 2, direction: 'back-to-front', sourceHash: 'fixture', layers: [
      { id: 'fixture', level: 0, note: 'fixture', check: { passed: true, note: 'checked' } },
    ] }),
    [section === 'part-layering' ? 'references/base-subject.png' : 'references/clothing.png']: 'fixture reference',
  };
  if (section === 'clothing-part-layering') files['../part-layering/references/simplified-subject.png'] = 'clothed character';
  for (const [file, content] of Object.entries(files)) {
    const path = join(directory, file);
    try { await stat(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
  }
  return directory;
}

export async function seedReusablePart(directory: string, id: string, marker: 'completed' | 'running' = 'completed') {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="40"><rect x="3" y="4" width="16" height="20"/></svg>';
  const png = await sharp({ create: { width: 8, height: 10, channels: 4, background: '#1100ffff' } }).png().toBuffer();
  const reuseImage = { x: 3, y: 4, scale: 2, width: 8, height: 10, sha256: createHash('sha256').update(png).digest('hex') };
  const step = groupStep(directory, id, 'outline').directory;
  const published = artifactPath(directory, id, 'image');
  await Promise.all([
    writeAtomic(artifactPath(directory, id, 'completion'), svg),
    writeAtomic(artifactPath(directory, id, 'outline'), svg),
    writeAtomic(published, png),
    writeAtomic(join(step, 'geometry.json'), JSON.stringify({ groupId: id, sha256: svgHash(svg), reuseImage })),
    writeAtomic(join(step, `.${marker}`), ''),
  ]);
  return { png, published, placement: [3, 4, 16, 20], size: [8, 10], sha256: reuseImage.sha256 };
}
