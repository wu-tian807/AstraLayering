import type { Expression3Document, Motion3Document, MotionRef } from '../shared/deformer/types.js';
import type { Parameter } from './physics-bake.ts';
import type { Diagnostic } from './sources.ts';

type Spec = Pick<Parameter, 'minimum' | 'maximum' | 'default_value'>;
const clamp = (v: number, p: Spec) => Math.max(p.minimum, Math.min(p.maximum, v));

// Only the VTube Studio runtime package uses these wire values. Cubism SDK
// expressions and the author's editable clips use absolute Overwrite targets.
export function vtsExpression(doc: Expression3Document, params: ReadonlyMap<string, Spec>,
  name: string, warnings: Diagnostic[]) {
  const Parameters = doc.Parameters.map(entry => {
    const { Id, Value, Blend = 'Add' } = entry;
    const spec = params.get(Id);
    if (!spec) throw Error(`表情 ${name} 引用了未导出的参数 ${Id}`);
    const warn = (detail: string) => warnings.push({ severity: 'warning', code: 'VTS_EXPRESSION_RANGE',
      objectId: name, message: `表情 ${name} 的 ${Id} ${detail}` });
    if (Blend === 'Multiply') {
      if (Math.abs(Value) > 100) warn('倍率超出 VTube Studio 的 ±100 范围。');
      return { ...entry, Value: Math.max(-100, Math.min(100, Value)) };
    }
    if (Blend === 'Overwrite') {
      const target = clamp(Value, spec);
      if (target !== Value) warn(`目标值 ${Value} 超出参数范围，使用 ${target}。`);
      return { ...entry, Value: target - spec.default_value };
    }
    // VTS interprets plain Add as a fixed target relative to the default.
    // VTS_Add is the live, post-tracking offset, with a per-parameter limit.
    if (Math.abs(Value) <= Math.max(Math.abs(spec.minimum), Math.abs(spec.maximum))) {
      return { ...entry, Blend: 'VTS_Add' };
    }
    const target = clamp(spec.default_value + Value, spec);
    const constant = clamp(spec.minimum + Value, spec) === clamp(spec.maximum + Value, spec);
    warn(`增量 ${Value} 超出 VTS_Add 范围，${constant ? '单独启用时始终到达边界' : '无法随输入精确变化'}，使用固定目标 ${target}。请复核叠加效果。`);
    return { ...entry, Blend: 'Overwrite', Value: target - spec.default_value };
  });
  return { ...doc, Parameters };
}

// VTS 1.35.10 Live2DPhysicsFPSOption. An explicit host setting takes precedence.
export function vtsPhysicsFPS(fps?: number) {
  return fps === 30 ? 0 : fps === 60 ? 1 : fps === 120 ? 2 : 3;
}

export function triggerFade(ref: MotionRef, doc: Motion3Document) {
  const seconds = [ref.fadeIn, doc.Meta.FadeInTime].find(v => v !== undefined && v >= 0);
  return seconds ?? 1;
}
