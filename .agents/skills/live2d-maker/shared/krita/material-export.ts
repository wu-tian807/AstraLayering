import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SectionKrita } from './section-krita.ts';
import { submitReadOnlyJob, type ReadOnlyJobServices } from './prepare-bridge.ts';

export type MaterialRow = { id: string; uuid: string; texture: string; raw?: boolean; groupMask?: boolean };
type Exported = MaterialRow & { bounds: [number, number, number, number] };

// Read the saved KRA for preview and delivery. Bounds are Krita's x, y, width, height.
// A group mask covers the canvas. A mask on a paint layer is part of its projection.
export function nativeMaterialExport(
  krita: () => Promise<SectionKrita>,
  options: ReadOnlyJobServices & { dedicated?: boolean } = {},
) {
  return async (document: string, directory: string, rows: MaterialRow[], signal?: AbortSignal) => {
    const instance = await krita();
    const script = join(directory, 'export.py');
    await writeFile(script, `from krita import Krita
from PyQt5.QtGui import QImage
import json, os
config = json.loads(${JSON.stringify(JSON.stringify({ document, directory, rows }))})
doc = Krita.instance().openDocument(config['document'])
if doc is None:
    raise RuntimeError('Cannot open KRA: ' + config['document'])
try:
    doc.setBatchmode(True)
    doc.waitForDone()
    if doc.colorModel() != 'RGBA' or doc.colorDepth() != 'U8':
        raise RuntimeError('KRA must be RGBA/U8')
    nodes = {}
    def collect(parent):
        for node in parent.childNodes():
            key = node.uniqueId().toString().strip('{}').lower()
            nodes[key] = node
            collect(node)
    collect(doc.rootNode())
    exported = []
    for row in config['rows']:
        node = nodes.get(row['uuid'])
        if node is None:
            raise RuntimeError('Missing KRA layer: ' + row['id'])
        if row.get('groupMask'):
            bounds = [0, 0, doc.width(), doc.height()]
        else:
            b = node.bounds()
            bounds = [b.x(), b.y(), b.width(), b.height()]
        x, y, w, h = bounds
        if w <= 0 or h <= 0:
            continue
        if row.get('groupMask'):
            alpha = bytes(node.pixelData(*bounds))
            if len(alpha) != w * h:
                raise RuntimeError('Invalid transparency mask: ' + row['id'])
            data = bytearray(w * h * 4)
            data[3::4] = alpha
            raw = bytes(data)
        else:
            use_raw = row.get('raw')
            if use_raw is None:
                use_raw = node.type() == 'paintlayer' and not any(
                    c.type().endswith('mask') and c.type() != 'selectionmask' and c.visible()
                    for c in node.childNodes())
            if not use_raw and not node.visible():
                node.setVisible(True)
                doc.refreshProjection()
                doc.waitForDone()
            raw = node.pixelData(*bounds) if use_raw else node.projectionPixelData(*bounds)
        if len(raw) != w * h * 4:
            raise RuntimeError('Invalid pixels: ' + row['id'])
        image = QImage(raw, w, h, QImage.Format_ARGB32).copy()
        if not image.save(os.path.join(config['directory'], row['texture']), 'PNG'):
            raise RuntimeError('Export failed: ' + row['id'])
        exported.append(dict(row, bounds=bounds))
finally:
    # Visibility changes belong only to this derived read. Discard them before
    # closing so Krita never asks to save the source document.
    doc.setModified(False)
    doc.close()
result = exported
`);
    try {
      const reply = await submitReadOnlyJob(instance, script, signal, { dedicated: true, ...options });
      if (!reply.ok || !Array.isArray(reply.result)) throw Error('KRA 图层导出失败：' + (reply.error || reply.stderr || JSON.stringify(reply.hints)));
      return reply.result as Exported[];
    } finally { await rm(script, { force: true }); }
  };
}
