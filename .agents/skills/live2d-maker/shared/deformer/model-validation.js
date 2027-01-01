import { validateMotionGeometry } from './motion-geometry.js';
import { findFormGroup, physicsOutputIds, requireAuthoringParameters, STANDARD_PARAM_IDS } from './parameter-catalog.js';
import { gridJacobianMinimum } from './uv-grid.js';
import { checkTargetFields, fail, layerCatalog } from './model-schema.js';
import { DeformerValidationError, validateSnapshot } from './validate.js';

function keyLocation(snapshot, id, group, pose) {
  const grid = snapshot.parameters.objects[id]?.grid;
  if (grid && findFormGroup(snapshot.forms, grid.source) === group) {
    const slot = Object.keys(grid.keyforms).find(key => grid.keyforms[key] === pose);
    if (slot) {
      const indices = slot.split(',').map(Number);
      const values = grid.axes.map((axis, i) => axis.parameterId + '=' + axis.keys[indices[i]]);
      return id + '[' + slot + '] ' + values.join(', ');
    }
  }
  return id + ' at ' + group.id + '/' + pose;
}

// Inspect the complete model, including drafts and BlendShape keys. The
// orientation test only needs the sign of each cell's Jacobian.
function validateForms(snapshot) {
  const nodes = new Map(snapshot.deformers.deformers.map(node => [node.id, node]));
  const paint = layerCatalog(snapshot.layers, true);
  const glues = new Set(snapshot.deformers.glues?.map(g => g.id));
  const folds = [];
  for (const group of new Set(snapshot.forms.values())) {
    for (const [pose, entries] of Object.entries(group.poses)) {
      for (const [id, form] of Object.entries(entries)) {
        const node = nodes.get(id);
        const kind = node?.kind ?? (glues.has(id) ? 'glue' : paint.has(id) ? 'mesh' : undefined);
        if (!kind) fail('REFERENCE', id, 'unknown or non-drawable form target');
        checkTargetFields(kind, form, id, id);
        const { points } = form;
        if (!points) continue;
        const [cols, rows] = node?.divisions ?? [form.cols, form.rows];
        const { value, row, col } = gridJacobianMinimum(null, points, cols, rows, node?.quad ?? true);
        if (!(value > 0) || !Number.isFinite(value)) {
          folds.push(keyLocation(snapshot, id, group, pose) + ' — Inverted, folded or degenerate lattice for ' +
            id + ' (row ' + row + ', col ' + col + ')');
        }
      }
    }
  }
  if (folds.length) throw new DeformerValidationError('LATTICE', 'forms', folds.join('\n'));
}

function validateDrivers(snapshot) {
  const outputs = physicsOutputIds(snapshot.physics);
  for (const id of outputs) {
    if (STANDARD_PARAM_IDS.has(id)) throw Error(`内置标准参数 ${id} 不能作为物理输出，请新建自定义物理参数`);
  }
  for (const { OutputLive2D: id } of snapshot.vtube?.ParameterSettings ?? []) {
    if (outputs.has(id)) throw Error(`目标参数 ${id} 是物理输出参数，由物理求解器驱动，不能直接绑定面捕输入`);
  }
  for (const doc of snapshot.expressionDocs?.values() ?? []) {
    for (const { Id: id } of doc.Parameters) {
      if (outputs.has(id)) throw Error(`参数 ${id} 是物理输出参数，由物理求解器驱动，不能写入表情预设`);
    }
  }
}

// Export can check a parsed snapshot before it starts Krita. Motion needs
// the actual paint bounds supplied by the material export.
export function validateModelData(snapshot) {
  validateForms(snapshot);
  validateDrivers(snapshot);
}

export { validateMotionGeometry };

export function validateModel(model) {
  requireAuthoringParameters(model.parameters);
  const snapshot = validateSnapshot(model);
  validateModelData(snapshot);
  validateMotionGeometry(snapshot);
  return snapshot;
}
