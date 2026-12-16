import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { FunctionTool } from '../harness/function-tools.ts';
import { writeAtomic } from '../write-atomic.ts';

const marker = /\[astra-images:([a-f0-9]{64})\]/;
const imageKey = (tool: string, data: string) => createHash('sha256').update(tool).update('\0').update(data).digest('hex');
const unzip = promisify(gunzip);

// agy offloads image blocks on the Chat Completions route. Retain only images
// produced by our MCP handlers. Never resolve file paths from conversation text.
export function agyChatImages(session: string) {
  const directory = join(session, 'tool-images');
  const wrap = (tool: FunctionTool): FunctionTool => ({
    ...tool,
    async execute(...args) {
      const result = await tool.execute(...args);
      const images = result.contentItems.flatMap(item => item.type === 'inputImage' ? [item.imageUrl] : []);
      if (!images.length) return result;
      if (!images.every(url => /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(url))) {
        throw new Error('工具图片必须是内联的图片数据。');
      }
      const data = JSON.stringify(images);
      const key = imageKey(tool.name, data);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeAtomic(join(directory, key), data, { createParent: false });
      return { ...result, contentItems: [
        { type: 'inputText', text: '[astra-images:' + key + ']' },
        ...result.contentItems.filter(item => item.type === 'inputText'),
      ] };
    },
  });

  async function prepareChat(raw: Buffer, headers: Record<string, string>) {
    const bytes = headers['content-encoding'] === 'gzip' ? await unzip(raw) : raw;
    if (!bytes.includes('[astra-images:')) return;
    const request = JSON.parse(bytes.toString());
    if (!Array.isArray(request.messages)) return;
    const calls = new Map<string, string>();
    const messages = [];
    let pending: string[] = [];
    for (const [index, message] of request.messages.entries()) {
      messages.push(message);
      if (message.role !== 'tool') calls.clear();
      if (message.role === 'assistant') {
        for (const call of message.tool_calls ?? []) {
          const name = call.function?.name;
          if (call.id && name?.startsWith('mcp_layering_')) calls.set(call.id, name.slice('mcp_layering_'.length));
        }
      }
      if (message.role !== 'tool') continue;
      const tool = calls.get(message.tool_call_id);
      calls.delete(message.tool_call_id);
      const match = tool && typeof message.content === 'string' && marker.exec(message.content);
      if (tool && match) {
        const key = match[1];
        const data = await readFile(join(directory, key), 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (data && imageKey(tool, data) === key) {
          pending.push(...JSON.parse(data));
          message.content = message.content.replace(match[0], '');
        }
      }
      // Tool replies must stay contiguous, including parallel calls. Only the
      // upstream request gets an image-only user message after the whole group.
      if (pending.length && request.messages[index + 1]?.role !== 'tool') {
        messages.push({ role: 'user', content: pending.map(url => ({ type: 'image_url', image_url: { url } })) });
        pending = [];
      }
    }
    if (messages.length === request.messages.length) return;
    delete headers['content-encoding'];
    return JSON.stringify({ ...request, messages });
  }
  return { wrap, prepareChat };
}
