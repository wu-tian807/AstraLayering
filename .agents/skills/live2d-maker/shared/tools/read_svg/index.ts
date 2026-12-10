import { readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { textResult, type FunctionTool } from '../../harness/function-tools.ts';
import { toolDefinition } from '../../harness/tool-config.ts';
import { fromTaskPath, taskRootOf, toAgentPath } from '../../task-paths.ts';

export function createReadSvgTool(directory: string): FunctionTool {
  return {
    ...toolDefinition('read_svg'),
    async execute(value, signal, context) {
      signal.throwIfAborted();
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['path', 'offset', 'limit'].includes(key)) ||
          typeof (value as { path?: unknown }).path !== 'string') throw new Error('提交 SVG 的 path、offset 和 limit');
      const args = value as { path: string; offset?: number; limit?: number };
      const offset = args.offset ?? 0, limit = args.limit ?? 16000;
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 65536) throw new Error('无效源码分页 offset 或 limit');
      const root = context?.root ?? taskRootOf(directory);
      const source = await realpath(fromTaskPath(root, args.path));
      const bytes = await readFile(source);
      const text = bytes.toString('utf8');
      if (offset > text.length) throw new Error('offset 超出 SVG 源码长度');
      const end = Math.min(offset + limit, text.length);
      signal.throwIfAborted();
      return textResult({ source: await toAgentPath(root, source), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
        offset, totalCharacters: text.length, nextOffset: end < text.length ? end : null,
        complete: offset === 0 && end === text.length, svg: text.slice(offset, end) });
    },
  };
}
