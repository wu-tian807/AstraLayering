import type { Motion3Document, Motion3Curve, MotionRef } from '../../deformer/types.js';
import { validateMotion3Document } from '../../deformer/validate.js';
import { stepAnimationSource } from '../../deformer/snapshot.js';
import { editRig, readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import type { FunctionTool } from '../../harness/function-tools.ts';

type KeyTrack = { parameterId: string; keys: [number, number][] };
type SetMotion = {
  action: 'set_motion'; revision: string; ref: Omit<MotionRef, 'source'> & { source?: string };
  doc?: Motion3Document; keyframes?: KeyTrack[]; fps?: number;
};
type Args = SetMotion | { action: 'remove_motion'; revision: string; id: string } | { action: 'list_motions' };

function fromKeys(args: SetMotion): Motion3Document {
  if (!Array.isArray(args.keyframes) || !args.keyframes.length) throw Error('Expected keyframes');
  let Duration = 0;
  const Curves = args.keyframes.map(({ parameterId, keys }): Motion3Curve => {
    if (!Array.isArray(keys) || !keys.length) throw Error('Expected [time, value] keys');
    const Segments = keys.flatMap((key, i) => {
      if (!Array.isArray(key) || key.length !== 2 || key[0] < 0) throw Error('Invalid time/value key');
      Duration = Math.max(Duration, key[0]);
      return i ? [0, ...key] : key;
    });
    return { Target: 'Parameter', Id: parameterId, Segments };
  });
  return { Version: 3, Meta: { Duration, Fps: args.fps ?? 60, Loop: args.ref.loop ?? args.ref.role === 'idle',
    AreBeziersRestricted: true }, Curves };
}

export function createEditMotionTool(context: RigToolContext): FunctionTool {
  const tool = rigTool<Args>('edit_motion', async (args, signal) => {
    if (args.action === 'list_motions') {
      const { revision, snapshot } = await readRig(context);
      return { revision, motions: snapshot.motions!.motions };
    }
    return editRig(context, args.revision, signal, ({ snapshot }) => {
      const motions = [...snapshot.motions!.motions], animations = new Map(snapshot.animations);
      const id = args.action === 'set_motion' ? args.ref.id : args.id;
      const index = motions.findIndex(ref => ref.id === id);
      const requireWritable = (source: string) => {
        if (context.writableAnimations && !context.writableAnimations.some(entry =>
          stepAnimationSource('.', entry) === stepAnimationSource('.', source))) throw Error('Read-only motion: ' + id);
      };
      if (index >= 0) requireWritable(motions[index].source);
      if (args.action === 'remove_motion') {
        if (index < 0) throw Error('Unknown motion: ' + id);
        motions.splice(index, 1);
      } else if (args.action === 'set_motion') {
        if ((args.doc !== undefined) === (args.keyframes !== undefined)) throw Error('Provide either doc or keyframes');
        const source = args.ref.source ?? id;
        const file = stepAnimationSource('.', source);
        if (!file.startsWith('animations/')) throw Error('Expected a local animation source');
        requireWritable(source);
        if (motions.some(ref => ref.id !== id && stepAnimationSource('.', ref.source) === file)) {
          throw Error('Animation file already used: ' + file);
        }
        const ref = { ...args.ref, source };
        if (index < 0) motions.push(ref);
        else motions[index] = ref;
        animations.set(source, validateMotion3Document(args.doc ?? fromKeys(args), snapshot.parameters));
      } else throw Error('Unknown edit_motion action');
      return { snapshot: { ...snapshot, motions: { version: 1, kind: 'motions', motions }, animations }, result: { motions } };
    });
  });
  return {
    ...tool,
    async execute(value, signal) {
      try { return await tool.execute(value, signal); }
      catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        return { success: false, contentItems: [{ type: 'inputText', text: JSON.stringify({ success: false, error: message }) }] };
      }
    },
  };
}
