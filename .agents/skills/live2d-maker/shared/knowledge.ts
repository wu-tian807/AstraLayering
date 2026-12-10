import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FunctionTool } from './harness/function-tools.ts';
import { toolSchemaNames } from './harness/tool-config.ts';
import { knowledgeSteps, runtimePrompts, type KnowledgeStep } from './knowledge-steps.ts';
import { isPromptRounds, type PromptRound } from './prompt-rounds.ts';

// Prior knowledge (prompts, references, tool descriptions) lives outside the
// code. `--knowledge <dir>` replaces the whole directory; there is no fallback.
export const defaultKnowledgeDirectory = fileURLToPath(new URL('../knowledge/', import.meta.url));
const knowledgeVersion = 1;
const selected = new AsyncLocalStorage<string>();
export function useKnowledge(directory: string): void { selected.enterWith(resolve(directory)); }
// A run checks the whole knowledge directory before it uses it, so a missing
// file stops the run before any agent starts.
export function selectKnowledge(directory: string): void {
  const path = resolve(directory);
  checkKnowledge(path);
  useKnowledge(path);
}
export function knowledgeDirectory(): string { return selected.getStore() ?? defaultKnowledgeDirectory; }
export function sectionKnowledgeDirectory(section: string, directory = knowledgeDirectory()): string {
  return join(directory, section === 'nine-axis' ? 'head-nine-axis' : section);
}

export type KnowledgeValues = Record<string, string>;
export type KnowledgeRenderOptions = { taskRoot?: string; section?: string; knowledge?: string };
export type KnowledgeRole = 'main' | 'review' | 'repair';

const variable = /\{([a-z][a-z0-9_]*)\}/g;
const token = /\{(?:(uri|reference|shared_reference):((?:[^{}]|\{[a-z][a-z0-9_]*\})*)|([a-z][a-z0-9_]*))\}/g;

// Lenient and one pass: only known variables and exact path prefixes are
// replaced, any other brace text stays verbatim; inserted values are never
// interpreted again. Path prefixes render absolute paths.
export function renderKnowledge(template: string, values: KnowledgeValues, options: KnowledgeRenderOptions = {}): string {
  const directory = options.knowledge ?? knowledgeDirectory();
  const known = (match: string, name: string) => Object.hasOwn(values, name) ? values[name] : match;
  return template.replace(token, (match, prefix: string | undefined, path: string, name: string | undefined) => {
    if (name) return known(match, name);
    const relative = path.replace(variable, known);
    if (prefix === 'uri') {
      if (!options.taskRoot) throw new Error(`${match} 需要任务目录`);
      return join(options.taskRoot, relative);
    }
    if (prefix === 'reference') {
      if (!options.section) throw new Error(`${match} 需要所属管线`);
      return join(sectionKnowledgeDirectory(options.section, directory), relative);
    }
    return join(directory, 'shared', 'references', relative);
  });
}

function read(path: string): string {
  try { return readFileSync(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`先验知识缺少文件：${path}`);
    throw error;
  }
}

export function runtimePromptPath(name: string, directory = knowledgeDirectory()): string { return join(directory, 'shared', 'prompts', 'runtime', `${name}.md`); }
export function runtimePrompt(name: string, values: KnowledgeValues = {}, options: KnowledgeRenderOptions = {}): string {
  const text = read(runtimePromptPath(name, options.knowledge));
  if (!text.trim()) throw new Error(`先验知识文件为空：${runtimePromptPath(name, options.knowledge)}`);
  return renderKnowledge(text, values, options);
}

type AgentRole = { initial: string[]; tools?: string[] };
type PromptPlan = { initial: string[]; then?: PromptRound[] };
type AgentConfig = { main: AgentRole & PromptPlan; review?: AgentRole & { repair: PromptPlan } };

function groupPromptSuffix(file: string, role: KnowledgeRole): string | undefined {
  if (!file.includes('{group}')) return;
  const suffix = /^prompts\/groups\/\{group\}\/([^{}\\]+)$/.exec(file)?.[1];
  if (role !== 'main' || !suffix || win32.isAbsolute(suffix) || suffix.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error(`agent.json 的 {group} 提示词必须是 main 中 prompts/groups/{group}/ 下的相对路径：${file}`);
  }
  return suffix;
}

