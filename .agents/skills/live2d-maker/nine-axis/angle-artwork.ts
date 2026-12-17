import { kraTaskPaths } from '../shared/kra-paths.ts';
import { shadowArtifacts } from '../shared/shadow.ts';

export async function angleArtwork(_root: string) { return kraTaskPaths.characterAssembled; }
export async function headModelArtwork(root: string, _step: string) { return angleArtwork(root); }
export function shadowBindingsPath(_root: string, _step?: string) { return shadowArtifacts.bindings; }
