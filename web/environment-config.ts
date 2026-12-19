import { readFile, writeFile, rename, rm, lstat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { cliExecutable } from '../.agents/skills/live2d-maker/shared/agents/cli.ts';
import { workflowsDirectory } from '../.agents/skills/live2d-maker/shared/paths.ts';
import { modelHarness, modelHarnesses, modelSlots, modelSlotKey, isModelSlotKey, defaultImageModelKey, imageModelKey, resolveModelDefaults, resolveImageDefaults, imageSteps, isPartOutlineImageStep, imageModelProviders, modelReasoningEfforts, reasoningEfforts, stepModelSlots, type AgentStep, type Harness, type ModelSlot } from '../.agents/skills/live2d-maker/shared/agents/models.ts';
import { configuredDefaultImage, configuredModel, openAIImageConnection, parseWorkflowEnvironment, type WorkflowEnvironment } from '../.agents/skills/live2d-maker/shared/harness/environment.ts';
import { validateImageSelection } from '../.agents/skills/live2d-maker/shared/agents/images.ts';
import { validateProviderModel } from '../.agents/skills/live2d-maker/shared/agents/providers.ts';
import { validateAgvBudget } from '../.agents/skills/live2d-maker/shared/agents/agv-gateway.ts';
import { videoModels, videoProviders } from '../.agents/skills/live2d-maker/shared/video.ts';
import { nativeAuthentication } from './environment-auth.ts';
import { parseModelPatterns, modelPatternMatches } from '../.agents/skills/live2d-maker/shared/model-patterns.js';
import { configurationSources, videoFields } from '../.agents/skills/live2d-maker/shared/configuration-sources.ts';
import { readDefaultConfiguration } from '../.agents/skills/live2d-maker/shared/default-configuration.ts';

const envValues = (source: string) => parseEnv(source) as Record<string,string>;
const roles: Record<string,string> = { preparation:'主体判断与参考准备',part_draw:'分层 SVG 提取与修刻',part_groups:'部件分组与拆分',part_depth:'深度分析',raster_step01:'分层绘制与返修',raster_step01_review:'分层绘制审核',raster_step02:'边缘精修',raster_step03:'人物换装素体',assembly:'穿戴组装',shadow:'阴影制作',
  nine_axis_view_frames:'头部参考选帧',nine_axis_head:'头部脸部九轴',nine_axis_head_hair:'头部头发九轴',nine_axis_head_accessories:'头部其他物件九轴',nine_axis_head_physics:'头部物理制作',nine_axis_head_jaw:'头部投影与下颌线',
  body_nine_axis_xyz:'身体几何 X/Y/Z',body_nine_axis_zpos:'日常远近',body_nine_axis_xpos:'角色横移',
  body_nine_axis_shading:'身体阴影',body_nine_axis_physics:'身体物理',body_nine_axis_vtube:'头身面捕',
  facial_rig_artwork:'五官画稿补全',facial_rig_clean_overlays:'五官隐藏非基础图案',facial_rig_mouth:'五官嘴部绑定',facial_rig_brows:'五官眉毛绑定',facial_rig_eye_detail:'五官眼部晶体精修',facial_rig_eyes:'五官眼部几何绑定',facial_rig_eye_physics:'五官眼部物理制作',facial_rig_vtube:'五官面捕映射',facial_rig_expressions:'五官基础表情预设',
  default_motion_plan:'默认动画与有源物理盘点规划',default_motion_active_idle:'有源物理与默认动画制作' };
const images: Record<string,string> = { part_standardize:'主体融合与标准参考',part_simplify:'简化穿衣参考',part_base_subject:'人物素体参考',part_outline:'人物分层 SVG 提取',clothing_preparation:'纯衣服参考',clothing_outline:'衣服分层 SVG 提取',raster_step01:'人物分层绘制',raster_step01_review:'人物绘制审核',raster_step01_repair:'人物绘制返修',raster_step02:'人物边缘精修',raster_step03:'人物换装素体',clothing_raster_step01:'衣服分层绘制',clothing_raster_step01_review:'衣服绘制审核',clothing_raster_step01_repair:'衣服绘制返修',clothing_raster_step02:'衣服边缘精修',assembly:'穿戴组装',shadow_maps:'阴影法线与深度',nine_axis_head:'头部九轴脸部轮廓',nine_axis_head_hair:'头部九轴头发轮廓',nine_axis_head_accessories:'头部九轴其他物件轮廓',facial_rig_artwork:'五官画稿补全',facial_rig_eye_detail:'五官眼部晶体精修' };
export const secretKey = (key: string) => /(?:key|token|secret|password|credential|authorization)/i.test(key);
const digest = (text: string, exists: boolean) => createHash('sha256').update(`${exists}\0${text}`).digest('hex');
const queues = new Map<string,Promise<unknown>>();
type Field = { key:string; label:string; section:string; type:string; options?:string[]; optionLabels?:Record<string,string>; fallback?:string; hint?:string };
export class EnvironmentConflict extends Error { }

const scalarDescriptions: Record<string,{label?:string;hint:string}> = {
  agv_protocol:{label:'Antigravity 连接协议',hint:'Vertex ADC 使用本机 Google Cloud 凭据。GenAI 和 OpenAI 兼容协议使用网关地址及密钥，二者均留空时沿用 agy 登录及订阅。'},
  codex_repair_sse:{label:'Codex SSE 分段错误兼容',hint:'仅在自定义 Responses 服务先报空 response.failed、再返回错误详情时开启。订阅直连时不生效。'},
  agv_slow_response_redirect:{label:'Antigravity 延长响应头等待',hint:'GenAI 自定义网关可选。慢请求经本地同源重定向接续等待。'},
  codex_home:{hint:'Codex 登录 profile 来源；复用 auth.json 和当前 provider（含 auth.command），也可通过 CODEX_HOME 指定，未设置时使用用户目录下的 .codex。'},
  openai_image_base_url:{hint:'GPT 生图接口的基础地址，通常以 /v1 结尾；与语言模型服务分别配置。'},
  openai_image_api_key:{hint:'调用 GPT 生图服务的密钥，与语言模型密钥分别配置。'},
  google_image_base_url:{hint:'Nano 生图接口的基础地址；Gemini 格式通常以 /v1beta 结尾，OpenAI 格式通常以 /v1 结尾。'},
  google_image_api_key:{hint:'调用 Nano 生图服务的密钥，与语言模型密钥分别配置。'},
  google_image_protocol:{hint:'Gemini 和 OpenAI 兼容接口使用 API 密钥，Vertex 使用本机 Google Cloud ADC。'},
  image_compact_threshold:{label:'Codex 图片张数阈值（旧配置）',hint:'旧版图片张数阈值，Codex 专用阈值优先于此项。单位：张；填正整数，留空不启用此项。'},
  krita_max_instances:{label:'Krita 同时运行上限',hint:'限制本机所有制作任务同时占用的 Krita 名额，满额时排队。填正整数，留空使用默认值。'},
  update_check:{hint:'定期提示新版本，不自动下载或更新。保存后工作台即可读取。'},
  video_provider:{label:'视频服务类型',hint:'选择火山官方、OpenRouter、MiniMax 官方或 OpenAI 兼容接口（含 LiteLLM）。'},
  openai_image_models:{label:'GPT 生图模型匹配规则',hint:'逗号分隔，支持 *；追加到默认规则。'},
  google_image_models:{label:'Nano 生图模型匹配规则',hint:'逗号分隔，支持 *；追加到默认规则。'},
  video_base_url:{label:'视频服务地址',hint:'火山地址通常以 /api/v3 结尾，OpenRouter 和兼容接口通常以 /v1 结尾，MiniMax 官方填写根地址。'},
  video_api_key:{label:'视频服务 API 密钥',hint:'调用参考视频服务的密钥，需与视频服务地址一起填写。'},
  nine_axis_view_video_model:{label:'头部九轴参考视频模型',hint:'将角色正面图生成为转头参考视频时使用的模型。'},
  DISPLAY:{label:'X11 显示地址',hint:'Linux 下 Krita 连接的 X11 显示服务，例如 :0；通常留空，使用启动环境的设置。'},
  WAYLAND_DISPLAY:{label:'Wayland 显示连接',hint:'Linux 下 Krita 使用的 Wayland 显示连接，例如 wayland-0；通常留空，使用启动环境的设置。'},
  QT_QPA_PLATFORM:{label:'Qt 图形后端',hint:'指定 Krita 的 Qt 图形后端，例如 xcb 或 wayland；通常留空，由桌面环境决定。'},
};
for (const [harness,label] of Object.entries({codex:'Codex',claude:'Claude Code',agv:'Antigravity'})) {
  scalarDescriptions[`${harness}_api_key`]={label:`${label} API 密钥`,hint:'调用语言模型服务的密钥；留空使用已有登录，填写后使用此密钥。'};
  scalarDescriptions[`${harness}_base_url`]={label:`${label} 服务地址`,hint:harness==='agv'?'语言模型接口的基础地址，自定义连接需同时填写 API 密钥。':'语言模型接口的基础地址；仅填写 API 密钥时使用官方地址，均留空使用已有连接。'};
  scalarDescriptions[`${harness}_models`]={label:`${label} 可用模型列表`,hint:'逗号分隔的模型 ID 或 * 匹配规则，不带力度后缀；追加到默认规则，留空使用默认。'};
  if(harness!=='codex')scalarDescriptions[`${harness}_path`]={label:`${label} 执行文件路径`,hint:'CLI 可执行文件的位置；留空从系统 PATH 查找，相对路径以 skill 目录为准。'};
  scalarDescriptions[`${harness}_image_compact_threshold`]={label:`${label} 图片张数阈值`,hint:'请求中的图片数达到此值时，先整理视觉上下文以减少图片数量。单位：张；填正整数，留空不按张数触发。'};
  scalarDescriptions[`${harness}_request_compact_mib`]={label:`${label} 请求大小阈值`,hint:'整个请求体（含文字与图片）达到此大小时，先整理上下文。单位：MiB；填正整数，留空不按大小触发。'};
  if(harness!=='codex')scalarDescriptions[`${harness}_image_deduplicate`]={label:`${label} 重复图片去重`,hint:'移除内容及来源相同的重复图片，保留最新原图和全部文字记录。'};
}
scalarDescriptions.agv_api_key.hint='仅供 GenAI 或 OpenAI 兼容网关使用。切换到 Vertex ADC 时保留已填写的值。';
scalarDescriptions.agv_base_url.hint='仅供 GenAI 或 OpenAI 兼容网关使用，需同时填写 API 密钥。';

function scalarFields(defaults: Record<string,string>): Field[] {
  const result: Field[] = [];
  for (const harness of ['codex','claude','agv']) {
    for (const [suffix,label,type] of [['api_key','API 密钥','secret'],['base_url','服务地址','text'],['models','可用模型列表','text'],['path','CLI 路径','text']]) {
      if(harness==='codex'&&suffix==='path')continue;
      result.push({key:`${harness}_${suffix}`,label:`${harness} ${label}`,section:'connection',type,hint:suffix==='models'?'逗号分隔模型 ID；留空沿用已有范围':suffix==='api_key'?'留空复用已有登录；填入新值可替换本地密钥':undefined});
    }
  }
  const labels: Record<string,string> = {codex_home:'Codex 认证来源目录',openai_image_base_url:'GPT 生图服务地址',openai_image_api_key:'GPT 生图 API 密钥',google_image_base_url:'Nano 生图服务地址',google_image_api_key:'Nano 生图 API 密钥',google_image_protocol:'Nano 生图协议',image_compact_threshold:'Codex 图片数量预算（兼容键）',krita_max_instances:'本机 Krita 并发上限',update_check:'检查新版本'};
  const choices: Record<string,string[]> = {agv_protocol:['genai','openai','vertex'],google_image_protocol:['gemini','openai','vertex']};
  const connectionKeys = new Set(['agv_protocol', 'agv_slow_response_redirect', 'codex_repair_sse']);
  const optionLabels: Record<string, Record<string, string>> = {
    agv_protocol:{genai:'GenAI',openai:'OpenAI 兼容',vertex:'Vertex ADC'},
    google_image_protocol: {gemini:'Gemini API Key',openai:'OpenAI 兼容 API Key',vertex:'Vertex ADC'},
    video_provider:{volcengine:'火山官方',openrouter:'OpenRouter',minimax:'MiniMax 官方',openai:'OpenAI 兼容（含 LiteLLM）'},
  };
  Object.assign(labels,{video_base_url:'视频服务地址',video_api_key:'视频服务 API 密钥',nine_axis_view_video_model:'头部九轴参考视频模型'});
  choices.video_provider=[...videoProviders];
  for (const key of Object.keys(defaults)) {
    if(key==='codex_path'||key==='layering_codex_path')continue;
    if (result.some(f=>f.key===key)||isModelSlotKey(key)||key.endsWith('_image_model')||key==='image_model') continue;
    const boolean = /deduplicate$|codex_repair_sse$|slow_response_redirect$|update_check$/.test(key);
    const type = key==='nine_axis_view_video_model'?'video':secretKey(key)?'secret':choices[key]?'select':boolean?'boolean':/compact_threshold$|compact_mib$|_max_instances$/.test(key)?'number':'text';
    const video=videoFields.includes(key);
    result.push({ key,label:labels[key]??key.replaceAll('_',' '), section:video?(key==='nine_axis_view_video_model'?'video':'video-api'):connectionKeys.has(key)?'connection':key.includes('compact')||key.includes('deduplicate')?'budget':key.includes('_image_')?'image-api':'advanced',type,options:choices[key],...(optionLabels[key]?{optionLabels:optionLabels[key]}:{}),...(key==='video_api_key'?{hint:'填写视频服务的 API 密钥'}:{}) });
  }
  for(const [key,label] of Object.entries({DISPLAY:'Linux 显示入口 DISPLAY',WAYLAND_DISPLAY:'Wayland 显示入口',QT_QPA_PLATFORM:'Qt 显示方式'})) if(!result.some(field=>field.key===key))result.push({key,label,section:'advanced',type:'text'});
  for (const field of result) {
    field.fallback = field.type === 'secret' ? undefined : defaults[field.key];
    Object.assign(field,scalarDescriptions[field.key]);
  }
  return [...result.filter(field=>!videoFields.includes(field.key)),...videoFields.flatMap(key=>result.filter(field=>field.key===key))];
}

// Preserve untouched bytes, including comments, unknown keys, multiline values and CRLF.
function records(text: string) {
  const lines = text.match(/[^\n]*(?:\n|$)/g)?.filter(Boolean)??[];
  const result: {key?:string;text:string}[]=[];
  for(let i=0;i<lines.length;i++) {
    let value=lines[i]; const match=value.match(/^\s*(?:export\s+)?([\w]+)\s*=\s*([\s\S]*)$/);
    if(match) { const quote=match[2][0]; if(['"',"'",'`'].includes(quote)) {let tail=match[2].slice(1); while(!tail.includes(quote)&&i+1<lines.length) {const next=lines[++i];value+=next;tail+=next;}} }
    result.push({key:match?.[1],text:value});
  }
  return result;
}
function quoted(value: string) {
  if(!value) return '';
  for(const candidate of [value,`'${value}'`,`"${value}"`,`\`${value}\``]) {
    try {if(envValues(`VALUE=${candidate}`).VALUE===value) return candidate;} catch { /* Try another quote. */ }
  }
  throw new Error('该值包含不支持的引号组合，请在本机编辑此项。');
}
export function patchEnvironment(text: string, changes: Record<string,string>) {
  const eol=text.includes('\r\n')?'\r\n':'\n', emitted=new Set<string>();
  let result=records(text).map(record=> {
    if(!record.key||!Object.hasOwn(changes,record.key)) return record.text;
    if(emitted.has(record.key)) return '';
    emitted.add(record.key);
    const ending=record.text.endsWith('\n')?eol:'';
    const assigned=record.text.replace(/^\s*(?:export\s+)?\w+\s*=\s*/, '');
    const mark=assigned[0];
    const tail=['"',"'",'`'].includes(mark)?assigned.slice(assigned.indexOf(mark,1)+1):assigned;
    const comment=tail.includes('#')?' '+tail.slice(tail.indexOf('#')).replace(/[\r\n]+$/,''):'';
    return `${record.key}=${quoted(changes[record.key])}${comment}${ending}`;
  }).join('');
  for(const [key,value] of Object.entries(changes)) if(!emitted.has(key)) {if(result&&!result.endsWith('\n'))result+=eol;result+=`${key}=${quoted(value)}${eol}`;}
  return result;
}
function redactedPreview(text: string) {
  return Object.entries(envValues(text)).map(([key,value])=>`${key}=${secretKey(key)&&value?'[已隐藏]':quoted(value)}`).join('\n');
}

// Probe executable versions only. Never install CLIs or contact a model.
export async function probeEnvironmentCli(harness: Harness, env: NodeJS.ProcessEnv, directory: string) {
  if (harness === 'codex') return {available:true,detail:'使用固定版本的官方 Codex，启动任务时校验版本',path:''};
  const explicit=env[`${harness}_path`]?.trim();
  let path: string;
  try {
    path = await cliExecutable({ cliPaths: { [harness]: explicit ? resolve(directory, explicit) : undefined }, env: { PATH: env.PATH ?? '' } }, harness);
  } catch (error) {
    return {available:false,detail:(error as Error).message,path:explicit||''};
  }
  // Batch launchers are located here and version-checked at workflow startup.
  if(process.platform==='win32'&&/\.(cmd|bat)$/i.test(path)) return {available:true,detail:'已找到 CLI 入口，启动任务时检查版本',path};
  const result=await promisify(execFile)(path,['--version'],{env,timeout:3500,maxBuffer:16000}).catch(()=>undefined);
  if(result&&/\d+\.\d+/.test(result.stdout+result.stderr)) return {available:true,detail:(result.stdout||result.stderr).trim().split('\n')[0],path};
  return {available:false,detail:'CLI 版本检查失败，请在终端确认该入口可用',path};
}
export function createEnvironmentConfig({directory=workflowsDirectory, env=process.env, probe=probeEnvironmentCli, authentication=nativeAuthentication}:{directory?:string;env?:NodeJS.ProcessEnv;probe?:typeof probeEnvironmentCli;authentication?:typeof nativeAuthentication}={}) {
  const file=join(directory,'.env');
  async function source() {try {const info=await lstat(file);if(!info.isFile())throw new Error('.env 需要是当前 skill 内的普通文件');return {text:await readFile(file,'utf8'),exists:true};}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {text:'',exists:false};throw error;}}
  function schema() {
    const defaults = readDefaultConfiguration(directory);
    const modelSlotDefaults=resolveModelDefaults(defaults), imageDefaults=resolveImageDefaults(defaults);
    const imageFields = new Map<string, Field>();
    for (const step of imageSteps()) {
      const key = imageModelKey(step), standard = key === 'part_standardize_image_model';
      imageFields.set(key, { key, label: standard ? images.part_standardize : images[step] ?? step, section: 'image',
        type: 'image', fallback: defaults[key] ?? '',
        ...(standard ? { hint: '多视图融合、姿态调整和去背景共用；留空继承默认生图模型。' } : {}),
        ...(isPartOutlineImageStep(step) ? { hint: '留空继承默认生图模型。codex-native 要求 Codex + GPT 走 ChatGPT 订阅，agy-native 要求 Antigravity + Gemini 走订阅；API 版 Nano Banana 3 支持 Vertex ADC。' } : {}) });
    }
    return {defaults,fields:[...Object.entries(modelSlotDefaults).map(([slot,fallback])=>({key:modelSlotKey(slot as ModelSlot),label:roles[slot],section:'llm',type:'model',fallback,...(slot==='body_nine_axis_xyz'?{hint:'转身、胸肩俯仰与侧倾共用同一模型配置'}:{})})),{key:defaultImageModelKey,label:'默认生图模型',section:'image',type:'image',fallback:imageDefaults.model},...imageFields.values(),...scalarFields(defaults)] as Field[]};
  }
  async function describe(text:string,exists:boolean,revision:string) {
    const {fields,defaults}=schema(),sources=configurationSources(envValues(text),env),values=sources.file,issues:string[]=[];
    const fieldIssues = new Map<string, string>();
    let settings:WorkflowEnvironment|undefined;
    try { settings=parseWorkflowEnvironment(text,env,directory); }catch(error) { issues.push((error as Error).message); }
    const cli=Object.fromEntries(await Promise.all((['codex','claude','agv'] as const).map(async h=>[h,await probe(h,settings?.env??sources.effective,directory)])));
    const connections=Object.fromEntries(await Promise.all((['codex','claude','agv'] as const).map(async harness=>{
      const provider=settings?.providers?.[harness];
      if(!provider || provider.issue)return [harness,{mode:'invalid',configured:false}];
      if(provider.connection==='vertex-adc')return [harness,{mode:'adc',configured:true}];
      if(provider.apiKey) {
        const sourceKey=provider.sources.apiKey!;
        const source=sources.select([sourceKey])?.source ?? 'default';
        return [harness,{mode:'api',configured:true,source,sourceKey}];
      }
      const auth=await authentication(harness,settings!.env??sources.effective);
      const source=auth.sourceKey ? sources.select([auth.sourceKey])?.source ?? 'cli' : 'cli';
      return [harness,{mode:auth.kind==='api'?'cli-api':auth.kind==='unknown'?'cli':auth.kind,login:auth.kind,configured:auth.configured,source,sourceKey:auth.sourceKey}];
    })));
    const effective:Record<string,string>={},selectedSources:Record<string,string|undefined>={};
    const openai = openAIImageConnection(sources);
    selectedSources.openai_image_base_url = openai.baseUrl?.key;
    selectedSources.openai_image_api_key = openai.apiKey?.key;
    selectedSources.codex_home = sources.select(['codex_home', 'CODEX_HOME'])?.key;
    if(settings) {
      try { validateAgvBudget(settings.env, !!settings.agvAdc); }
      catch (error) {
        const issue = (error as Error).message;
        issues.push(issue);
        for (const key of ['agv_request_compact_mib','agv_image_compact_threshold','agv_image_deduplicate']) {
          if (settings.env[key] && settings.env[key] !== 'false') fieldIssues.set(key, issue);
        }
      }
      for(const [step,slot] of Object.entries(stepModelSlots)) {
        const m=settings.stepModels[step as AgentStep],key=modelSlotKey(slot);effective[key]=`${m.model}-${m.effort}`;
        selectedSources[key]=configuredModel(sources,slot)?.key;
      }
      const globalImage = configuredDefaultImage(sources, defaults.image_model);
      effective[defaultImageModelKey] = globalImage?.value ?? defaults[defaultImageModelKey];
      selectedSources[defaultImageModelKey] = globalImage?.key;
      for(const step of imageSteps()) {
        const key=imageModelKey(step);
        effective[key]=settings.stepImages[step]??'';
        selectedSources[key]=sources.select([key])?.key ?? selectedSources[defaultImageModelKey];
      }
      for (const step of imageSteps()) {
        const agent = settings.stepModels[step];
        try { validateImageSelection(settings, step, agent, connections[agent.harness].login); }
        catch (error) {
          const issue = (error as Error).message;
          issues.push(issue);
          fieldIssues.set(imageModelKey(step), issue);
          if (settings.stepImages[step] === 'codex-native' || settings.stepImages[step] === 'agy-native') {
            const role = modelSlotKey(stepModelSlots[step]);
            fieldIssues.set(role, [fieldIssues.get(role), issue].filter(Boolean).join(' '));
          }
        }
      }
      for (const [harness, provider] of Object.entries(settings.providers ?? {})) {
        if (!provider.issue) continue;
        issues.push(provider.issue);
        const field = provider.connection === 'vertex-adc' ? 'protocol' : provider.apiKey ? 'base_url' : 'api_key';
        fieldIssues.set(`${harness}_${field}`, provider.issue);
      }
      for (const slot of modelSlots) {
        const step = (Object.keys(stepModelSlots) as AgentStep[]).find(s => stepModelSlots[s] === slot)!;
        const model = settings.stepModels[step];
        try {
          validateProviderModel(settings.providers, model, roles[slot]);
          if (!cli[model.harness].available) throw new Error(cli[model.harness].detail);
        } catch (error) {
          const issue = (error as Error).message;
          issues.push(issue);
          const key = modelSlotKey(slot);
          fieldIssues.set(key, [fieldIssues.get(key), issue].filter(Boolean).join(' '));
        }
      }
    }
    const modelIds=new Set([...Object.keys(modelHarnesses),...Object.values(settings?.providers??{}).flatMap(provider=>(provider.models??[]).filter(model=>!model.includes('*'))),...Object.values(settings?.stepModels??{}).map(selection=>selection.model)]);
    const models=[...modelIds].flatMap(id=>{try{const harness=modelHarness(id,settings?.providers);return [{id,harness,efforts:modelReasoningEfforts(id,harness),...cli[harness],allowed:!settings?.providers?.[harness].models||settings.providers[harness].models!.some(pattern=>modelPatternMatches(id,pattern))}];}catch{return [];}});
    return {path:file,exists,revision,preview:redactedPreview(text),issues:[...new Set(issues)],cli,connections,
      models,imageModels:[...new Set([...Object.keys(imageModelProviders),...Object.values(settings?.imageRules??{}).flat().filter(rule=>!rule.includes('*')),...Object.values(settings?.stepImages??{})])],videoModels,efforts:reasoningEfforts,
      fields:fields.map(field=> {
        const match=field.key.match(/^(codex|claude|agv)_(api_key|base_url|models|protocol)$/);
        const provider=match?settings?.providers?.[match[1] as Harness]:undefined;
        const property=match?.[2]==='api_key'?'apiKey':match?.[2]==='base_url'?'baseUrl':match?.[2];
        let sourceKey=provider&&property?provider.sources[property as keyof typeof provider.sources]:Object.hasOwn(selectedSources,field.key)?selectedSources[field.key]:field.key;
        const selected = sources.select([sourceKey ?? field.key]);
        sourceKey ??= selected?.key;
        let source: string = selected?.source ?? 'default';
        const imageRules=field.key==='openai_image_models'?settings?.imageRules?.openai:field.key==='google_image_models'?settings?.imageRules?.google:undefined;
        const providerValue=imageRules??(provider&&property?(provider as unknown as Record<string,unknown>)[property]:undefined);
        const connection=match?connections[match[1]]:undefined;
        const inheritedCredential=!!(match?.[2]==='api_key'&&!providerValue&&connection&&['account','cli-api','cli'].includes(connection.mode));
        if(source==='default'&&match&&connection&&['account','cli-api','cli'].includes(connection.mode)) {
          if(match[2]==='api_key'){source=connection.source;sourceKey=connection.sourceKey;}
          if(match[2]==='base_url')source='cli';
        }
        const effectiveConfigured=inheritedCredential?!!connection?.configured:typeof providerValue==='string'?!!providerValue.trim():!!selected || !!defaults[field.key]?.trim();
        const secret = field.type === 'secret';
        const resolved = Array.isArray(providerValue) ? providerValue.join(',') : typeof providerValue === 'string' ? providerValue : undefined;
        return {
          ...field, issue: fieldIssues.get(field.key), secret, value: secret ? '' : values[field.key] ?? '', configured: !!values[field.key], effectiveConfigured,
          effective: secret ? undefined : effective[field.key] ?? resolved ?? selected?.value ?? field.fallback ?? '',
          source, sourceKey, overridden: source === 'environment', connectionMode: connection?.mode,
        };
      }),
      providers:settings?.providers&&Object.fromEntries(Object.entries(settings.providers).map(([h,p])=>[h,{...p,apiKey:undefined,configured:!!p.apiKey}])),
    };
  }
  function changes(raw:unknown,fields:Field[]) {
    if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length>150)throw new Error('请提交需要修改的配置字段');
    const allowed=new Map(fields.map(f=>[f.key,f])); const result:Record<string,string>={};
    for(const [key,value] of Object.entries(raw)) {
      if(!allowed.has(key)||typeof value!=='string'||value.length>8192||/[\0\r\n]/.test(value))throw new Error(`配置字段无效：${key}`);
      const field=allowed.get(key)!;
      if(value&&field.type==='model'&&!reasoningEfforts.some(e=>value.endsWith('-'+e)&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value.slice(0,-e.length-1))))throw new Error(`${field.label} 需要填写模型 ID 并选择思考力度`);
      if(key.endsWith('_models'))parseModelPatterns(value,key);
      if(value&&field.options&&!field.options.includes(value))throw new Error(`${field.label} 的选项无效`);
      if(value&&field.type==='boolean'&&!['true','false'].includes(value))throw new Error(`${field.label} 需要选择开启或关闭`);
      result[key]=value;
    }
    return result;
  }
  async function draft(value:{revision?:unknown;changes?:unknown}) {
    const current=await source(), revision=digest(current.text,current.exists);
    if(value.revision!==revision)throw new EnvironmentConflict('配置已被其他窗口或编辑器更新，请重新读取后再保存。');
    const {fields}=schema(), edits=changes(value.changes,fields);
    const text=patchEnvironment(current.text,edits);
    // Validate with the worker resolver, without modifying the live file.
    parseWorkflowEnvironment(text,env,directory);
    const report=await describe(text,current.exists || !!text,revision);
    return {current,revision,text,report};
  }
  return {
    async read() {const current=await source();return describe(current.text,current.exists,digest(current.text,current.exists));},
    async preview(value:{revision?:unknown;changes?:unknown}) {return (await draft(value)).report;},
    async save(value:{revision?:unknown;changes?:unknown}) {
      const previous=queues.get(file)??Promise.resolve();
      const operation=previous.catch(()=>{}).then(async()=>{
        const next=await draft(value), current=await source();
        if(digest(current.text,current.exists)!==next.revision)throw new EnvironmentConflict('配置已更新，请重新读取后再保存。');
        if(next.text===current.text)return next.report;
        const temporary=`${file}.${randomUUID()}.tmp`;
        try {await writeFile(temporary,next.text,{mode:0o600,flag:'wx'});await rename(temporary,file);}finally{await rm(temporary,{force:true});}
        return describe(next.text,true,digest(next.text,true));
      });
      queues.set(file,operation);
      try{return await operation;}finally{if(queues.get(file)===operation)queues.delete(file);}
    },
  };
}
