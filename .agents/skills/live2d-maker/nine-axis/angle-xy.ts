import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { checkSelectedFrames } from './turn.ts';
import { join } from 'node:path';
import sharp from 'sharp';
import { angleScale, type AngleScale } from './angles.ts';
import { writeBuilt, type Built } from './head.ts';
import { buildContinuation, readUpstream, startContinuation } from './continuation.ts';
export const corners=['left-up','left-down'] as const;
export type Corner=typeof corners[number];
// Selection belongs to the agent; completion only verifies that both fits
// still refer to its recorded video frames and traces.
export async function checkCornerReferences(directory:string,size:number,framesDirectory=directory,videoDirectory=framesDirectory) {
  await checkSelectedFrames(framesDirectory,corners,size,videoDirectory);
  for(const corner of corners)await readFile(join(directory,`${corner}-fit-report.json`));
}
export async function writeLinearCorners(directory:string,angleY:string,scale:AngleScale=angleScale()) {
  const upstream=await readUpstream(angleY),doc=startContinuation(upstream.doc,'xy',scale);
  await mkdir(directory,{recursive:true});const path=join(directory,'linear.json'),temporary=`${path}.${randomUUID()}.tmp`;
  await writeFile(temporary,JSON.stringify(doc)+'\n');await rename(temporary,path);
}
export async function buildAngleXY(directory:string,angleY:string,scale:AngleScale=angleScale()):Promise<Built>{return buildContinuation(directory,angleY,'xy',scale);}
export async function finishAngleXY(directory:string,angleY:string,scale:AngleScale=angleScale(),framesDirectory=directory,videoDirectory=framesDirectory):Promise<number>{
  const built=await buildAngleXY(directory,angleY,scale);await writeBuilt(directory,built);
  const size=(await sharp(join(framesDirectory,'left-up.png')).metadata()).width!;
  await checkCornerReferences(directory,size,framesDirectory,videoDirectory);
  return built.doc.parts.length;
}
