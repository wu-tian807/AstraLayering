import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { basename, relative, sep } from 'node:path';
import { safeTaskPath } from './task-paths.ts';
import type { Execution } from '../workflow/executions.ts';

export type Binding = { token: string; value: string; taskPath?: string; inputRevision?: string; access?: 'read' | 'edit' | 'write' };
type Fragment = { source: string; digest: string; bindings: Binding[] };
const trace = new AsyncLocalStorage<{ execution: Execution; fragments: Map<string, Fragment> }>();

export function traceStep<T>(execution: Execution, work: () => T) {
  return trace.run({ execution, fragments: new Map() }, work);
}

// The knowledge layer still returns strings. Keep provenance only for this
// execution and match complete rendered fragments to the final transport text.
export function recordTemplate(directory: string, path: string | undefined, template: string, rendered: string, bindings: Binding[]) {
  const scope = trace.getStore();
  if (!scope || !path || !rendered.trim() || !bindings.length) return;
  const digest = createHash('sha256').update(template).digest('hex');
  const source = relative(directory, path).split(sep).join('/');
  scope.fragments.set(rendered.trim(), { source, digest, bindings });
}

export async function promptMetadata(root: string, directory: string, prompt: string) {
  const scope = trace.getStore();
  if (!scope) return {};
  const { execution, fragments } = scope;
  const promptBindings = [];
  for (const [body, fragment] of fragments) {
    if (!prompt.includes(body)) continue;
    for (const binding of fragment.bindings) {
      const entry = { source: fragment.source, digest: fragment.digest, ...binding };
      if (entry.taskPath) {
        const path = relative(root, entry.value).split(sep).join('/');
        await safeTaskPath(root, path, { allowMissing: true });
        const output = execution.outputs?.includes(entry.taskPath);
        const input = execution.inputs?.includes(entry.taskPath);
        entry.access = entry.inputRevision || !output ? 'read' : input ? 'edit' : 'write';
        if (input) entry.inputRevision ??= execution.baseCommit;
      }
      promptBindings.push(entry);
    }
  }
  return { requestId: basename(directory), executionId: execution.executionId, promptBindings };
}
