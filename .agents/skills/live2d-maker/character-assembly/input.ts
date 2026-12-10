import { dirname, join } from 'node:path';
import { requireUpstream, simplifiedCharacter } from '../shared/upstream.ts';
import { readClothingDecision } from '../shared/part/dressup.ts';
import { kraFileNames } from '../shared/kra-paths.ts';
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
  const characterRelative = `step03/${kraFileNames.characterDressupBase}`;
  const clothingRelative = `step02/${kraFileNames.clothingSoftEdges}`;
  const character = await requireUpstream(name, 'raster-layering', [{ path: characterRelative }], root);
  // Older runs that drew the clothing lane anyway keep assembling it.
  const entries = [{ path: clothingRelative }];
  const decision = await readClothingDecision(taskDirectory(name, root));
  const loadClothing = () => requireUpstream(name, 'clothing-raster-layering', entries, root);
  const clothing = decision?.dressed !== false ? await loadClothing()
    : decision.source ? undefined : await loadClothing().catch(() => undefined);
  return {
    characterKra: join(character, characterRelative),
    clothingKra: clothing ? join(clothing, clothingRelative) : null,
    ...(decision?.dressed === false && !clothing ? { copyReason: decision.reason } : {}),
    simplifiedCharacter: await simplifiedCharacter(name, root),
  };
}

export function inputDirectories(input: AssemblyInput): string[] {
  return [input.characterKra, input.clothingKra, input.simplifiedCharacter].filter(path => path !== null).map(path => dirname(dirname(path)));
}
