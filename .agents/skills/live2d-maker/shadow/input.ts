import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { simplifiedCharacter } from '../shared/upstream.ts';
import { readClothingDecision } from '../shared/part/dressup.ts';
import { requireStepInputs } from '../shared/step-section.ts';
import { partFiles } from '../shared/step-paths.js';
import { companionPngPath, kraFileNames } from '../shared/kra-paths.ts';
import { taskDirectory } from '../shared/paths.ts';
import type { ChainStep } from '../shared/step-chain.ts';

import { assemblyVersion } from '../workflow/assembly-version.ts';

export type ShadowInput = {
  characterKra: string; characterColor: string; simplifiedCharacter: string;
  structureFiles: string[]; assemblyCommit?: string;
};
export function isShadowInput(value: unknown): value is ShadowInput {
  const input = value as ShadowInput | null;
  return !!input && [input.characterKra, input.characterColor, input.simplifiedCharacter]
    .every(path => typeof path === 'string' && !!path.trim())
    && Array.isArray(input.structureFiles) && input.structureFiles.every(path => typeof path === 'string');
}
// Both modes read the same input; the mode only picks which step01 runs.
export async function resolveShadowInput(name: string, root: string): Promise<ShadowInput> {
  const task = taskDirectory(name, root);
  const assembledKra = kraFileNames.characterAssembled, assembledColor = companionPngPath(assembledKra);
  const assembly = await assemblyVersion(task, [assembledKra, assembledColor]);
  const structureFiles: string[] = [];
  const clothing = (await readClothingDecision(task))?.dressed !== false;
  for (const id of clothing ? ['part-layering', 'clothing-part-layering'] : ['part-layering']) {
    const files = partFiles(id), paths = [files.groups, files.occlusion];
    await requireStepInputs('阴影与贴图', task, paths.map(path => ({ path, source: id })));
    structureFiles.push(...paths.map(path => join(task, path)));
  }
  return { characterKra: join(assembly.directory, assembledKra), assemblyCommit: assembly.commit,
    characterColor: join(assembly.directory, assembledColor),
    simplifiedCharacter: await simplifiedCharacter(name, root), structureFiles };
}
// The assembly's last step, which must be completed before shadow runs.
export function assemblyStep(input: ShadowInput): ChainStep {
  return { id: 'character-assembly/step01', directory: join(dirname(input.simplifiedCharacter), 'character-assembly', 'step01') };
}
export function inputDirectories(input: ShadowInput): string[] {
  return [...new Set([dirname(dirname(input.characterKra)), dirname(dirname(input.simplifiedCharacter)),
    ...input.structureFiles.map(dirname)])];
}
export async function fileHash(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}
