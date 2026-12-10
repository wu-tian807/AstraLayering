import { angleScale, type AngleScale } from './angles.ts';
import type { Built } from './legacy-head-geometry.ts';
import { buildContinuation, syncAuthorAndExportRecord } from './continuation.ts';
import type { MaterialLoader } from './kra-materials.ts';
// The jaw continuation keeps the full authored hierarchy. Existing line/mask
// layers from the earlier turns may be refined; no mandatory rig is introduced.
export async function buildJawLine(directory:string,angleXY:string,scale:AngleScale=angleScale(),materialize?:MaterialLoader):Promise<Built>{return buildContinuation(directory,angleXY,'jaw',scale,materialize);}
export async function finishJawLine(directory:string,angleXY:string,scale:AngleScale=angleScale(),materialize?:MaterialLoader):Promise<number>{
  const built=await buildJawLine(directory,angleXY,scale,materialize);
  await syncAuthorAndExportRecord(directory, 'jaw', built);
  return built.doc.parts.length;
}