function parseAgent(path: string, declaration: KnowledgeStep): AgentConfig {
  let config: any;
  try { config = JSON.parse(read(path)); }
  catch (error) { throw error instanceof SyntaxError ? new Error(`agent.json 无效：${path}`, { cause: error }) : error; }
  const list = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string' && item.length > 0);
  const role = (value: any, keys: string[]) => value && typeof value === 'object' && list(value.initial) && value.initial.length > 0
    && (value.tools === undefined || list(value.tools)) && Object.keys(value).every(key => keys.includes(key))
    && (value.then === undefined || isPromptRounds(value.then) && value.then.every((round: PromptRound) => round.id !== 'initial'));
  const valid = config && typeof config === 'object' && role(config.main, declaration.mainContinuation ? ['initial', 'tools', 'then'] : ['initial', 'tools'])
    && Object.keys(config).every(key => key === 'main' || key === 'review')
    && (config.review === undefined || (role(config.review, ['initial', 'tools', 'repair']) && role(config.review.repair, ['initial', 'then'])));
  if (!valid) throw new Error(`agent.json 结构无效：${path}`);
  const mainRounds: PromptRound[] = config.main.then ?? [];
  if (mainRounds.some(round => !declaration.mainContinuation?.includes(round.id))) {
    throw new Error(`agent.json 中存在未登记的制作轮次：${path}`);
  }
  if (mainRounds.slice(0, -1).some(round => round.repeat) ||
      config.review?.repair.then?.some((round: PromptRound) => round.repeat)) {
    throw new Error(`agent.json 仅允许在最后一个 main.then 轮次设置 repeat: true：${path}`);
  }
  if (config.review && !declaration.review) throw new Error(`本步骤没有 review，agent.json 不能声明 review：${path}`);
  if (!config.review && declaration.review) throw new Error(`本步骤需要 review 与 repair：${path}`);
  for (const file of [...config.main.initial, ...mainRounds.flatMap(round => round.prompts)]) groupPromptSuffix(file, 'main');
  if (config.review) {
    for (const file of config.review.initial) groupPromptSuffix(file, 'review');
    const { initial, then = [] } = config.review.repair;
    for (const file of [...initial, ...then.flatMap((round: PromptRound) => round.prompts)]) groupPromptSuffix(file, 'repair');
  }
  return config;
}

const groupId = /^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u;
type PromptFiles = { paths: string[]; group?: string };

