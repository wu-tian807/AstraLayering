import { dirname, join } from 'node:path';
import { simplifiedCharacter } from '../shared/upstream.ts';
import { readClothingDecision } from '../shared/part/dressup.ts';
import { requireStepInputs } from '../shared/step-section.ts';
import { companionPngPath, kraFileNames } from '../shared/kra-paths.ts';
import { taskDirectory } from '../shared/paths.ts';

// clothingKra is null when the base subject has no dress-up: the clothing lane
// does not run and assembly copies the character result.
export type AssemblyInput = { characterKra: string; clothingKra: string | null; simplifiedCharacter: string; copyReason?: string };

export function isAssemblyInput(value: unknown): value is AssemblyInput {
  const input = value as AssemblyInput | null;
  const path = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  return !!input && path(input.characterKra) && path(input.simplifiedCharacter) && (input.clothingKra === null || path(input.clothingKra));
}

export async function resolveAssemblyInput(name: string, root: string): Promise<AssemblyInput> {
  const task = taskDirectory(name, root);
  const decision = await readClothingDecision(task);
  const characterKra = join(task, kraFileNames.characterDressupBase);
  const clothingKra = decision?.dressed === false ? null : join(task, kraFileNames.clothingSoftEdges);
  await requireStepInputs('character-assembly/step01', task, [
    { path: characterKra, source: 'raster-layering' },
    clothingKra ? { path: clothingKra, source: 'clothing-raster-layering' }
      : { path: companionPngPath(characterKra), source: 'raster-layering' },
  ]);
  return {
    characterKra, clothingKra,
    ...(!clothingKra && decision ? { copyReason: decision.reason } : {}),
    simplifiedCharacter: await simplifiedCharacter(name, root),
  };
}

export function inputDirectories(input: AssemblyInput): string[] {
  return [input.characterKra, input.clothingKra, input.simplifiedCharacter].filter(path => path !== null).map(path => dirname(path));
}
