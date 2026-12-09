import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { BodyKraMaterials, bodyModelDocument, nativeMaterialExport, type BodyBuilt } from '../.agents/skills/live2d-maker/body-nine-axis/kra-materials.ts';
import { readBodyRig } from '../.agents/skills/live2d-maker/body-nine-axis/rig-tool.ts';
import { readBodyYState } from '../.agents/skills/live2d-maker/body-nine-axis/y-tool.ts';
import { readBodyXState } from '../.agents/skills/live2d-maker/body-nine-axis/x-tool.ts';
import { readBodyZState } from '../.agents/skills/live2d-maker/body-nine-axis/z-tool.ts';
import { readBodyLeanState } from '../.agents/skills/live2d-maker/body-nine-axis/lean-tool.ts';
import { readBodyPlan } from '../.agents/skills/live2d-maker/body-nine-axis/plan-tool.ts';
import { validateBodyNineAxis } from '../.agents/skills/live2d-maker/shared/body-nine-axis-model.js';
import { SectionKrita } from '../.agents/skills/live2d-maker/shared/krita/section-krita.ts';
import { nineAxisArtifacts, nineAxisDeformerPaths } from '../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { readHeadCoupling } from '../.agents/skills/live2d-maker/nine-axis/head-coupling.ts';
import { validateHeadNineAxis } from '../.agents/skills/live2d-maker/shared/nine-axis-model.js';
import { fromTaskPath } from '../.agents/skills/live2d-maker/shared/task-paths.ts';
import { safePath, webFilePath } from './files.ts';
import { bodyNineAxisStages, bodyStudioVersion, isStudioPath, studioBodyRecords } from './studio-project.ts';

function taskPath(root: string, source: string) {
  return webFilePath(relative(root, fromTaskPath(root, source)));
}

/** The studio reads the same saved UUIDs and derived textures as the maker tools. */
export class BodyNineAxisMaterials {
  private active?: SectionKrita;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private snapshots = new Map<string, { root: string; built: BodyBuilt }>();

  private readonly executable: () => string | undefined;
  constructor(executable: () => string | undefined) { this.executable = executable; }

  get(root: string, path: string) {
    // Serialize cache misses across the full read/export cycle, including two
    // requests writing the same content-addressed directory.
    const task = this.queue.catch(() => {}).then(() => this.read(root, path));
    this.queue = task;
    return task;
  }

  private async read(root: string, path: string) {
    if (this.closed) throw Error('身体九轴预览已关闭');
    if (!Object.values<string>(bodyNineAxisStages).includes(path)) throw Error('只能预览已知的身体九轴模型');
    const model = await safePath(root, path);
    const text = await readFile(model, 'utf8'), doc = validateBodyNineAxis(JSON.parse(text));
    const document = bodyModelDocument(root, doc);
    const source = document && webFilePath(relative(root, document));
    if (!source || !isStudioPath(source) || !source.toLowerCase().endsWith('.kra')) throw Error('身体九轴来源必须是任务内已知的 KRA 工程');
    await safePath(root, source);
    const version = await bodyStudioVersion(root, path, doc.source);
    let headDoc;
    if (doc.source?.upstreamHeadModel) {
      const head = taskPath(root, doc.source.upstreamHeadModel);
      if (!nineAxisDeformerPaths.has(head)) throw Error('身体九轴引用了未知的头部模型');
      try { headDoc = validateHeadNineAxis(JSON.parse(await readFile(await safePath(root, head), 'utf8'))); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    if (headDoc?.headRoll) {
      try {
        const couplingFile = await safePath(root, nineAxisArtifacts.headCoupling);
        const coupling = await readHeadCoupling(dirname(couplingFile));
        if (coupling) headDoc = { ...headDoc, secondaryCoupling: coupling.secondaryCoupling };
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    const records = studioBodyRecords(path);
    const readRecord = async <T>(path: string | undefined, read: (directory: string) => Promise<T>) => {
      if (!path) return;
      try { return await read(dirname(await safePath(root, path))); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    };
    const [rig, yState, xState, zState, leanState, plan] = await Promise.all([
      readRecord(records.rig, readBodyRig),
      readRecord(records.yState, readBodyYState),
      readRecord(records.xState, readBodyXState),
      readRecord(records.zState, readBodyZState),
      readRecord(records.leanState, readBodyLeanState),
      readRecord(records.plan, readBodyPlan),
    ]);
    const materials = new BodyKraMaterials(root, async (...args) => {
      if (this.closed) throw Error('身体九轴预览已关闭');
      const executable = this.executable();
      if (!executable) throw Error('请先在全局设置中选择 Krita');
      const instance = new SectionKrita({ section: join(root, '.cache', 'body-nine-axis-preview'), krita: executable });
      this.active = instance;
      try { return await nativeMaterialExport(async () => instance)(...args); }
      finally { await instance.release(); this.active = undefined; }
    });
    const built = await materials.materialize({ doc, headDoc, textures: new Map() }, undefined, { includeHidden: true });
    if (this.closed) throw Error('身体九轴预览已关闭');
    if (await readFile(model, 'utf8') !== text || await bodyStudioVersion(root, path, doc.source) !== version) {
      throw Error('KRA、骨架或九轴模型在预览期间变化');
    }
    const key = createHash('sha256').update(JSON.stringify([
      root, path, text, rig, yState, xState, zState, leanState, plan, built.sourceRevision, built.headDoc, built.paintStack, built.studioLayers,
    ])).digest('hex');
    this.snapshots.delete(key);
    this.snapshots.set(key, { root, built });
    while (this.snapshots.size > 16) this.snapshots.delete(this.snapshots.keys().next().value!);
    return {
      doc: built.doc, headDoc: built.headDoc, paintStack: built.paintStack, studioLayers: built.studioLayers ?? [], rig, yState, xState, zState, leanState, plan, version, key,
      textures: built.doc.parts.map((part, index) => this.textureURL(root, key, 'body', index, built.textures.get(part.texture!))),
      headTextures: (built.headDoc?.parts ?? []).map((part, index) => this.textureURL(root, key, 'head', index, built.headTextures?.get(part.texture!))),
      studioTextures: (built.studioLayers ?? []).map((layer, index) => this.textureURL(root, key, 'studio', index, built.textures.get(layer.texture))),
    };
  }

  private textureURL(folder: string, key: string, kind: string, index: number, file?: string) {
    return file ? './api/studio/body-nine-axis/texture?' + new URLSearchParams({ folder, key, kind, index: String(index) }) : null;
  }

  texture(root: string, key: string, kind: string, index: number) {
    const snapshot = this.snapshots.get(key);
    if (!snapshot || snapshot.root !== root || !Number.isSafeInteger(index) || index < 0) throw Error('身体九轴预览版本已失效');
    const { doc, headDoc, studioLayers, textures, headTextures } = snapshot.built;
    const file = kind === 'body' ? textures.get(doc.parts[index]?.texture ?? '')
      : kind === 'head' ? headTextures?.get(headDoc?.parts[index]?.texture ?? '')
      : kind === 'studio' ? textures.get(studioLayers?.[index]?.texture ?? '') : undefined;
    if (!file) throw Error('身体九轴贴图索引无效');
    return file;
  }

  async dispose() {
    this.closed = true;
    await this.active?.release();
    await this.queue.catch(() => {});
    this.snapshots.clear();
  }
}
