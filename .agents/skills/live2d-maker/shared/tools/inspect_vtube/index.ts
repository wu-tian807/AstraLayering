import { buildParameterCatalog } from '../../deformer/parameter-catalog.js';
import { readRig, rigTool, type RigToolContext } from '../rig-context.ts';

export type VTubeInspectArgs = {
  signals?: string[];
  targets?: string[];
};

export function createInspectVTubeTool(context: RigToolContext, lockedIds: readonly string[] = []) {
  return rigTool<VTubeInspectArgs>('inspect_vtube', async (args = {}) => {
    const { snapshot, revision } = await readRig(context);
    const { signals, inactive, positionMovement } = buildParameterCatalog(snapshot, lockedIds);
    const signalFilter = args.signals ? new Set(args.signals) : undefined;
    const targetFilter = args.targets ? new Set(args.targets) : undefined;

    const routes: Record<string, {
      target: string;
      input: [number, number];
      output: [number, number];
      clampInput: boolean;
      clampOutput: boolean;
      smoothing: number;
    }[]> = {};

    for (const [input, settings] of signals) {
      if (signalFilter && !signalFilter.has(input)) continue;
      const matched = targetFilter
        ? settings.filter(m => targetFilter.has(m.OutputLive2D))
        : settings;
      if (!matched.length && (targetFilter || !positionMovement.Use)) continue;
      routes[input] = matched.map(m => ({
        target: m.OutputLive2D,
        input: [m.InputRangeLower, m.InputRangeUpper],
        output: [m.OutputRangeLower, m.OutputRangeUpper],
        clampInput: Boolean(m.ClampInput),
        clampOutput: m.ClampOutput !== false,
        smoothing: m.Smoothing ?? 0,
      }));
    }

    const filteredInactive = inactive.filter(entry =>
      (!signalFilter || signalFilter.has(entry.input))
      && (!targetFilter || targetFilter.has(entry.target)),
    );

    const result: Record<string, unknown> = {
      revision,
      present: Boolean(snapshot.vtube),
      signals: routes,
      positionMovement,
    };
    if (filteredInactive.length) result.inactive = filteredInactive;
    return result;
  });
}
