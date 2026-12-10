import { angleArtwork } from '../.agents/skills/live2d-maker/nine-axis/angle-artwork.ts';
import { createKritaRigExporter, loadRigMaterials, normalizeUuid, sha256, type RigLayerExporter } from '../.agents/skills/live2d-maker/shared/deformer/materials.ts';
export { createKritaRigExporter, parseKraCatalog, RIG_CACHE_VERSION, type RigLayerExporter, type RigTextureExport } from '../.agents/skills/live2d-maker/shared/deformer/materials.ts';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import type { SectionKrita } from '../.agents/skills/live2d-maker/shared/krita/section-krita.ts';
import { studioArtifacts } from '../.agents/skills/live2d-maker/shared/studio-artifacts.ts';
import { shadowArtifacts } from '../.agents/skills/live2d-maker/shared/shadow.ts';
import { loadStepSnapshot, STEP_FILES } from '../.agents/skills/live2d-maker/shared/deformer/snapshot.js';
import type { StepSnapshot, Vec2 } from '../.agents/skills/live2d-maker/shared/deformer/index.js';
import { safePath, webFilePath } from './files.ts';

export interface BuiltRigSnapshot {
  key: string;
  version: string;
  stepDir: string;
  document: string;
  canvas: Vec2;
  snapshot: StepSnapshot;
  textures: Map<string, string>;
}

/** Find a step's associated KRA artwork without relying on legacy source.json indexes. */
export async function resolveStepKraPath(root: string, stepDir: string): Promise<string> {
  const absStep = await safePath(root, stepDir);
  if (stepDir === 'nine-axis/step03_angles/model') return angleArtwork(root);
  try {
    const entries = await readdir(absStep, { withFileTypes: true });
    const kras = entries.filter(e => e.isFile() && e.name.toLowerCase().endsWith('.kra')).map(e => e.name).sort();
    if (kras.includes('character.kra')) return posix.join(stepDir, 'character.kra');
    if (kras.length === 1) return posix.join(stepDir, kras[0]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  for (const fallback of [shadowArtifacts.maskDocument, studioArtifacts.document]) {
    try {
      const info = await lstat(await safePath(root, fallback));
      if (info.isFile() && info.size > 0) return fallback;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw Error('未找到与当前模型步骤匹配的 KRA 原画工程');
}

async function isCubismStep(root: string, stepDir: string): Promise<boolean> {
  try {
    const deformersPath = await safePath(root, posix.join(stepDir, STEP_FILES.deformers));
    const paramsPath = await safePath(root, posix.join(stepDir, STEP_FILES.parameters));
    const [dStat, pStat] = await Promise.all([lstat(deformersPath), lstat(paramsPath)]);
    if (!dStat.isFile() || !pStat.isFile() || dStat.size === 0 || pStat.size === 0) return false;
    const [dJson, pJson] = await Promise.all([
      readFile(deformersPath, 'utf8').then(JSON.parse),
      readFile(paramsPath, 'utf8').then(JSON.parse),
    ]);
    return dJson?.version === 3 && dJson?.kind === 'deformer-tree'
      && pJson?.version === 1 && pJson?.kind === 'parameters';
  } catch {
    return false;
  }
}

/** Discover all valid Cubism v3 step directories in a task folder, newest/deepest first. */
export async function discoverRigSteps(root: string): Promise<string[]> {
  const found: string[] = [];
  const scanSection = async (section: string) => {
    let entries;
    try { entries = await readdir(await safePath(root, section), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const dirs = entries.filter(e => e.isDirectory()).map(e => e.name).sort().reverse();
    for (const name of dirs) {
      const candidate = posix.join(section, name);
      if (section === 'nine-axis') {
        const children = await readdir(await safePath(root, candidate), { withFileTypes: true });
        for (const entry of children.filter(e => e.isDirectory() && /^[\w.-]+$/.test(e.name)).sort((a, b) => b.name.localeCompare(a.name))) {
          const nested = posix.join(candidate, entry.name);
          if (await isCubismStep(root, nested)) found.push(nested);
        }
      }
      if (await isCubismStep(root, candidate)) found.push(candidate);
    }
  };
  await scanSection('body-nine-axis');
  await scanSection('nine-axis');
  if (await isCubismStep(root, '.')) found.push('.');
  return found;
}

/** Compute a deterministic revision string covering deformers, parameters, referenced forms, and KRA. */
export async function computeRigVersion(root: string, stepDir: string, kraPath: string): Promise<string> {
  const files = new Set<string>([
    posix.join(stepDir, STEP_FILES.deformers),
    posix.join(stepDir, STEP_FILES.parameters),
    kraPath,
  ]);
  try {
    const paramsPath = await safePath(root, posix.join(stepDir, STEP_FILES.parameters));
    const paramsDoc = JSON.parse(await readFile(paramsPath, 'utf8'));
    for (const binding of paramsDoc?.bindings ?? []) {
      const source = typeof binding?.source === 'string' ? binding.source : '';
      if (!source) continue;
      if (source.endsWith('.json') && source.includes('/')) {
        files.add(source.startsWith('forms/') ? posix.join(stepDir, source) : source);
      } else {
        files.add(posix.join(stepDir, 'forms', `${source}.json`));
      }
    }
  } catch {
    // Validation errors surface on snapshot load.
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
 * Unified Cubism 5-file Rig materializer for Web Studio and inline previews.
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
    await safePath(root, normalizedStep);
    if (!await isCubismStep(root, normalizedStep)) throw Error('目标步骤缺少有效的 Cubism v3 模型数据');

    const kraRel = await resolveStepKraPath(root, normalizedStep);
    const kraAbs = await safePath(root, kraRel);
    const version = await computeRigVersion(root, normalizedStep, kraRel);
    const { kraHash, canvas, layers, textures } = await loadRigMaterials(root, normalizedStep, {
      kraPath: kraAbs,
      exporter: this.customExporter ?? createKritaRigExporter(root, this.executable, instance => { this.active = instance; }),
    });

    const snapshot = await loadStepSnapshot(root, normalizedStep, layers, { canvas });
    if (await computeRigVersion(root, normalizedStep, kraRel) !== version) {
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
