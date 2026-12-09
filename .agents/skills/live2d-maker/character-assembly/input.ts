import { STEP_KRA_NAME, stepFilePath } from '../shared/kra/document.ts';
import { steps as characterSteps } from '../raster-layering/steps.ts';
import { steps as clothingSteps } from '../clothing-raster-layering/steps.ts';
import { dirname, join } from 'node:path';
import { MissingUpstream, requireUpstream, simplifiedCharacter } from '../shared/upstream.ts';
import { readClothingDecision } from '../shared/part/dressup.ts';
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
  const finalKra = async (section: 'raster-layering' | 'clothing-raster-layering') => {
    const steps = section === 'raster-layering' ? characterSteps : clothingSteps;
    const path = join(steps.at(-1)!.id, STEP_KRA_NAME);
    const directory = await requireUpstream(name, section, [{ path }], root);
    return stepFilePath(directory, path);
  };
  const characterKra = await finalKra('raster-layering');
  // Older runs that drew the clothing lane anyway keep assembling it.
  const decision = await readClothingDecision(taskDirectory(name, root));
  const loadClothing = () => finalKra('clothing-raster-layering');
  const clothing = decision?.dressed !== false ? await loadClothing()
    : decision.source ? undefined : await loadClothing().catch(error => {
      if (error instanceof MissingUpstream) return undefined;
      throw error;
    });
  return {
    characterKra, clothingKra: clothing ?? null,
    ...(decision?.dressed === false && !clothing ? { copyReason: decision.reason } : {}),
    simplifiedCharacter: await simplifiedCharacter(name, root),
  };
}

export function inputDirectories(input: AssemblyInput): string[] {
  return [input.characterKra, input.clothingKra, input.simplifiedCharacter].filter(path => path !== null).map(path => dirname(dirname(path)));
}
