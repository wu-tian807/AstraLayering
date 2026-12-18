import { modelVersion } from '../.agents/skills/live2d-maker/workflow/model-files.ts';
import { shadowBindingsPath } from '../.agents/skills/live2d-maker/nine-axis/angle-artwork.ts';
import { isCubismStep, resolveStepKraPath } from '../.agents/skills/live2d-maker/shared/deformer/kra-catalog.ts';
import { createKritaRigExporter, loadRigMaterials, normalizeUuid, sha256, type RigLayerExporter } from '../.agents/skills/live2d-maker/shared/deformer/materials.ts';
import { lstat, readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import type { SectionKrita } from '../.agents/skills/live2d-maker/shared/krita/section-krita.ts';
import { loadStepSnapshot, stepExpressionFiles, stepMotionFiles, stepFormSource, STEP_FILES } from '../.agents/skills/live2d-maker/shared/deformer/snapshot.js';
import type { StepSnapshot, Vec2 } from '../.agents/skills/live2d-maker/shared/deformer/index.js';
import { safePath, webFilePath } from './files.ts';
export { discoverRigSteps, resolveStepKraPath } from '../.agents/skills/live2d-maker/shared/deformer/kra-catalog.ts';
export { createKritaRigExporter, parseKraCatalog, RIG_CACHE_VERSION, type RigLayerExporter, type RigTextureExport } from '../.agents/skills/live2d-maker/shared/deformer/materials.ts';

export interface BuiltRigSnapshot {
  key: string;
  version: string;
  stepDir: string;
  document: string;
  canvas: Vec2;
  snapshot: StepSnapshot;
  textures: Map<string, string>;
}

/** Include all snapshot tables and their inherited form and animation files. */
export async function computeRigVersion(root: string, stepDir: string, kraPath: string): Promise<string> {
  const files = new Set<string>([
    posix.join(stepDir, STEP_FILES.deformers),
    posix.join(stepDir, STEP_FILES.parameters),
    posix.join(stepDir, STEP_FILES.physics),
    posix.join(stepDir, STEP_FILES.vtube),
    posix.join(stepDir, STEP_FILES.motions),
    posix.join(stepDir, STEP_FILES.expressions),
    kraPath, shadowBindingsPath(root, stepDir),
  ]);
  try {
    const paramsPath = await safePath(root, posix.join(stepDir, STEP_FILES.parameters));
    const paramsDoc = JSON.parse(await readFile(paramsPath, 'utf8'));
    for (const binding of paramsDoc?.bindings ?? []) {
      files.add(stepFormSource(stepDir, binding.source));
    }
  } catch {
    // Validation errors surface on snapshot load.
  }
  try {
    for (const file of await stepMotionFiles(root, stepDir)) files.add(file);
  } catch {
    // Keep discovery available while the author is replacing an invalid manifest.
  }
  try {
    for (const file of await stepExpressionFiles(root, stepDir)) files.add(file);
  } catch {
    // Keep discovery available while the author is replacing an invalid manifest.
  }
  const parts: string[] = [];
  for (const rel of [...files].sort()) {
    try {
      const info = await lstat(await safePath(root, rel));
      parts.push(`${rel}:${info.mtimeMs}:${info.size}`);
    } catch {
      parts.push(`${rel}:missing`);
    }
  }
  return parts.join('|');
}

/**
 * Unified Cubism Rig materializer for Web Studio and inline previews.
 * Reads native KRA layers + cached PNG textures + loadStepSnapshot() with zero legacy dual-track.
 */
export class RigMaterials {
  private active?: SectionKrita;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private snapshots = new Map<string, { root: string; built: BuiltRigSnapshot }>();
  private readonly executable: () => string | undefined;
  private readonly customExporter?: RigLayerExporter;

  constructor(executable: () => string | undefined, exporter?: RigLayerExporter) {
    this.executable = executable;
    this.customExporter = exporter;
  }

  get(root: string, stepDir: string): Promise<BuiltRigSnapshot> {
    const task = this.queue.catch(() => {}).then(() => this.read(root, stepDir));
    this.queue = task;
    return task;
  }

  private async read(root: string, stepDir: string): Promise<BuiltRigSnapshot> {
    if (this.closed) throw Error('模型预览服务已关闭');
    const normalizedStep = posix.normalize(stepDir.replace(/\\/g, '/')).replace(/^\/+|\/+$/g, '') || '.';
    if (normalizedStep.startsWith('..') || normalizedStep.includes('/../')) throw Error('非法的步骤路径');
    const versionRoot = await modelVersion(root, normalizedStep);
    if (!await isCubismStep(root, normalizedStep)) throw Error('目标步骤缺少有效的 Cubism v3 模型数据');

    const kraRel = await resolveStepKraPath(versionRoot, '.');
    const kraAbs = await safePath(versionRoot, kraRel);
    const version = await computeRigVersion(versionRoot, '.', kraRel);
    // Keep step-local layers tied to this version, but reuse textures for identical KRA bytes across steps.
    const { kraHash, canvas, layers, textures } = await loadRigMaterials(root, versionRoot, {
      kraPath: kraAbs,
      exporter: this.customExporter ?? createKritaRigExporter(root, this.executable, instance => { this.active = instance; }),
    });

    const snapshot = await loadStepSnapshot(versionRoot, '.', layers, { canvas });
    if (await computeRigVersion(versionRoot, '.', kraRel) !== version) {
      throw Object.assign(Error('模型或 KRA 在读取期间已更新'), { status: 409 });
    }

    const key = sha256(JSON.stringify([root, normalizedStep, version, kraHash]));
    const built: BuiltRigSnapshot = {
      key,
      version,
      stepDir: normalizedStep,
      document: webFilePath(kraRel),
      canvas,
      snapshot,
      textures,
    };
    this.snapshots.delete(key);
    this.snapshots.set(key, { root, built });
    while (this.snapshots.size > 16) this.snapshots.delete(this.snapshots.keys().next().value!);
    return built;
  }

  texture(root: string, key: string, uuid: string): string {
    const entry = this.snapshots.get(key);
    if (!entry || entry.root !== root) throw Error('模型贴图缓存已失效');
    const file = entry.built.textures.get(normalizeUuid(uuid));
    if (!file) throw Error('未找到图层贴图：' + uuid);
    return file;
  }

  async dispose() {
    this.closed = true;
    if (this.active) await this.active.release().catch(() => {});
  }
}