export function stepKnowledge(section: string, step: string, root = knowledgeDirectory()) {
  const sectionDirectory = sectionKnowledgeDirectory(section, root), directory = join(sectionDirectory, step);
  const declared = knowledgeSteps.find(item => item.section === section && item.step === step);
  if (!declared) throw new Error(`未登记的先验知识步骤：${section}/${step}`);
  const agent = () => parseAgent(join(directory, 'agent.json'), declared);
  const plan = (role: KnowledgeRole): PromptPlan => {
    const config = agent();
    if (role === 'main') return config.main;
    if (!config.review) throw new Error(`${section}/${step} 没有 ${role}`);
    return role === 'review' ? config.review : config.review.repair;
  };
  const rounds = (role: KnowledgeRole): PromptRound[] => {
    const { initial, then } = plan(role);
    return [{ id: 'initial', prompts: initial }, ...(then ?? [])];
  };
  const filePath = (file: string, group?: string) => {
    if (isAbsolute(file) || win32.isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw new Error(`agent.json 的提示词必须是知识目录内的相对路径：${file}`);
    if (file.startsWith('shared/')) return join(root, file);
    if (file.startsWith(basename(sectionDirectory) + '/')) return join(root, file);
    const defaultPath = join(directory, file);
    if (group !== undefined && file.startsWith('prompts/')) {
      if (!groupId.test(group)) throw new Error('Invalid group prompt id');
      // Resolve missing group-only files to the requested group's path so
      // validation names the missing input.
      const own = join(directory, 'prompts', 'groups', group, file.slice('prompts/'.length));
      if (existsSync(own) || !existsSync(defaultPath)) return own;
    }
    return defaultPath;
  };
  const resolveFiles = (role: KnowledgeRole, group?: string | readonly string[], round?: PromptRound): PromptFiles[] => {
    const singleGroup = typeof group === 'string' ? group : undefined;
    const groups = typeof group === 'string' ? [group] : group ?? [];
    const prompts = round?.prompts ?? plan(role).initial;
    const suffixes = prompts.map(file => groupPromptSuffix(file, role));
    if ((singleGroup === undefined || suffixes.some(suffix => suffix !== undefined)) &&
        groups.some(id => !groupId.test(id))) throw new Error('Invalid group prompt id');
    const result: PromptFiles[] = [];
    for (let index = 0; index < prompts.length;) {
      let suffix = suffixes[index];
      if (suffix === undefined) {
        result.push({ paths: [filePath(prompts[index++], singleGroup)] });
        continue;
      }
      const block: string[] = [];
      while (suffix !== undefined) {
        block.push(suffix);
        suffix = suffixes[++index];
      }
      for (const id of groups) {
        const paths = block.map(name => join(directory, 'prompts', 'groups', id, name))
          .filter(path => statSync(path, { throwIfNoEntry: false })?.isFile());
        if (paths.length) result.push({ paths, group: id });
      }
    }
    return result;
  };
  const files = (role: KnowledgeRole, group?: string | readonly string[], round?: PromptRound) =>
    resolveFiles(role, group, round).flatMap(({ paths }) => paths);
  const toolNames = (role: KnowledgeRole): string[] => {
    const config = agent();
    // Repairs continue the drawing thread and use its original tool definitions.
    return (role === 'review' ? config.review?.tools : config.main.tools) ?? [];
  };
  return {
    directory,
    files,
    rounds,
    toolNames,
    imageGeneration: (role: KnowledgeRole) => toolNames(role).includes('imagegen'),
    reference: (name: string) => join(directory, 'references', name),
    render(role: KnowledgeRole, values: KnowledgeValues, options: {
      taskRoot?: string; group?: string; groups?: readonly string[];
      groupValues?: (group: string) => KnowledgeValues; round?: PromptRound;
    } = {}): string {
      return resolveFiles(role, options.groups ?? options.group, options.round).map(({ paths, group }) => {
        const inputs = group === undefined ? values : { ...values, ...(options.groupValues?.(group) ?? {}) };
        const body = paths.map(path => {
          const text = read(path);
          if (!text.trim()) throw new Error(`先验知识文件为空：${path}`);
          return renderKnowledge(text, inputs, { taskRoot: options.taskRoot, section, knowledge: root });
        }).join('');
        return group === undefined ? body : `\n\n## 节点特殊先验：${group}\n\n${body}`;
      }).join('');
    },
    // agent.json decides which provided tools the agent sees and in what
    // order. Descriptions resolve step -> section -> shared -> provided tool.
    tools<T extends FunctionTool>(role: KnowledgeRole, provided: readonly T[]): T[] {
      const names = toolNames(role);
      return names.flatMap(name => {
        const tool = provided.find(item => item.name === name);
        if (!tool) {
          // imagegen is a native capability or is attached by the CLI adapter.
          if (name === 'imagegen') return [];
          throw new Error(`${section}/${step} 的 ${role} 声明了工具 ${name}，但没有提供执行实现`);
        }
        const paths = [directory, sectionDirectory, join(root, 'shared')].map(base => join(base, 'tools', name, 'description.md'));
        const own = paths.find(existsSync);
        const description = (own ? read(own) : tool.description).trim();
        if (!description) throw new Error(`工具 ${name} 缺少说明：${paths.join('、')}`);
        return [{ ...tool, description }];
      });
    },
  };
}

// {reference:} and {shared_reference:} name fixed knowledge files, so the
// files they point to must exist; {uri:} points into the task and is not
// checked, nor is a path that still holds a {variable}.
function checkReferences(path: string, section?: string): void {
  for (const match of read(path).matchAll(token)) {
    const [text, prefix, relative] = match;
    if ((prefix !== 'reference' && prefix !== 'shared_reference') || relative.includes('{')) continue;
    if (prefix === 'reference' && !section) throw new Error(`${text} 需要所属管线：${path}`);
    const target = prefix === 'reference' ? join(sectionKnowledgeDirectory(section!), relative) : join(knowledgeDirectory(), 'shared', 'references', relative);
    if (!existsSync(target)) throw new Error(`先验知识引用的文件不存在：${text}（${path}）`);
  }
}

function markdownFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.md')).map(name => join(directory, name));
}

