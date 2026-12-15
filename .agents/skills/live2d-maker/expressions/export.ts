import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { StepSnapshot } from '../shared/deformer/types.js';
import {
  expressionDocument, validateExpressionCatalog,
  type ExpressionCatalog, type ExpressionDiagnostic,
} from '../shared/expressions.ts';
import { checkExpressionsUpstream } from './upstream.ts';

/** 运行包中表情差分的文件清单。 */
export type ExpressionsRuntime = {
  expressions: ExpressionCatalog;
  files: Record<string, unknown>;
  warnings: string[];
  /** 已合并既有映射的 VTube 参数设置。 */
  vtube?: Record<string, unknown>;
};

/** 判断文件是否存在且非空。 */
async function hasFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

/**
 * 读取已验收的表情差分目录，生成运行包文件。
 * 只依赖实际结构校验与上游链有效性；缺失验收、上游失效或目录内容不成立时返回诊断而不抛错。
 * @param taskRoot 任务根目录
 * @param snapshot 当前累计快照；用于范围与参数校验
 */
export async function readExpressionsRuntime(taskRoot: string, snapshot: StepSnapshot): Promise<{
  runtime?: ExpressionsRuntime; diagnostics: ExpressionDiagnostic[];
}> {
  const step = join(taskRoot, 'expressions/step04_verify');
  const [expressionsPath, validationPath] = ['expressions.json', 'validation.json']
    .map(name => join(step, name));
  const vtubePath = join(step, 'vtube.json');
  if (!await hasFile(expressionsPath) || !await hasFile(validationPath)) {
    return { diagnostics: [] };
  }
  const diagnostics: ExpressionDiagnostic[] = [];
  const upstream = await checkExpressionsUpstream(taskRoot, { through: 'step03_binding' });
  if (!upstream.ok) {
    diagnostics.push({ severity: 'error', code: 'EXPRESSIONS_UPSTREAM_STALE',
      message: '表情差分上游已失效：' + upstream.error });
    return { diagnostics };
  }
  let expressions: ExpressionCatalog,
    validation: { stage?: string; diagnostics?: { severity?: string; message?: string }[] };
  try {
    [expressions, validation] = await Promise.all([
      readFile(expressionsPath, 'utf8').then(JSON.parse),
      readFile(validationPath, 'utf8').then(JSON.parse),
    ]);
  } catch (error) {
    diagnostics.push({ severity: 'error', code: 'EXPRESSIONS_RUNTIME_INVALID',
      message: '表情差分目录无法读取：' + (error as Error).message });
    return { diagnostics };
  }
  if (expressions?.version !== 1 || expressions?.kind !== 'expressions') {
    diagnostics.push({ severity: 'error', code: 'EXPRESSIONS_RUNTIME_INVALID', message: '表情差分目录格式无效' });
    return { diagnostics };
  }
  if (validation?.stage !== 'all') {
    diagnostics.push({ severity: 'error', code: 'EXPRESSIONS_RUNTIME_INVALID', message: '表情差分验收记录无效，请重跑 step04_verify' });
    return { diagnostics };
  }
  if (Array.isArray(validation.diagnostics) && validation.diagnostics.some(item => item.severity === 'error')) {
    diagnostics.push({ severity: 'error', code: 'EXPRESSIONS_RUNTIME_STALE', message: '表情差分验收包含错误，请重跑 step04_verify' });
    return { diagnostics };
  }
  diagnostics.push(...validateExpressionCatalog(snapshot, expressions));
  if (diagnostics.some(item => item.severity === 'error')) return { diagnostics };
  if (expressions.groups.length) {
    diagnostics.push({ severity: 'info', code: 'EXPRESSIONS_GROUP_MANUAL',
      message: '表情、替换眼的互斥与释放行为需在目标播放器复验；工作台自定义的组内淡出无法完整写入 moc3' });
  }
  const files: Record<string, unknown> = {};
  const warnings: string[] = [];
  for (const item of expressions.presets) {
    if (!item.available) { warnings.push(`未导出表情 ${item.id}：${(item.missing ?? []).join('、')}`); continue; }
    files[`expressions/${item.id}.exp3.json`] = expressionDocument(item);
  }
  const vtube = await hasFile(vtubePath) ? await readFile(vtubePath, 'utf8').then(JSON.parse).catch(() => undefined) : undefined;
  return { runtime: { expressions, files, warnings, ...(vtube ? { vtube } : {}) }, diagnostics };
}

/**
 * 把表情差分注册进 Cubism model3.json。
 * @param metadata 运行时 model3 元数据
 * @param runtime 已验收的运行包
 */
export function registerRuntime(metadata: Record<string, unknown>, runtime: ExpressionsRuntime) {
  const references = (metadata.FileReferences ??= {}) as Record<string, unknown>;
  const expressionFiles = runtime.expressions.presets.filter(item => item.available)
    .map(item => ({ Name: item.label, File: `expressions/${item.id}.exp3.json` }));
  if (expressionFiles.length) references.Expressions = expressionFiles;
  const availableExpressions = new Set(runtime.expressions.presets.filter(item => item.available).map(item => item.id));
  metadata.ExpressionsRuntime = {
    Version: 1,
    Expressions: runtime.expressions.presets.filter(item => item.available).map(item => ({
      Id: item.id, Label: item.label, Hotkey: item.hotkey ?? null,
    })),
    Groups: [
      ...runtime.expressions.groups.map(group => ({ ...group, members: group.members.filter(id => availableExpressions.has(id)) })),
    ].filter(group => group.members.length),
  };
  return metadata;
}
