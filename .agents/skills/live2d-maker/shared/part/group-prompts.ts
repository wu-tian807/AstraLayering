import { stepKnowledge } from '../knowledge.ts';
import type { PartProfile } from './profile.ts';

// Prior knowledge of each part stage: knowledge/<section>/<step>/.
const knowledgeSteps = {
  initial: 'step08_initial', outline: 'step09_outline', children: 'step12_children', occlusion: 'step14_occlusion',
} as const;
export type PartStage = keyof typeof knowledgeSteps;
export function partKnowledge(profile: Pick<PartProfile, 'id'>, stage: PartStage) {
  return stepKnowledge(profile.id, knowledgeSteps[stage]);
}
