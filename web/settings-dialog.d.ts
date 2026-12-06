import type { ScanCandidate, SoftwareScanState } from './software-scan.ts';

export function normalizeScanCandidates(scan: Pick<SoftwareScanState, 'found' | 'candidates'> | null | undefined): ScanCandidate[];
export function formatCandidateLabel(label: string, candidate: ScanCandidate): string;
export function createSettings(options: {
  get(path: string): Promise<any>;
  post(path: string, value: unknown): Promise<any>;
  esc(value: unknown): string;
  icon(name: string): string;
  onSaved(settings: any): Promise<unknown> | unknown;
}): {
  load(): Promise<any>;
  show(options?: { focus?: string; error?: string }): Promise<boolean>;
  pick(options: Record<string, unknown>): Promise<string | null>;
  withSoftware<T>(run: (selected: Record<string, string>) => Promise<T>): Promise<T>;
  current(): any;
};
