import { dirname } from 'node:path';
import { sectionDirectory } from '../paths.ts';
import { partFiles } from '../step-paths.js';
import { partPath, readJson } from '../part/artifact-facts.ts';
import { normalizeGroups, walkGroups } from '../part/groups.ts';
import { requireStepInputs } from '../step-section.ts';
import { simplifiedCharacter } from '../upstream.ts';

export type PartLayeringInput = { directory: string; parts: string; inputs?: string[]; originalCharacter?: string };
export const partReferenceFile = (section: 'part-layering' | 'clothing-part-layering') =>
  partFiles(section).reference;

export function isPartLayeringInput(value: unknown): value is PartLayeringInput {
  const input = value as PartLayeringInput | null;
  return !!input && typeof input.directory === 'string' && typeof input.parts === 'string';
}

export async function resolvePartInput(name: string, section: 'part-layering' | 'clothing-part-layering', root?: string): Promise<PartLayeringInput> {
  const directory = sectionDirectory(name, section, root), files = partFiles(section);
  const inputs = [files.reference, files.groups, files.occlusion];
  await requireStepInputs('绘制', dirname(directory), inputs.map(path => ({ path, source: section })));
  const groups = normalizeGroups((await readJson(partPath(directory, 'groups'))).groups);
  if (!groups.length) throw new Error(section + ' 还没有可用分组');
  const pieces = await requireStepInputs('绘制', dirname(directory), walkGroups(groups)
    .filter(item => !item.group.groups.length).map(({ group }) => ({ path: files.parts + '/' + group.id + '.svg', source: section })));
  return { directory, inputs: [...inputs, ...pieces], parts: partPath(directory, 'parts'), ...(section === 'clothing-part-layering'
    ? { originalCharacter: await simplifiedCharacter(name, root) } : {}) };
}
