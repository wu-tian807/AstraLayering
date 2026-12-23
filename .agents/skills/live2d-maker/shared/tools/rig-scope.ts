/** 归一化本地关键形名，使 "head-physics" 与 "forms/head-physics.json" 等价匹配；跨步骤路径保持原样。 */
export function normalizeFormKey(source: string): string {
  const normalized = source.replace(/\\/g, '/');
  return normalized.startsWith('forms/') && normalized.endsWith('.json') && normalized.indexOf('/', 6) === -1
    ? normalized.slice(6, -5)
    : normalized;
}
