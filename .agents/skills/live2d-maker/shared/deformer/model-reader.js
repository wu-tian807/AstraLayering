import * as current from './object-model.js';
import * as v1 from './legacy-v1.js';
import { fail } from './model-schema.js';

// Select by the parameter file itself, including when reading a historical
// workbench snapshot. No global version or fallback based on field names.
export function parameterReader(doc) {
  if (doc?.version === 2) return current;
  if (doc?.version === 1) return v1;
  fail('VERSION', '$.version', 'unsupported parameters.json version');
}

export function requireAuthoringParameters(doc) {
  if (parameterReader(doc) !== current) {
    throw Error('parameters.json 制作只支持 v2。v1 模型仅支持加载、工作台展示和导出。');
  }
  return doc;
}
