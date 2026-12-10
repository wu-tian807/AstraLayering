// Relative to <dir>/<name>. Keep producer output and workbench discovery aligned.
// The lighting files reserve the output contract for the upcoming lighting section;
// their absence does not prevent previewing the assembled character.
import { companionPngPath, kraTaskPaths } from './kra-paths.ts';

export const studioArtifacts = {
  document: kraTaskPaths.characterAssembled,
  color: companionPngPath(kraTaskPaths.characterAssembled),
  normal: "lighting/normal.png",
  depth: "lighting/depth.png",
} as const;
