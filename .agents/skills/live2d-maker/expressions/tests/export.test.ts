import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExpressionCatalog, seedExpressions,
} from '../../shared/expressions.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { registerRuntime } from '../export.ts';
import { mergeVTubeParameters } from '../verify.ts';
import { strToU8, zipSync } from 'fflate';

/** 生成带表情参数的最小快照。 */
function seeded() {
  const entries = ['eye', 'hand-right', 'hand-left', 'cheek']
    .map(id => `<layer uuid="{${id}}" name="${id}" nodetype="paintlayer"/>`);
  const kra = zipSync({ 'maindoc.xml': strToU8(`<DOC><IMAGE width="32" height="32"><layers>${entries.join('')}</layers></IMAGE></DOC>`) });
  const { canvas, layers } = parseKraCatalog(kra);
  return seedExpressions(initialAngleSnapshot(canvas, layers));
}

test('运行包注册表情与热键扩展', () => {
  const snapshot = seeded();
  const expressions = buildExpressionCatalog(snapshot);
  // 只导出可用项；测试直接构造一个可用表情以验证注册结构。
  const available = expressions.presets.find(item => item.id === 'blush')!;
  available.available = true;
  const runtime = {
    expressions: { ...expressions, presets: [available] },
    files: {}, warnings: [],
  };
  const metadata: Record<string, unknown> = { FileReferences: {} };
  registerRuntime(metadata, runtime);
  const references = metadata.FileReferences as Record<string, unknown>;
  assert.deepEqual(references.Expressions, [{ Name: '脸红', File: 'expressions/blush.exp3.json' }]);
  assert.equal(references.Motions, undefined);
  const extension = metadata.ExpressionsRuntime as { Expressions: { Hotkey: string }[] };
  assert.equal(extension.Expressions[0].Hotkey, 'Shift+Digit5');
});

test('VTube 映射保留已有输入并只补缺失参数', () => {
  const existing = {
    Version: '1.0',
    ParameterSettings: [
      { Input: 'CustomCheek', OutputLive2D: 'ParamCheek', Name: '自定义脸红' },
      { Input: 'MouthOpen', OutputLive2D: 'ParamMouthOpenY' },
    ],
  };
  const { document, conflicts } = mergeVTubeParameters(existing, ['ParamCheek', 'ParamStar']);
  const settings = document.ParameterSettings as Record<string, unknown>[];
  assert.equal(settings.find(item => item.OutputLive2D === 'ParamCheek')?.Input, 'CustomCheek');
  assert.ok(settings.some(item => item.OutputLive2D === 'ParamStar'));
  assert.equal(settings.find(item => item.OutputLive2D === 'ParamMouthOpenY')?.Input, 'MouthOpen');
  assert.deepEqual(conflicts, ['ParamCheek 已映射到输入 CustomCheek，保留原映射']);
});
