export function facialStepPreviews(files: readonly string[], step: string, versions?: Record<string, string>): {
  path: string; label: string; kind: 'image';
}[];

export function processFileList(files: readonly string[], roots: readonly string[], versions?: Record<string, string>, totalLimit?: number): {
  total: number; shown: number; folders: { folder: string; total: number; files: string[] }[];
};
