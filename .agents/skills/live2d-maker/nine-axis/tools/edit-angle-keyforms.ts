import { fileURLToPath } from 'node:url';
import * as mutate from '../../shared/deformer/mutate.js';
import { editRig, readRig, rigTool, type RigToolContext } from '../../shared/tools/rig-context.ts';
import { headBinding } from '../angles-step.ts';
import type { AxisRound } from '../angle-progress.ts';

const tools = fileURLToPath(new URL('./', import.meta.url));
type Args = { op: 'insert_keyform' | 'remove_keyform'; value: number; posePrefix?: string };

export function createEditAngleKeyformsTool(context: RigToolContext, { allowedAxis, direction }: {
  allowedAxis: 'x' | 'y'; direction?: AxisRound;
}) {
  const axisIndex = allowedAxis === 'x' ? 0 : 1;
  if (direction && (direction === 'left') !== (allowedAxis === 'x')) throw Error('Round and angle axis do not match');
  return rigTool<Args>('edit_angle_keyforms', async ({ op, value, posePrefix }, signal) => {
    if (!['insert_keyform', 'remove_keyform'].includes(op)) throw Error('Unknown keyform operation');
    if (posePrefix !== undefined && (op !== 'insert_keyform' || typeof posePrefix !== 'string' || !posePrefix.trim())) {
      throw Error('posePrefix is only accepted for insertion');
    }
    const { revision } = await readRig(context);
    return editRig(context, revision, signal, ({ snapshot }) => {
      const binding = headBinding(snapshot);
      const keys = binding.axes[axisIndex].keys;
      const min = direction === 'up' ? 0 : keys[0], max = direction === 'down' ? 0 : keys.at(-1)!;
      if (!Number.isFinite(value) || value === 0 || !(value > min && value < max)) {
        throw Error(`Key must be strictly inside the current round's range (${min}, ${max}) and cannot be 0`);
      }
      const index = keys.indexOf(value);
      if (op === 'remove_keyform' && index === -1) throw Error('No keyform at this value');
      if (op === 'insert_keyform' && index !== -1) throw Error('A keyform already exists at this value');
      let next = op === 'insert_keyform'
        ? mutate.insertKeyform(snapshot, binding.id, axisIndex, value, { posePrefix })
        : mutate.removeKeyform(snapshot, binding.id, axisIndex, index);
      const nextBinding = headBinding(next), group = mutate.resolveGroup(next.forms, binding.source);
      const existing = new Set(Object.values(binding.keyforms)), updated = new Set(Object.values(nextBinding.keyforms));
      const poses = [...updated].filter(name => !existing.has(name));
      const authored = Object.fromEntries(Object.entries(group.poses).filter(([name]) => updated.has(name)));
      if (op === 'insert_keyform') {
        // Keep the interpolated axis form; the agent authors the off-axis slots in the full-table round.
        const [x, y] = nextBinding.axes;
        for (const [slot, name] of Object.entries(nextBinding.keyforms)) {
          const [i, j] = slot.split(',').map(Number);
          if (x.keys[i] !== 0 && y.keys[j] !== 0 && !existing.has(name)) authored[name] = {};
        }
      }
      next = { ...next, forms: new Map(next.forms).set(binding.source, { ...group, poses: authored }) };
      return { snapshot: next, result: { parameters: next.parameters, poses } };
    });
  }, tools);
}
