import { physicsOutputIds } from '../../deformer/parameter-catalog.js';
import type { VTubeDocument, VTubeParameterSetting } from '../../deformer/types.js';
import { validateVTube } from '../../deformer/validate.js';
import { editRig, readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import type { FunctionTool } from '../../harness/function-tools.ts';

interface ModelPositionMovement {
  Use: boolean;
  X: number;
  Y: number;
  Z: number;
  SmoothingX: number;
  SmoothingY: number;
  SmoothingZ: number;
}

const DEFAULT_POSITION_MOVEMENT: ModelPositionMovement = {
  Use: false, X: 0, Y: 0, Z: 0, SmoothingX: 0, SmoothingY: 0, SmoothingZ: 0,
};

type Args =
  | { action: 'list_mappings' }
  | { action: 'set_mappings'; revision: string; mappings: VTubeParameterSetting[] }
  | { action: 'remove_mappings'; revision: string; targets: string[] }
  | { action: 'set_position_movement'; revision: string; modelPositionMovement: Partial<ModelPositionMovement> };

function readPositionMovement(doc: VTubeDocument | undefined): ModelPositionMovement {
  const raw = doc?.ModelPositionMovement;
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_POSITION_MOVEMENT };
  const record = raw as Partial<ModelPositionMovement>;
  return {
    Use: typeof record.Use === 'boolean' ? record.Use : DEFAULT_POSITION_MOVEMENT.Use,
    X: typeof record.X === 'number' && Number.isFinite(record.X) ? record.X : DEFAULT_POSITION_MOVEMENT.X,
    Y: typeof record.Y === 'number' && Number.isFinite(record.Y) ? record.Y : DEFAULT_POSITION_MOVEMENT.Y,
    Z: typeof record.Z === 'number' && Number.isFinite(record.Z) ? record.Z : DEFAULT_POSITION_MOVEMENT.Z,
    SmoothingX: typeof record.SmoothingX === 'number' && Number.isFinite(record.SmoothingX) ? record.SmoothingX : DEFAULT_POSITION_MOVEMENT.SmoothingX,
    SmoothingY: typeof record.SmoothingY === 'number' && Number.isFinite(record.SmoothingY) ? record.SmoothingY : DEFAULT_POSITION_MOVEMENT.SmoothingY,
    SmoothingZ: typeof record.SmoothingZ === 'number' && Number.isFinite(record.SmoothingZ) ? record.SmoothingZ : DEFAULT_POSITION_MOVEMENT.SmoothingZ,
  };
}

function mergePositionMovement(base: ModelPositionMovement, patch: Partial<ModelPositionMovement>): ModelPositionMovement {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Error('请提供有效的宿主位置移动配置 modelPositionMovement');
  }
  const next: ModelPositionMovement = { ...base };
  if (patch.Use !== undefined) {
    if (typeof patch.Use !== 'boolean') throw Error('modelPositionMovement.Use 须为布尔值');
    next.Use = patch.Use;
  }
  for (const key of ['X', 'Y', 'Z'] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw Error(`modelPositionMovement.${key} 须为有限数值`);
    next[key] = value;
  }
  for (const key of ['SmoothingX', 'SmoothingY', 'SmoothingZ'] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw Error(`modelPositionMovement.${key} 须为非负有限数值`);
    }
    next[key] = value;
  }
  return next;
}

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

export function createEditVTubeTool(context: RigToolContext): FunctionTool {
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
        }));
      return {
        revision,
        mappings: snapshot.vtube?.ParameterSettings ?? [],
        modelPositionMovement: readPositionMovement(snapshot.vtube),
        controllableInputs,
      };
    }

    return editRig(context, args.revision, signal, ({ snapshot }) => {
      const paramIds = new Set(snapshot.parameters.parameters.map(spec => spec.id));
      const physOutputs = physicsOutputIds(snapshot.physics);
      const currentSettings = [...(snapshot.vtube?.ParameterSettings ?? [])];
      let nextPositionMovement = readPositionMovement(snapshot.vtube);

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
          const index = currentSettings.findIndex(existing => existing.OutputLive2D === target);
          if (index < 0) throw Error(`当前 vtube.json 中没有目标参数 ${target} 的映射`);
          currentSettings.splice(index, 1);
        }
      } else if (args.action === 'set_position_movement') {
        nextPositionMovement = mergePositionMovement(nextPositionMovement, args.modelPositionMovement);
      } else {
        throw Error('未知的 edit_vtube action');
      }

      const nextDoc: VTubeDocument = validateVTube({
        ...(snapshot.vtube ?? {}),
        ModelPositionMovement: nextPositionMovement,
        ParameterSettings: currentSettings,
      }, snapshot.parameters);

      return {
        snapshot: { ...snapshot, vtube: nextDoc },
        result: {
          mappings: nextDoc.ParameterSettings,
          modelPositionMovement: nextPositionMovement,
        },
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
