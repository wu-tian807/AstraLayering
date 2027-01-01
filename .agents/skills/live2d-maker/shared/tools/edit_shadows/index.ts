import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reserveOutputs } from '../../../workflow/executions.ts';
import { atomicJson } from '../../atomic-json.ts';
import { parseKraCatalog, readShadowBindings } from '../../deformer/materials.ts';
import { shadowUuid, type ShadowLink } from '../../deformer/shadow-visibility.js';
import { validateProjectionLayers } from '../../projection-validation.ts';
import { shadowArtifacts } from '../../shadow.ts';
import { rigTool, withRigLock } from '../rig-context.ts';

type Operation = {
  op: 'create_shadow' | 'set_shadow' | 'remove_shadow';
  shadow: string;
  casters?: string[];
  receivers?: string[];
};

export function createEditShadowsTool(taskRoot: string) {
  return rigTool<{ operations: Operation[] }>('edit_shadows', ({ operations }, signal) =>
    withRigLock({ taskRoot, stepDir: taskRoot }, async () => {
      const { layers, raw } = parseKraCatalog(await readFile(join(taskRoot, shadowArtifacts.maskDocument)));
      const byName = Map.groupBy(layers, layer => layer.name);
      const ids = new Set(layers.map(layer => layer.uuid));
      function resolve(ref: string) {
        const uuid = shadowUuid(ref);
        if (ids.has(uuid)) return uuid;
        const matches = byName.get(ref);
        if (!matches?.length) throw Error('画稿中没有图层：' + ref);
        if (matches.length > 1) throw Error('图层重名，请使用 UUID：' + ref);
        return matches[0].uuid;
      }

      const source = await readShadowBindings(taskRoot) as { shadows: ShadowLink[] } | undefined;
      const rows = new Map<string, ShadowLink>();
      // Older tables also copied visual attributes and part names from the artwork.
      for (const row of source ? source.shadows : []) {
        const shadowLayerUuid = shadowUuid(row.shadowLayerUuid);
        rows.set(shadowLayerUuid, { shadowLayerUuid, casterLayerUuids: row.casterLayerUuids.map(shadowUuid),
          receiverLayerUuids: row.receiverLayerUuids.map(shadowUuid) });
      }
      for (const { op, shadow, casters, receivers } of operations) {
        // A removed paint layer can still be unlinked by its original UUID.
        const key = rows.has(shadowUuid(shadow)) ? shadowUuid(shadow) : resolve(shadow);
        const previous = rows.get(key);
        if (op === 'create_shadow' && previous) throw Error('影层已有投影关系：' + shadow);
        if (op !== 'create_shadow' && !previous) throw Error('影层尚无投影关系：' + shadow);
        if (op === 'remove_shadow') {
          rows.delete(key);
          continue;
        }
        if (op !== 'create_shadow' && op !== 'set_shadow') throw Error('未知投影操作：' + op);
        const casterLayerUuids = casters?.map(resolve) ?? previous?.casterLayerUuids;
        const receiverLayerUuids = receivers?.map(resolve) ?? previous?.receiverLayerUuids;
        if (!casterLayerUuids?.length || !receiverLayerUuids?.length) throw Error('请指定投射层和受影层：' + shadow);
        rows.set(key, { shadowLayerUuid: key, casterLayerUuids, receiverLayerUuids });
      }
      const candidate = { version: 3, shadows: [...rows.values()] };
      validateProjectionLayers(raw, candidate);
      signal.throwIfAborted();
      await reserveOutputs([shadowArtifacts.bindings]);
      await atomicJson(join(taskRoot, shadowArtifacts.bindings), candidate);
      return { file: shadowArtifacts.bindings, count: rows.size };
    }));
}
