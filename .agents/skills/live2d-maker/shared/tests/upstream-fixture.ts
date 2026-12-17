import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { partFiles } from '../step-paths.js';
import { sectionDirectory } from '../paths.ts';
import { artifactPath } from '../part/artifact-facts.ts';
import { partitionSvg } from '../part/layer-geometry.ts';
import { writeAtomic } from '../part/groups.ts';
import { groupStep } from '../part/part-steps.ts';

export async function seedUpstream(name: string, section: 'part-layering' | 'clothing-part-layering', root?: string): Promise<string> {
  const directory = sectionDirectory(name, section, root);
  const layout = partFiles(section);
  const files: Record<string, string> = {
    [layout.parts + '/fixture.svg']: 'fixture part',
    [layout.groups]: '{"groups":[{"id":"fixture","kind":"part","groups":[]}]}',
    [layout.occlusion]: JSON.stringify({ version: 2, direction: 'back-to-front', sourceHash: 'fixture', layers: [
      { id: 'fixture', level: 0, note: 'fixture', check: { passed: true, note: 'checked' } },
    ] }),
    [layout.reference]: 'fixture reference',
  };
  if (section === 'clothing-part-layering') files['simplified-subject.png'] = 'clothed character';
  for (const [file, content] of Object.entries(files)) {
    const path = join(dirname(directory), file);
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
  const svg = partitionSvg(id, { width: 32, height: 40 }, { preserve: 'M4 4H20V24H4Z' });
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="20"><rect x="2" y="2" width="8" height="10" fill="#1100ff"/></svg>')).png().toBuffer();
  const step = groupStep(directory, id, 'outline').directory;
  const published = artifactPath(directory, id, 'image');
  await Promise.all([
    writeAtomic(artifactPath(directory, id, 'completion'), svg),
    writeAtomic(published, png),
    writeAtomic(join(step, `.${marker}`), ''),
  ]);
  return { png, published };
}
