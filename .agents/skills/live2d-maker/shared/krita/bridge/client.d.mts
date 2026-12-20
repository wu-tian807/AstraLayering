export class BridgeError extends Error {
  readonly kind?: 'missing' | 'exit' | 'timeout' | 'queued';
  readonly bridge?: string;
  constructor(message: string, kind?: BridgeError['kind'], bridge?: string);
}
export function drainBridge(bridge: string): Promise<void>;
export type BridgeResult = { id: string; ok: boolean; result?: unknown; stdout?: string; stderr?: string; error?: string;
  hints?: string[]; dialogs?: { title: string; class: string }[]; seconds?: number };
export function pollUntil<T>(
  check: () => Promise<T | undefined> | T | undefined,
  options: {
    timeoutMs: number;
    intervalMs?: number;
    signal?: AbortSignal;
    now?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
  },
): Promise<T | undefined>;
export function submitJob(bridge: string, script: string, options?: {
  timeoutSeconds?: number;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
}): Promise<BridgeResult>;
