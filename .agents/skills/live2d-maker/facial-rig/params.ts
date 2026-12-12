import { insertKeyform, resolveGroup } from '../shared/deformer/mutate.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { facialMouthRest } from '../shared/facial-rig.ts';
import { blinkKeys } from './eye-shape.ts';

export type BlinkBinding = 'eye-l-open' | 'eye-r-open';

// A partial draft may contain only an intermediate pose or a blink correction.
export function hasFacialDraft(snapshot: StepSnapshot, id: string) {
  return snapshot.parameters.bindings.some(binding => {
    if (binding.id !== id && binding.id !== id + '-closed-correction') return false;
    const group = resolveGroup(snapshot.forms, binding.source);
    return Object.values(binding.keyforms).some(pose => pose !== 'rest' && Object.keys(group.poses[pose] ?? {}).length);
  });
}

// Subdivide only the opening axis and preserve existing poses during interpolation.
function fillOpeningKeys(snapshot: StepSnapshot, id: BlinkBinding | 'mouth-shape', values: readonly number[]) {
  const binding = () => snapshot.parameters.bindings.find(item => item.id === id)!;
  for (const value of values) {
    if (!binding().axes[0].keys.includes(value)) snapshot = insertKeyform(snapshot, id, 0, value);
  }
  return { snapshot, binding: binding() };
}

export function prepareBlinkKeys(snapshot: StepSnapshot, id: BlinkBinding) {
  return fillOpeningKeys(snapshot, id, blinkKeys.slice(1, -1));
}

export function prepareMouthKeys(snapshot: StepSnapshot, lowerDetails: boolean) {
  const rest = facialMouthRest(snapshot);
  const restore = Math.min(0.14, rest);
  const values = lowerDetails && rest / 2 > restore ? [restore, rest / 2] : [restore];
  return fillOpeningKeys(snapshot, 'mouth-shape', values);
}
