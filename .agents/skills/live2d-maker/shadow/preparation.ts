import { prepareFileInputs } from '../shared/agents/inputs.ts';
import { stepKnowledge } from '../shared/knowledge.ts';

export const referencePath = (name: string) => stepKnowledge('shadow', 'step01_mask').reference(name);

export async function prepareMaskReferences(output: string) {
  await prepareFileInputs(output, ['skirt.png', 'hair.png'].map(name => ({ name, source: referencePath(name) })));
}
