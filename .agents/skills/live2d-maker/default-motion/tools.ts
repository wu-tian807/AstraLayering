import { fileURLToPath } from 'node:url';
import { validateDefaultMotionPlan, type DefaultMotionPlan } from '../shared/default-motion.ts';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

export const defaultMotionToolOverrides = fileURLToPath(new URL('./tools/', import.meta.url));

export function createSubmitDefaultMotionPlanTool(
  planPath: string,
  onSubmitted?: (plan: DefaultMotionPlan) => void,
): FunctionTool {
  const def = toolDefinition('submit_default_motion_plan', defaultMotionToolOverrides);
  return {
    ...def,
    async execute(value, signal) {
      try {
        signal.throwIfAborted();
        const plan = validateDefaultMotionPlan(value);
        await writeAtomic(planPath, JSON.stringify(plan, null, 2) + '\n');
        onSubmitted?.(plan);
        return textResult({
          saved: true,
          activeParts: plan.activeParts.map(item => ({ id: item.id, name: item.name })),
          motionClips: plan.motionClips.map(item => ({ id: item.id, name: item.name })),
          skippedCount: plan.skippedParts.length,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        return {
          success: false,
          contentItems: [{ type: 'inputText', text: JSON.stringify({ success: false, error: message }) }],
        };
      }
    },
  };
}
