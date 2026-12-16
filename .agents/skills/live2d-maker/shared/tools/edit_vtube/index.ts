import { physicsOutputIds } from '../../deformer/parameter-catalog.js';
import type { VTubeDocument, VTubeParameterSetting } from '../../deformer/types.js';
import { validateVTube } from '../../deformer/validate.js';
import { editRig, readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import type { FunctionTool } from '../../harness/function-tools.ts';

export type EditVTubeOptions = {
  /** Optional allowlist of OutputLive2D parameter IDs editable in this step. */
  allowedOutputs?: ReadonlySet<string>;
};

type Args =
  | { action: 'list_mappings' }
  | { action: 'set_mappings'; revision: string; mappings: VTubeParameterSetting[] }
  | { action: 'remove_mappings'; revision: string; targets: string[] };

function normalizeSetting(raw: VTubeParameterSetting): VTubeParameterSetting {
  return {
    ...(raw.Name !== undefined ? { Name: raw.Name } : {}),
    ...(raw.Folder !== undefined ? { Folder: raw.Folder } : {}),
    Input: raw.Input,
    OutputLive2D: raw.OutputLive2D,
    InputRangeLower: raw.InputRangeLower,
    InputRangeUpper: raw.InputRangeUpper,
    OutputRangeLower: raw.OutputRangeLower,
    OutputRangeUpper: raw.OutputRangeUpper,
    ClampInput: raw.ClampInput ?? false,
    ClampOutput: raw.ClampOutput ?? true,
    ...(raw.UseBlinking !== undefined ? { UseBlinking: raw.UseBlinking } : {}),
    ...(raw.UseBreathing !== undefined ? { UseBreathing: raw.UseBreathing } : {}),
    Smoothing: raw.Smoothing ?? 0,
    ...(raw.Minimized !== undefined ? { Minimized: raw.Minimized } : {}),
  };
}

export function createEditVTubeTool(context: RigToolContext, options: EditVTubeOptions = {}): FunctionTool {
  const allowed = options.allowedOutputs;
  const tool = rigTool<Args>('edit_vtube', async (args, signal) => {
    if (args.action === 'list_mappings') {
      const { revision, snapshot } = await readRig(context);
      const physOutputs = physicsOutputIds(snapshot.physics);
      const controllableInputs = snapshot.parameters.parameters
        .filter(spec => !physOutputs.has(spec.id))
        .map(spec => ({
          id: spec.id,
          name: spec.name,
          min: spec.min,
          default: spec.default,
          max: spec.max,
          writable: !allowed || allowed.has(spec.id),
        }));
      return {
        revision,
        mappings: snapshot.vtube?.ParameterSettings ?? [],
        controllableInputs,
      };
    }

    return editRig(context, args.revision, signal, ({ snapshot }) => {
      const paramIds = new Set(snapshot.parameters.parameters.map(spec => spec.id));
      const physOutputs = physicsOutputIds(snapshot.physics);
      const currentSettings = [...(snapshot.vtube?.ParameterSettings ?? [])];

      if (args.action === 'set_mappings') {
        if (!Array.isArray(args.mappings) || !args.mappings.length) {
          throw Error('请提供至少一条面捕映射配置 mappings');
        }
        const seenTargets = new Set<string>();
        for (const item of args.mappings) {
          const target = item?.OutputLive2D;
          if (typeof target !== 'string' || !target) throw Error('映射缺少有效的 OutputLive2D 目标参数');
          if (seenTargets.has(target)) throw Error(`同一批写入中包含重复的目标参数：${target}`);
          seenTargets.add(target);
          if (!paramIds.has(target)) throw Error(`目标参数 ${target} 不存在于当前模型中，请先核对参数列表`);
          if (physOutputs.has(target)) {
            throw Error(`目标参数 ${target} 是物理输出参数，由物理求解器驱动，不能直接绑定面捕输入`);
          }
          if (allowed && !allowed.has(target)) {
            throw Error(`目标参数 ${target} 不在本步骤允许编辑的面捕映射范围内`);
          }
          const normalized = normalizeSetting(item);
          const index = currentSettings.findIndex(existing => existing.OutputLive2D === target);
          if (index < 0) currentSettings.push(normalized);
          else currentSettings[index] = normalized;
        }
      } else if (args.action === 'remove_mappings') {
        if (!Array.isArray(args.targets) || !args.targets.length) {
          throw Error('请提供至少一个待移除的 OutputLive2D 目标参数 targets');
        }
        for (const target of args.targets) {
          if (allowed && !allowed.has(target)) {
            throw Error(`目标参数 ${target} 属于受保护的上游映射，本步骤不能移除`);
          }
          const index = currentSettings.findIndex(existing => existing.OutputLive2D === target);
          if (index < 0) throw Error(`当前 vtube.json 中没有目标参数 ${target} 的映射`);
          currentSettings.splice(index, 1);
        }
      } else {
        throw Error('未知的 edit_vtube action');
      }

      const nextDoc: VTubeDocument = validateVTube({
        ...(snapshot.vtube ?? {}),
        ParameterSettings: currentSettings,
      }, snapshot.parameters);

      return {
        snapshot: { ...snapshot, vtube: nextDoc },
        result: { mappings: nextDoc.ParameterSettings },
      };
    });
  });

  return {
    ...tool,
    async execute(value, signal) {
      try {
        return await tool.execute(value, signal);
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
