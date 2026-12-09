import { readFile } from 'node:fs/promises';
import { prepareFileInputs } from '../shared/agents/inputs.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { openKra } from '../shared/kra/document.ts';
import { kraLayers } from './delivery.ts';
import { type ShadowInput } from './input.ts';
import { matchLayerPart } from '../shared/layer-names.ts';

export const referenceNames = ['production.md', 'skirt.png', 'hair.png'] as const;
export const referencePath = (name: string) => stepKnowledge('shadow', 'step01_mask').reference(name);
export type InputIndex = { version: 1; sourceHash: string; parts: { id: string; name: string; note: string; depth?: unknown }[];
  layers: { uuid: string; name: string; parent: string; type: string; nameMatch: string | null; maskState?: Record<string,string> }[] };

export async function inputIndex(input: ShadowInput): Promise<InputIndex> {
  const parts: InputIndex['parts'] = [];
  for (const path of input.structureFiles.filter(p => p.endsWith('groups.json'))) {
    const namespace = path.includes('clothing-part-layering') ? 'clothing:' : 'character:';
    const depthPath = path.replace(/groups\.json$/, 'occlusion.json');
    const depths = JSON.parse(await readFile(depthPath, 'utf8')).layers ?? [];
    const walk = (nodes: any[]) => { for (const n of nodes) {
      const d = depths.find((x: any) => x.id === n.id);
      parts.push({ id: namespace + n.id, name: n.name ?? n.id, note: n.note ?? '', ...(d ? { depth: d.levels ?? d.level } : {}) });
      walk(n.groups ?? []);
    } };
    walk(JSON.parse(await readFile(path, 'utf8')).groups ?? []);
  }
  const { xml, revision } = await openKra(input.characterKra).nativeSnapshot();
  const layers = [...kraLayers(xml)].map(([uuid, n]) => {
    const maskState = n.nodetype.endsWith('mask') ? Object.fromEntries(
      ['visible', 'x', 'y', 'opacity', 'compositeop', 'channelflags', 'alphainherit'].filter(k => n[k] !== undefined).map(k => [k, n[k]])) : undefined;
    return { uuid, name: n.name, parent: n.parent, type: n.nodetype, nameMatch: matchLayerPart(n.name ?? '', parts.map(p => p.id)),
      ...(maskState ? {maskState} : {}) };
  });
  return { version: 1, sourceHash: revision, parts, layers };
}
export async function prepareMaskReferences(output: string, input: ShadowInput) {
  await prepareFileInputs(output, [
    ...referenceNames.map(name => ({ name, source: referencePath(name) })),
    { name: 'inputs.json', content: JSON.stringify(await inputIndex(input), null, 2) + '\n' },
  ]);
}