// Startup check for the whole knowledge directory, before any agent runs.
export function checkKnowledge(directory = knowledgeDirectory()): void {
  if (!isAbsolute(directory) || !existsSync(directory)) throw new Error(`先验知识目录不存在：${directory}`);
  const versionFile = join(directory, 'version.json');
  let version: unknown;
  try { version = JSON.parse(readFileSync(versionFile, 'utf8'))?.version; }
  catch (error) {
    const problem = (error as NodeJS.ErrnoException).code === 'ENOENT' ? '缺少 version.json'
      : error instanceof SyntaxError ? 'version.json 无效' : null;
    if (!problem) throw error;
    throw new Error(`先验知识版本无法确认（${problem}），当前管线需要 v${knowledgeVersion}：${directory}`);
  }
  if (version !== knowledgeVersion) {
    const actual = typeof version === 'number' && Number.isSafeInteger(version) ? `v${version}` : '无效';
    throw new Error(`先验知识版本不兼容（实际 ${actual}，需要 v${knowledgeVersion}）：${directory}`);
  }
  selected.run(directory, () => {
    for (const name of runtimePrompts) {
      const path = runtimePromptPath(name);
      if (!read(path).trim()) throw new Error(`先验知识文件为空：${path}`);
      checkReferences(path);
    }
    const schemas = new Set(toolSchemaNames());
    for (const declared of knowledgeSteps) {
      const step = stepKnowledge(declared.section, declared.step);
      const config = parseAgent(join(step.directory, 'agent.json'), declared);
      let hasGroupWildcards = false;
      for (const name of declared.references ?? []) if (!existsSync(step.reference(name))) throw new Error(`先验知识缺少程序读取的文件：${step.reference(name)}`);
      for (const role of ['main', 'review', 'repair'] as const) {
        if (role !== 'main' && !config.review) continue;
        const groups = declared.promptGroups ?? [undefined];
        const rounds = step.rounds(role);
        hasGroupWildcards ||= rounds.some(round => round.prompts.some(file => file.includes('{group}')));
        for (const path of new Set(groups.flatMap(group => rounds.flatMap(round => step.files(role, group, round))))) {
          if (!read(path).trim()) throw new Error(`先验知识文件为空：${path}`);
          checkReferences(path, declared.section);
        }
      }
      for (const path of markdownFiles(join(step.directory, 'prompts', 'groups'))) {
        if (hasGroupWildcards && !read(path).trim()) throw new Error(`先验知识文件为空：${path}`);
        checkReferences(path, declared.section);
      }
      for (const [role, tools] of [['main', config.main.tools ?? []], ['review', config.review?.tools ?? []]] as const) {
        for (const name of tools) {
          if (!schemas.has(name)) throw new Error(`${declared.section}/${declared.step} 引用了未注册的工具：${name}`);
          const paths = [step.directory, sectionKnowledgeDirectory(declared.section, directory), join(directory, 'shared')]
            .map(base => join(base, 'tools', name, 'description.md'));
          const own = paths.find(existsSync), description = own ? read(own) : '';
          if (!description.trim()) throw new Error(`工具 ${name} 缺少说明：${paths.join('、')}`);
        }
        const required = role === 'main' ? declared.required ?? [] : declared.review?.required ?? [];
        for (const name of required) if (!tools.includes(name)) throw new Error(`${declared.section}/${declared.step} 的 ${role} 缺少必需工具：${name}`);
      }
    }
  });
}
