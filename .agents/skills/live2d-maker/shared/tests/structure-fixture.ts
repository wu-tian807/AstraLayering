import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { partPath } from '../part/artifact-facts.ts';
import { createStructureTools } from '../raster/structure-tools.ts';

// Simulate a drawing agent saving SVG pixels, then committing the matching
// logical structure through the same controlled tool as a real step01.
export async function splitStructure(source: string) {
  const groups = JSON.parse(await readFile(partPath(source, 'groups'), 'utf8'));
  groups.groups.push({ id: 'new_part', kind: 'part', groups: [] });
  const plan = JSON.parse(await readFile(partPath(source, 'occlusion'), 'utf8'));
  plan.layers.push({ id: 'new_part', level: 17, note: 'new independent part', check: { passed: true, note: 'checked' } });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0H10V10H0Z"/></svg>';
  await writeFile(join(partPath(source, 'parts'), 'new_part.svg'), svg);
  await createStructureTools({ directory: source, parts: partPath(source, 'parts') })[0].execute(
    { groups: groups.groups, layers: plan.layers }, new AbortController().signal);
  const files: Record<string, string> = {
    [partPath(source, 'groups')]: await readFile(partPath(source, 'groups'), 'utf8'),
    [partPath(source, 'occlusion')]: await readFile(partPath(source, 'occlusion'), 'utf8'), [join(partPath(source, 'parts'), 'new_part.svg')]: svg,
  };
  return files;
}
