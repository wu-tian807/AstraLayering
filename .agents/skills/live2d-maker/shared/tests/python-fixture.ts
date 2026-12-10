import { ensurePython } from '../python.ts';

export async function resolveTestPython(signal: AbortSignal): Promise<string> {
  return process.env.ASTRA_TEST_PYTHON || ensurePython({ signal });
}
