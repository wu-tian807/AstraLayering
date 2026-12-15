import { readFile } from 'node:fs/promises';
import { assertRegularKraFile } from '../../kra-paths.ts';
import { parseKraCatalog, sha256 } from '../../deformer/materials.ts';
import { layerPaths, matchesPath, readRig, rigTool, type RigToolContext } from '../rig-context.ts';

type Args = { pathPrefix?: string; targetIds?: string[] };

// A saved document can be queried before a rig or a texture cache exists.
// In an editing session, retain the revision of the same locked artwork and model.
export function createInspectRigTool(context: RigToolContext | { document: string }) {
  return rigTool<Args>('inspect_rig', async ({ pathPrefix, targetIds }) => {
    const artwork = 'document' in context ? await readDocument(context.document) : await readRig(context);
    const { canvas, kraPath, revision, layers } = artwork;
    const paths = layerPaths(artwork);
    const wanted = new Set(targetIds);
    for (const id of wanted) if (!paths.has(id)) throw Error('Unknown KRA layer: ' + id);
    const masks = new Map<string, string[]>();
    for (const layer of layers) {
      if (layer.parentUuid && layer.nodeType.endsWith('mask')) {
        const list = masks.get(layer.parentUuid) ?? [];
        list.push(layer.uuid);
        masks.set(layer.parentUuid, list);
      }
    }
    return { revision, canvas, kraPath, layers: layers.flatMap(layer => {
      const path = paths.get(layer.uuid)!;
      if ((wanted.size && !wanted.has(layer.uuid)) || (pathPrefix && !matchesPath(path, pathPrefix))) return [];
      return [{ ...layer, path, masks: masks.get(layer.uuid) }];
    }) };
  });
}

async function readDocument(kraPath: string) {
  await assertRegularKraFile(kraPath);
  const bytes = await readFile(kraPath);
  return { ...parseKraCatalog(bytes), kraPath, revision: sha256(bytes) };
}
