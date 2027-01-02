import { bindLanguage, bindLabel, setText, translateElements, languagePicker, escapeHtml as esc, t, tHtml } from './i18n.js';
import { facialStepPreviews, processFileList } from './process-files.js';
import { workflowView, groupLayers, groupArtifacts,
 groupSummary, groupPreviewArtifacts, groupStageNodes, replacementGroupDraft, publishedSvg,
 displayStatus, statusNames, statusLabel, workflowSectionHasProducts } from './progress.js';
import { selectedTask, rememberTask } from './task-selection.js';
import { renderReport } from './report-markdown.js';
import { morph } from './dom-morph.js';
import { loadVideoCovers, videoCover } from './video-preview.js';
import { createEnvEditor } from './env-editor.js';
import { createSettings } from './settings-dialog.js';
import { RigPreview } from './rig-preview.js';
import { nineAxisStepCard } from './nine-axis-flow.js';
import { unitProgress } from './unit-progress.js';
import { flowStepHeading, flowStepList } from './flow-step-ui.js';
import { partFiles, groupStepId, stepNeedsRecovery, defaultTaskEnd } from './step-paths.js';
import { openCubismExport } from './cubism-export-dialog.js';
import { headVisibilityButtons } from './studio/head-visibility.js';
const rigPanels = {
 6: { name:'head', preview:new RigPreview('nine-axis') },
 7: { name:'body', preview:new RigPreview('body-nine-axis') },
 8: { name:'facial', preview:new RigPreview('facial-rig') },
};
function updateRigPanels() {
 for(const {name,preview} of Object.values(rigPanels))void preview.update(document.querySelector(`[data-${name}-preview]`),data.directory);
}

const icons = {
 layers:'<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
 folder:'<path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3Z"/>',
 plus:'<path d="M12 5v14M5 12h14"/>', check:'<path d="m5 12 4 4L19 6"/>', chevron:'<path d="m9 5 7 7-7 7"/>', down:'<path d="m5 9 7 7 7-7"/>',
 play:'<path d="m8 4 12 8-12 8V4Z"/>', stop:'<rect x="6" y="6" width="12" height="12" rx="2"/>', clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',
 image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
 file:'<path d="M13 3H5v18h14V9l-6-6Z"/><path d="M13 3v6h6M8 13h8M8 17h5"/>',
 code:'<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16"/>',
 branch:'<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10M18 7v2a5 5 0 0 1-5 5H6"/>',
 search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
 close:'<path d="m6 6 12 12M6 18 18 6"/>',
 expand:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
 eye:'<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
 upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
 history:'<path d="M3 3v6h6M4 8a9 9 0 1 1-1 7M12 7v5l4 2"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-11v1"/>',
 settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
 copy:'<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
 };
const icon = (name, cls='') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.file}</svg>`;
// Keep the full error available for reading and copying.
const errorBox = (message, cls='', copy=t('workbench.copyError')) => `<div class="error-box ${cls}"><p class="status-error" title="${esc(message)}">${esc(message)}</p><button class="icon-button" data-copy-error="${esc(message)}" title="${esc(copy)}" aria-label="${esc(copy)}">${icon('copy')}</button></div>`;
// The error a 限流等待 call will retry after, verbatim as in workflow.log, on one copyable line.
const waitBox = message => message ? errorBox(message, 'wait-box', t('workbench.copySource')) : '';
async function get(path) { const response = await fetch(path); const value = await response.json(); if(!response.ok) throw new Error(value.error); return value; }
translateElements();
const initial = await get('./api/tasks');
const workflow = () => workflowView(initial.modelSections, initial.sections);
const initialView = workflow();
const {stages: stageDefinitions, mergeStages, liveRoute, workflowSectionVisible} = initialView;
let {stepTemplates, stepArtifacts} = initialView;
const stages = stageDefinitions.map(stage => ({
 ...stage,
 get name() { return t('stage.' + stage.id, { defaultValue: stage.name }); },
}));
let tasks = initial.tasks, data = { files:[], sections:[] }, sectionSteps = structuredClone(stepTemplates);
const state = {
 page:new URLSearchParams(location.search).get('page')||'project', name:selectedTask(initial.directory,tasks,new URLSearchParams(location.search).get('name')), loading:true,
 stage:0, selectedStep:'preparation', inspect:false, compare:false, asset:null, zoom:null, autoHeight:true, canvasLeft:0, canvasTop:0, lane:0, mergeShift:0,
 directory:initial.directory, ref:new URLSearchParams(location.search).get('ref')||'worktree', file:new URLSearchParams(location.search).get('file')||'', diff:false, configFilter:'', configFolders:new Map(), uploaded:null, configMode:new URLSearchParams(location.search).get('file')?'files':'env',
 collapsedSections:new Set(), collapsedSteps:new Set(),
 details:new Map(),
};
const runnableStages=initial.sections.map(id=>stages.find(stage=>stage.id===id)).filter(Boolean);
const routeIndex=id=>runnableStages.findIndex(stage=>stage.id===id);
const visibleStage=index=>{
 const section=data.sections[index];
 const id=stages[index].id;
 if(id.startsWith('clothing-'))return archivedFiles.has('clothing.kra')||workflowSectionVisible(id,data.run,data.clothingRequired===true);
 const observed=!!section?.status&&!['pending','skipped'].includes(section.status)
  ||workflowSectionHasProducts(id,archivedFiles,data.fileVersions);
 return workflowSectionVisible(id,data.run,observed);
};
// After the character preparation the character and clothing lanes run side by side; both merge into the assembly.
const flowLanes = [{key:'task.character',stages:[0,1]}, {key:'task.clothing',stages:[2,3]}];
const [assemblyStage, shadowStage, lightingStage, ...modelStages] = mergeStages;
const laneOf = index => flowLanes.findIndex(lane=>lane.stages.includes(index));
const currentArtwork = {
 'raster-layering':'base-character.kra',
 'clothing-raster-layering':'clothing.kra',
 'character-assembly':'character.kra',
};
const assetVersion = (item,index,stepId) => item.sharedPreview ? undefined : data.sections[index]?.versions?.[stepId]?.[item.path];
async function post(path, value) {
 const response = await fetch('./api/'+path, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dir:state.directory,...value})});
 const result = await response.json(); if(!response.ok)throw Object.assign(new Error(result.error),{krita:result.krita}); return result;
}
// Creating a task, start, continue, resume and retry refuse an unusable Krita before changing
// anything; the global settings open, and the action runs again once they are saved.
const settings=createSettings({get,post,esc,icon,onSaved:async()=>{await refreshTask(true);if(state.page==='config'&&state.configMode==='files')await loadConfig();render();}});
const requestedStage = Number(new URLSearchParams(location.search).get('stage') ?? 0);
function defaultStep(index) {
 return index===0||index===2?'layers':sectionSteps[index]?.[0]?.id||'step01';
}
if (Number.isInteger(requestedStage) && requestedStage >= 0 && requestedStage < stages.length) {
 state.stage = requestedStage;
 state.selectedStep = requestedStage>=6?defaultStep(requestedStage):requestedStage===0||requestedStage===2?'layers':requestedStage>=4?'step01':'step02';
}
const taskParams = () => new URLSearchParams({name:state.name,dir:state.directory});
const artifact = (path, thumbnail=false, execution) => './artifact?'+new URLSearchParams({name:state.name,dir:state.directory,path,...(execution?{execution}:{}),v:execution||data.fileVersions?.[path]||'',...(/\.kra$/i.test(path)?{preview:'kra',...(thumbnail?{fit:'content'}:{})}:thumbnail&&/\.svg$/i.test(path)?{preview:'content'}:{})});
function flat(nodes) { return nodes.flatMap(node=>[node,...flat(node.groups||[])]); }
function toast(message) { const el=document.querySelector('#toast'); el.textContent=message; el.classList.add('visible'); clearTimeout(toast.timer); toast.timer=setTimeout(()=>el.classList.remove('visible'),4000); }

// Release version and the newest tag on GitHub; the notice only links to the release page.
let appVersion=null;
const dismissedKey='astra-layering:dismissed-update';
function dismissedUpdate(){try{return localStorage.getItem(dismissedKey);}catch{return null;}}
function versionBadge() {
 if(!appVersion)return '';
 const update=appVersion.updateAvailable&&dismissedUpdate()!==appVersion.latest;
 return `<span class="app-version" title="${appVersion.source==='git'?tHtml('workbench.gitVersion'):tHtml('workbench.packageVersion')}">${esc(appVersion.label)}</span>${update?`<span class="update-notice"><a href="${esc(appVersion.releaseUrl)}" target="_blank" rel="noopener">${tHtml('nav.update',{version:appVersion.latest})}</a><button class="icon-button" data-action="dismiss-update" aria-label="${tHtml('nav.dismiss')}">${icon('close')}</button></span>`:''}`;
}

function header() {
 const archive=data.run?.archive;
 return `<header class="app-header"><a class="brand" aria-label="AstraLayering" href="./"><img class="brand-mark" src="./swallow.svg" alt=""><span>Astra<span class="brand-light">Layering</span></span></a><span class="version-slot">${versionBadge()}</span>
 <nav class="global-tabs" aria-label="${tHtml('nav.pages')}"><button data-page="project" class="${state.page==='project'||archive&&state.page==='preview'?'active':''}">${icon('branch')}${archive?tHtml('nav.archive'):tHtml('nav.tasks')}</button>${archive?'':`<button data-page="preview" class="${state.page==='preview'?'active':''}">${icon('layers')}${tHtml('nav.preview')}</button>`}<button data-page="config" class="${state.page==='config'?'active':''}">${icon('code')}${tHtml('nav.config')}</button></nav>
 <a class="button" href="./studio?${new URLSearchParams({project:state.name})}">${icon('eye')}${tHtml('nav.studio')}</a><button class="button" data-action="settings" title="${tHtml('nav.settingsHint')}">${icon('settings')}${tHtml('nav.settings')}</button>${languagePicker()}<span class="demo-badge">${archive||data.modelReadOnly?tHtml('nav.readonly'):tHtml('nav.sync')}</span></header>`;
}
// Why a failed lane stopped, unless one of its steps already says so (a step keeps a shortened copy).
function laneFailure(section){
 const reason=String(section?.summary||'').trim();
 return reason&&!Object.values(section.messages||{}).some(message=>String(message).includes(reason))?reason:'';
}
const taskStatusNames = status => t('taskStatus.' + status, { defaultValue: status });
function pageHeading() {
 return `<div class="page-heading"><div class="task-heading"><select id="task-select" aria-label="${tHtml('task.select')}"><option value="" ${!state.name?'selected':''}>${tHtml('task.select')}</option>${tasks.map(task=>`<option value="${esc(task.name)}" ${task.name===state.name?'selected':''}>${esc(task.displayName||task.name)} · ${esc(taskStatusNames(task.status))}</option>`).join('')}</select></div><div class="heading-actions"><button class="button" data-action="new">${icon('plus')}${tHtml('task.new')}</button>${state.name?`${!data.run?.archive&&!data.modelReadOnly&&!data.runnerAlive&&!data.lockHeld?`<button class="button" data-action="run-options">${tHtml('task.options')}</button>`:''}<button class="button" data-action="files">${icon('folder')}${tHtml('task.files')}</button>${stepToolbar()}`:''}</div></div>`;
}
let archivedFiles = new Set();
const assetLookup = new Map();
const groupViews = {0:{selected:'',depth:-1,search:'',expanded:new Set()},2:{selected:'',depth:-1,search:'',expanded:new Set()}};
// Expanded and collapsed sections survive a page reload (per browser tab).
const viewKey='astra-layering-view';
function saveView() {
 try{sessionStorage.setItem(viewKey,JSON.stringify({details:[...state.details],sections:[...state.collapsedSections],steps:[...state.collapsedSteps],notice:state.noticeStatus,
  groups:Object.fromEntries(Object.entries(groupViews).map(([index,view])=>[index,{...view,expanded:[...view.expanded]}]))}));}catch{}
}
try{
 const saved=JSON.parse(sessionStorage.getItem(viewKey)||'null');
 if(saved){
  state.details=new Map(saved.details);state.collapsedSections=new Set(saved.sections);state.collapsedSteps=new Set(saved.steps);state.noticeStatus=saved.notice;
  for(const [index,view] of Object.entries(saved.groups||{}))if(groupViews[index])Object.assign(groupViews[index],{...view,expanded:new Set(view.expanded)});
 }
}catch{}
const sectionTree = index => data.sections?.[index]?.groups||[];
const available = items => (items||[]).flatMap(item=> {
 if(archivedFiles.has(item.path))return [item];
 if(item.path.startsWith('normal-depth/step01_normal-depth/')) {
  const path=item.path.replace(/^normal-depth\//,'shadow/');
  if(archivedFiles.has(path))return [{...item,path}];
 }
 if(/(?:simplified|base)-subject\.png$/.test(item.path)) {
  const path = data.files.find(path=>path.replace(/\.(jpg|jpeg|webp)$/i,'.png')===item.path);
  if(path)return [{...item,path}];
 }
 return [];
});
function applySnapshot(next) {
 data=next; archivedFiles=new Set(data.files); assetLookup.clear();
 data.sections=stages.map(stage=>next.sections.find(section=>section.id===stage.id)||{id:stage.id,states:{},messages:{},steps:[]});
 if(!visibleStage(state.stage)) {
  state.stage=0;state.selectedStep=defaultStep(0);state.asset=null;state.inspect=false;
  if(state.page==='preview')updateViewURL();
 }
 if(state.asset?.sharedPreview&&!archivedFiles.has(state.asset.path)){state.asset=null;state.inspect=false;}
 if(state.asset?.kind==='file'&&/\.md(?:\.tmp)?$/.test(state.asset.path)&&!archivedFiles.has(state.asset.path)) {
  const published=state.asset.path.replace(/\.tmp$/,'');
  if(archivedFiles.has(published))state.asset={...state.asset,path:published};
 }
 if(state.asset?.path.endsWith('.draft.svg')&&!archivedFiles.has(state.asset.path)) {
  const replacement=groupViews[state.stage]?replacementGroupDraft(state.asset.path,stages[state.stage].id,sectionTree(state.stage),archivedFiles,data.fileVersions):undefined;
  const nextImage=replacement===undefined?publishedSvg(state.asset.path,archivedFiles):replacement;
  if(nextImage===null)state.asset=null;
  else if(nextImage)state.asset={...state.asset,...nextImage};
 }
 if(state.asset)state.asset.execution=assetVersion(state.asset,state.stage,state.selectedStep);
 refreshStepLabels();
 for(const index of [0,2]) {
  const roots=sectionTree(index),view=groupViews[index];
  if(!flat(roots).some(node=>node.id===view.selected)){view.selected=roots[0]?.id||'';view.expanded=new Set(roots[0]?[roots[0].id]:[]);}
 }
}
function refreshStepLabels() {
 sectionSteps=structuredClone(stepTemplates);
 if(state.stage===7&&!sectionSteps[7].some(step=>step.id===state.selectedStep))state.selectedStep=defaultStep(7);
 if(state.stage===6&&state.selectedStep==='step02_angles/model')state.selectedStep='step02_angles';
 if(state.stage===6&&!sectionSteps[6].some(step=>step.id===state.selectedStep||step.children.some(child=>child.id===state.selectedStep||child.children.some(group=>group.id===state.selectedStep))))state.selectedStep=defaultStep(6);
 if(data.clothingSkipReason) {
  sectionSteps[4][0].title=t('workbench.useCharacter');
  sectionSteps[4][0].note=t('workbench.reuse')+data.clothingSkipReason+t('common.period');
 }
 for(const [index,stage] of stages.entries()) {
  const fallback=data.run?.archive?'unrecorded':'pending';
  stage.status=data.sections[index]?.status||fallback;
  if(data.run?.archive&&stage.status==='pending')stage.status=fallback;
  const mark=steps=>steps.forEach(step=>{
   step.status=data.sections[index]?.states[step.id]||fallback;
   if(index===0&&step.id==='standard')step.note=data.run?.standard===true?t('workbench.standardOn'):data.run?.standard===false?t('workbench.standardOff'):t('workbench.unknown');
   mark(step.children);
  });
  mark(sectionSteps[index]);
 }
}
let refreshVersion=0, lastSnapshot='', refreshInFlight=null;
async function refreshTask(force=false) {
 // A slow snapshot must finish before polling asks for another one. Explicit
 // selections still supersede it, and only the latest selection can publish.
 if(!force&&refreshInFlight)return;
 const version=++refreshVersion;
 const pending=readTaskSnapshot(version,force);
 refreshInFlight=pending;
 try{await pending;}
 catch(error){
  if(version!==refreshVersion)return;
  if(state.loading){state.loading=false;state.loadError=error.message;render();}
  throw error;
 }finally{if(refreshInFlight===pending)refreshInFlight=null;}
}
async function readTaskSnapshot(version,force) {
 const listing=await get('./api/tasks');
 if(version!==refreshVersion)return;
 if(listing.directory!==state.directory){state.directory=listing.directory;state.name='';state.inspect=false;state.asset=null;state.loading=true;applySnapshot({files:[],sections:[]});render();force=true;}
 tasks=listing.tasks;
 if(!tasks.some(task=>task.name===state.name))state.name=selectedTask(state.directory,tasks);
 rememberTask(state.directory,state.name);
 const next=state.name?await get('./api/task?'+taskParams()):{files:[],sections:[]};
 if(version!==refreshVersion)return;
 const fingerprint=JSON.stringify({next,tasks});
 // Interaction may defer artifact redraws, but must never hide a stopped runner.
 const executionState=value=>JSON.stringify([value.status,value.runnerAlive,value.lockHeld,value.run?.live,value.run?.normalDepth,value.run?.clothingMode,value.clothingSkipReason,value.clothingRequired,value.subjectSelection,value.run?.from,value.run?.to,(value.sections||[]).map(section=>[section.id,section.status,section.states,section.krita])]);
 const executionChanged=executionState(next)!==executionState(data);
 const focused=document.activeElement;
 const treeControl=focused?.dataset?.treeSearch!==undefined?'data-tree-search':focused?.dataset?.treeDepth!==undefined?'data-tree-depth':null;
 if(!force&&!executionChanged&&(document.querySelector('dialog[open]')||(!treeControl&&focused?.id!=='task-select'&&focused?.matches('input,select'))||document.querySelector('.panning,.selecting')))return;
 const focus=treeControl?{selector:`[${treeControl}="${focused.getAttribute(treeControl)}"]`,start:focused.selectionStart,end:focused.selectionEnd}:null;
 if(fingerprint!==lastSnapshot||force||state.loading||state.loadError){
  const selected=state.asset;
  const execution=next.sections[state.stage]?.versions?.[state.selectedStep]?.[selected?.path];
  if(selected?.kind==='file'&&(selected.execution!==execution||!execution&&next.fileVersions?.[selected.path]!==data.fileVersions?.[selected.path])) {
   const published=selected.path.replace(/\.md\.tmp$/,'.md');
   const path=next.files.includes(published)&&!next.files.includes(selected.path)?published:selected.path;
   const response=await fetch(artifact(path,false,execution));
   const text=response.ok?await response.text():t('workbench.unavailable');
   if(version!==refreshVersion)return;
   if(state.asset===selected)selected.text=text;
  }
  lastSnapshot=fingerprint;state.loading=false;state.loadError=null;applySnapshot(next);if(document.querySelector('.app-header')&&(state.page!=='config'||force)){
   render();
   if(focus){const input=document.querySelector(focus.selector);input?.focus({preventScroll:true});if(focus.start!=null)input?.setSelectionRange(focus.start,focus.end);}
  }
 }
 updateRigPanels();
}
function taskLoading() {
 return `${pageHeading()}<div class="run-notice ${state.loadError?'error':''}" role="status">${icon(state.loadError?'info':'clock')}<span>${state.loadError?tHtml('workbench.readError', { value: state.loadError }):tHtml('workbench.loading', { value: state.name })}</span></div>`;
}
function artifacts(items, index, stepId, className='') {
 const list=available(items);
 if(!list.length)return '';
 const view=original=>{
  const item={...original,execution:assetVersion(original,index,stepId)};
  if(item.path.endsWith('.kra')&&item.kind!=='image')return `<a class="artifact-file" href="${artifact(item.path,false,item.execution).replace('&preview=kra','')}" target="_blank" rel="noopener">${icon('layers')}${esc(item.label)} ${icon('arrow')}</a>`;
  const key=item.sharedPreview?'current:'+item.path:item.execution?item.execution+'/'+item.path:item.path;
  assetLookup.set(key,item);
  if (state.asset && !state.asset.fromFiles && state.asset.path === item.path &&
      state.stage === index && state.selectedStep === stepId) state.asset.label = item.label;
  if(item.kind==='video'){
   const url=artifact(item.path,false,item.execution),cover=videoCover(url);
   return `<figure class="artifact-video"><button class="video-cover" data-asset="${esc(key)}" data-asset-stage="${index}" data-asset-step="${stepId}" aria-label="${tHtml('workbench.play', { label: item.label })}"><img data-video-cover="${esc(url)}" ${cover?`src="${esc(cover)}"`:''} alt=""><span class="video-play">${icon('play')}</span></button><figcaption>${esc(item.label)}${className!=='nine-artifacts'&&data.fileVersions?.[item.path]?` · ${esc(new Date(Number(data.fileVersions[item.path].split(':')[0])).toLocaleTimeString(document.documentElement.lang))}`:''}</figcaption><a href="${url}" target="_blank" rel="noopener">${tHtml('workbench.openVideo')}</a></figure>`;
  }
  return `<button class="${item.kind==='image'?'artifact-image':'artifact-file'} ${item.path.endsWith('.draft.svg')?'draft-artifact':''}" data-asset="${esc(key)}" data-asset-stage="${index}" data-asset-step="${stepId}" title="${esc(item.path)}">${item.kind==='image'?`<img loading="lazy" ${/\.svg$/i.test(item.path)?'data-svg-artifact':''} src="${artifact(item.path,true,item.execution)}" alt="${esc(item.label)}">`:icon('file')}<span>${esc(item.label)}</span>${item.kind==='image'&&!item.execution&&data.fileVersions?.[item.path]?`<small>${tHtml('workbench.updated')} ${esc(new Date(Number(data.fileVersions[item.path].split(':')[0])).toLocaleTimeString(document.documentElement.lang))}</small>`:''}${item.kind==='file'?icon('chevron'):''}</button>`;
 };
 const images=list.filter(item=>item.kind==='image'),files=list.filter(item=>item.kind!=='image');
 const fileList=files.map(view).join('');
 return `<div class="step-artifacts ${className}">${images.length?`<div class="artifact-images">${images.map(view).join('')}</div>`:''}${className==='process-artifacts'&&files.length?`<div class="process-file-list">${fileList}</div>`:fileList}</div>`;
}
function inlineTreeRows(nodes,index,depth=0,flatView=false) {
 const view=groupViews[index];
 return nodes.map(node=>{
  const branch=!!node.groups?.length,open=branch&&view.expanded.has(node.id)&&!flatView;
  const {status}=groupSummary(node), label=statusLabel(status);
  return `<div class="tree-row ${view.selected===node.id?'selected':''}" style="--depth:${depth}" title="${esc(node.id+' · '+label)}">${branch&&!flatView?`<button class="tree-toggle" data-tree-expand="${esc(node.id)}" data-tree-stage="${index}" aria-label="${open?t('layerPanel.collapse'):t('layerPanel.expand')} ${esc(node.id)}" aria-expanded="${open}">${icon(open?'down':'chevron')}</button>`:'<span class="tree-toggle"></span>'}<button class="tree-label" data-tree-group="${esc(node.id)}" data-tree-stage="${index}">${statusMark(status)}<span>${esc(node.id.split('/').at(-1))}</span><small>${esc(label)}</small></button></div>${open?inlineTreeRows(node.groups,index,depth+1):''}`;
 }).join('');
}
// 继续 reuses sessions. 恢复 hands unfinished work to new sessions.
// 重试 restores affected outputs from Git. All three preserve session history.
// Each acts on the matching steps of the task at once, then runs the task again.
// Without any step record 继续 opens the run dialog instead. While the
// task runs they cannot apply, so the toolbar holds the stop button in their place.
const stepActions = ['continue', 'resume', 'retry'];
function stepTargets() {
 return (data.sections||[]).flatMap((section,index)=>{
  if(!runnableStages.some(stage=>stage.id===section.id))return [];
  if((section.id==='normal-depth'||initial.modelSections.some(model=>model.id===section.id))&&!workflowSectionVisible(section.id,data.run,false))return [];
  return (section.steps||[]).map(step=>({...step,index}));
 });
}
const recoverySteps=(targets,action)=>targets.filter(target=>stepNeedsRecovery(target,action));
const stepLabel=target=>`${stages[target.index].name} ${target.id}`;
function stepToolbar() {
 if(!state.name)return '';
 const exportButton=data.canExport?`<button type="button" class="button" data-cubism-export title="${tHtml('task.exportHint')}">${tHtml('task.export')}</button>`:'';
 if(data.run?.archive||data.modelReadOnly)return `<div class="step-toolbar" role="group" aria-label="${tHtml('task.export')}" title="${esc(data.modelReadOnly||'')}">${exportButton}</div>`;
 const targets=stepTargets(),busy=data.runnerAlive||data.lockHeld;
 if(busy)return `<div class="step-toolbar" role="group" aria-label="${tHtml('task.controls')}"><button class="button" data-action="stop" title="${data.canStop?tHtml('task.stopHint'):tHtml('task.cannotStop')}" ${data.canStop?'':'disabled'}>${icon('stop')}${tHtml('task.stop')}</button></div>`;
 const allowed=action=>action==='continue'||recoverySteps(targets,action).length>0;
 const scope=action=>{const steps=recoverySteps(targets,action);return steps.length?`${t('task.scope',{count:steps.length})} · ${steps.map(stepLabel).join(', ')}`:t('task.unfinished');};
 return `<div class="step-toolbar" role="group" aria-label="${tHtml('task.recovery')}">${stepActions.map(action=>`<span class="step-action"><button class="${action==='continue'?'primary':'button'}" data-step-toolbar="${action}" aria-describedby="step-tip-${action}" ${!allowed(action)?'disabled':''}>${tHtml('task.'+action)}</button><span class="step-tip" role="tooltip" id="step-tip-${action}"><b>${tHtml('task.'+action)}</b>${!targets.length?`<span>${tHtml('task.useSaved')}</span>`:['Help','When'].map(suffix=>tHtml('task.'+action+suffix)).map(line=>`<span>${line}</span>`).join('')}${!targets.length?'':!allowed(action)?`<small>${tHtml('task.none')}</small>`:`<small>${esc(scope(action))} · <span class="nowrap">${tHtml('task.cli')} --${action}</span></small>`}</span></span>`).join('')}${exportButton}</div>`;
}
function groupDetail(index,group) {
 const section=stages[index].id;
 const files=groupArtifacts(section,group,archivedFiles);
 const preview=groupPreviewArtifacts(group,files,archivedFiles,data.fileVersions);
 const missing=data.sections[index]?.steps?.flatMap(step=>step.missing||[])
  .filter(path=>path===partFiles(section).parts+'/'+group.id+'.svg');
 const count=group.groups?.length||0;
 const split=group.kind==='part'?t('workbench.leaf')
  :count?t('workbench.children', { value: count })
  :group.splitReason?t('workbench.scope'):t('workbench.plan');
 const phases=groupStageNodes(group).map(({id,title,status,detail},i)=>{
  const outline=id==='outline';
  const purpose=outline?t('workbench.outline'):split;
  const message=status==='throttled'?waitBox(detail):['failed','blocked'].includes(status)&&detail?errorBox(detail):'';
  return `<section class="cycle-phase" data-phase="${index}:${id}">
   <div class="phase-info">
    <h4><span class="cycle-number">0${i+1}</span>${esc(title)}${statusMark(status)}<span class="phase-state ${displayStatus(status)}" title="${esc(detail)}">${status==='skipped'?tHtml('workbench.skip'):esc(statusLabel(status))}</span></h4>
    <p>${esc(purpose)}</p>${message}
    ${outline&&missing?.length?errorBox(t('workbench.missing')+missing.join(t('common.separator'))):''}
    ${!outline&&group.splitReason?`<p class="group-note">${esc(group.splitReason)}</p>`:''}
   </div>
   ${artifacts(files[id].filter(item=>!/\.svg$/i.test(item.path)),index,id,'phase-artifacts')}
  </section>`;
 }).join('');
 return `<div class="group-detail">${phases}
  <section class="svg-preview-panel" data-svg-preview="${index}:outline" aria-label="${tHtml('workbench.svgLabel', { id: group.id })}">
   <h3>${tHtml('workbench.svg')}</h3><p>${tHtml('workbench.legend')}</p>
   ${preview.length?artifacts(preview,index,'outline','group-svg'):`<p class="archive-gap">${tHtml('workbench.waitingSvg')}</p>`}
  </section>
  ${group.note?`<p class="group-note">${esc(group.note)}</p>`:''}
 </div>`;
}
function groupCycle(index) {
 const roots=sectionTree(index), view=groupViews[index], layers=groupLayers(roots), all=flat(roots);
 const group=all.find(node=>node.id===view.selected)||roots[0];
 if(!group)return `<p class="empty-tree">${tHtml('workbench.noGroups')}</p>`;
 const prefix=stages[index].id;
 const depth=layers.findIndex(nodes=>nodes.includes(group)), summary=groupSummary(group);
 const candidates=view.depth>=0?layers[view.depth]||[]:view.search?all:roots;
 const nodes=view.search?candidates.filter(node=>node.id.toLowerCase().includes(view.search.toLowerCase())):candidates;
 return `<div class="group-cycle" data-cycle="${index}">
 <div class="cycle-context"><span>${tHtml('common.level',{level:depth+1})}</span><b title="${esc(group.id)}">${esc(group.id)}</b>${statusMark(summary.status)}<span>${esc(statusLabel(summary.status))}</span></div>
 <div class="group-workspace">
 <div class="inline-tree"><div class="inline-tree-heading">${icon('branch')}${tHtml('workbench.tree')}<small>${tHtml('workbench.total', { all: all.length })}</small></div>
 <div class="tree-controls"><select data-tree-depth="${index}" aria-label="${tHtml('workbench.treeDepth', { value: stages[index].name })}"><option value="-1">${tHtml('workbench.fullTree')}</option>${layers.map((nodes,i)=>`<option value="${i}" ${view.depth===i?'selected':''}>${tHtml('common.level',{level:i+1})} ${tHtml('workbench.nodes', { nodes: nodes.length })}</option>`).join('')}</select><button class="icon-button" data-expand-all="${index}" title="${tHtml('workbench.expand')}">${icon('expand')}</button></div>
 <div class="tree-search">${icon('search')}<input data-tree-search="${index}" aria-label="${tHtml('workbench.search', { value: stages[index].name })}" placeholder="${tHtml('workbench.searchParts')}" value="${esc(view.search)}"></div>
 <div class="inline-tree-rows" data-tree-scroll="${index}">${inlineTreeRows(nodes,index,0,view.depth>=0||!!view.search)||`<p class="empty-tree">${tHtml('workbench.noMatch')}</p>`}</div>
 ${artifacts([{path:partFiles(prefix).groups,label:t('workbench.groups'),kind:'file'}],index,'layers')}
 </div>
 ${groupDetail(index,group)}
 </div></div>`;
}
function statusMark(status) {
 if(status==='skipped')return `<span class="phase-mark" title="${tHtml('workbench.skip')}" aria-label="${tHtml('workbench.skip')}">${icon('arrow')}</span>`;
 const value=displayStatus(status);
 return `<span class="phase-mark ${value}" title="${esc(statusLabel(status))}" aria-label="${esc(statusLabel(status))}">${value==='done'?icon('check'):value==='running'||value==='throttled'?'<i></i>':['failed','blocked'].includes(value)?'<b class="failure-exclamation" aria-hidden="true">!</b>':icon(value==='available'?'image':'clock')}</span>`;
}
function selectedStep() {
 const all=nodes=>nodes.flatMap(node=>[node,...all(node.children)]);
 return all(sectionSteps[state.stage]).find(step=>step.id===state.selectedStep)||sectionSteps[state.stage][0];
}
function observedDisplayStatus(index, status, stepId) {
 return displayStatus(status);
}
function rasterItems(index, stepId) {
 const items=stepArtifacts[index][stepId]||[];
 const status=data.sections[index]?.states?.[stepId];
 if(status==='pending'&&index!==0&&index!==2)return [];
 if(stages[index].id==='shadow')return items.filter(item=>item.path!=='character.png');
 return currentArtwork[stages[index].id]||stages[index].id==='facial-rig'?items.filter(item=>item.kind==='file'):items;
}
function intermediatePreviews(index, stepId) {
 return stages[index].id==='facial-rig'?facialStepPreviews(data.files,stepId,data.fileVersions,data.sections[index].latest?.[stepId]):[];
}
function kraPreviewPanel(index) {
 const path=currentArtwork[stages[index].id];
 if(!path)return '';
 const image=artifacts([{path,label:t('workbench.artwork'),kind:'image',sharedPreview:true}],index,defaultStep(index),'live-kra-artifacts');
 return `<section class="kra-preview-panel" data-kra-preview="${index}" aria-label="${tHtml('workbench.currentArtwork', { path })}"><h3>${icon('layers')}${path}</h3>${image||`<p class="archive-gap">${tHtml('workbench.waitingKra')}</p>`}</section>`;
}
function subjectPanel() {
 const selection=data.subjectSelection;
 if(!selection)return '';
 const title={single:t('workbench.passthrough'),fuse:t('workbench.fusion'),blocked:t('workbench.blocked')}[selection.mode];
 return `<div class="subject-selection ${selection.mode==='blocked'?'subject-blocked':''}">
 <strong>${esc(title)}</strong>
 ${selection.mode==='blocked'?`<p>${esc(selection.reason)}</p>`:''}
 ${selection.image?`<img class="subject-image" src="${artifact(selection.image)}" alt="${tHtml('workbench.merged')}">`:''}
 </div>`;
}
function stepNode(index,step,nested=false) {
 if(index===0&&step.id==='subject'&&data.sections[0]&&data.sections[0].states?.subject===undefined)return '';
 const status=observedDisplayStatus(index,step.status,step.id);
 if(step.status==='skipped')return `<section class="step-node nested skipped-node" data-node="${index}:${step.id}"><div class="skipped-heading"><span class="phase-mark">${icon('arrow')}</span><h3>${esc(step.title)}</h3><small>${tHtml('workbench.skip')}</small></div></section>`;
 if(stages[index].id==='nine-axis')return nineAxisStepCard(step,{index,esc,icon,statusMark,statusLabel,activity:stepActivity,content:nineAxisContent,
  collapsed:state.collapsedSteps,selected:state.inspect&&state.stage===index?state.selectedStep:null});
 if(stages[index].id==='body-nine-axis')return nineAxisStepCard(step,{index,esc,icon,statusMark,statusLabel,activity:stepActivity,content:bodyNineAxisContent,
  collapsed:state.collapsedSteps,selected:state.inspect&&state.stage===index?state.selectedStep:null});
 const selected=state.inspect&&state.stage===index&&state.selectedStep===step.id;
 const key=`${index}:${step.id}`, closed=state.collapsedSteps.has(key);
 const parallel=step.childrenMode==='parallel';
 const context=step.id==='layers'?groupCycle(index):step.children.length?`<div class="step-children ${parallel?'step-parallel':''}" ${parallel?`role="group" aria-label="${tHtml('workbench.parallel')}"`:''}>${step.children.map(child=>stepNode(index,child,true)).join('')}</div>`:'';
 return `<section class="step-node ${nested?'nested':''} ${context?'step-container':''} ${closed?'node-collapsed':''} ${step.status} ${selected?'selected':''}" data-node="${index}:${step.id}">
 ${flowStepHeading(step,{index,status,closed,esc,icon,statusMark,statusLabel})}
 ${closed?'':`<div class="step-content">
 ${step.id!=='layers'&&(step.note||['standard','simplified','base','clothing'].includes(step.id))?`<p class="step-summary" ${step.note?`title="${esc(step.note)}"`:'aria-hidden="true"'}>${esc(step.note)}</p>`:''}
 ${step.id==='standard'&&!available(stepArtifacts[index][step.id]).some(item=>item.kind==='image')?`<p class="archive-gap" title="${tHtml('workbench.standardHint')}">${tHtml('workbench.noReference')}</p>`:''}
 ${step.id==='layers'?layerRecords(index,step):''}
 ${context}
 ${index===5&&step.id==='step01'?`<div class="shadow-references"><a href="./shadow-reference/skirt.png" target="_blank" rel="noopener">${tHtml('workbench.skirt')}</a><a href="./shadow-reference/hair.png" target="_blank" rel="noopener">${tHtml('workbench.hair')}</a></div>`:''}
 ${index===0&&step.id==='subject'?subjectPanel():''}
 ${step.id==='layers'?'':stepActivity(index,step)}
 ${artifacts(intermediatePreviews(index,step.id),index,step.id,'facial-intermediate-previews')}
 ${artifacts(rasterItems(index,step.id),index,step.id)}
 ${data.sections[index]?.products?.[step.id]?`<p class="step-activity">${tHtml('status.available')}</p>`:''}
 ${!(index===0&&step.id==='subject'&&data.subjectSelection?.mode==='blocked')&&data.sections[index]?.messages[step.id]?(step.status==='throttled'?waitBox(data.sections[index].messages[step.id]):['failed','blocked','interrupted'].includes(step.status)?errorBox(data.sections[index].messages[step.id]):`<p class="step-activity">${esc(data.sections[index].messages[step.id])}</p>`):''}
 </div>
 `}
 </section>`;
}
function layerRecords(index, step) {
 const records=step.children.map(child=>{
  const content=stepActivity(index,child);
  return content?`<div class="layer-activity"><h4>${esc(child.title)}</h4>${content}</div>`:'';
 }).join('');
 if(!records)return '';
 const count=step.children.reduce((n,child)=>n+(data.sections[index]?.units?.[child.id]?.length??0),0);
 return `<details class="layer-records" data-details="layers:${index}"><summary>${tHtml('workbench.records')}${count?' · '+count+tHtml('workbench.items'):''}</summary><div>${records}</div></details>`;
}
function stepActivity(index, step) {
 return processArtifacts(index,step)+unitProgress(step,{index,section:data.sections[index],esc,icon,statusMark,statusLabel,
  evidence:paths=>paths.length?artifacts(paths.map(path=>({path,label:path.split('/').at(-1),kind:/\.(png|jpe?g|webp|svg|kra)$/i.test(path)?'image':'file'})),index,step.id,'report-evidence'):''});
}
function nineAxisContent(step) {return modelContent(6,step);}
function bodyNineAxisContent(step) {return modelContent(7,step);}
function modelContent(index,step) {
 const section=data.sections[index];
 const base=stepArtifacts[index]?.[step.id]||[];
 const seen=new Set(base.map(item=>item.path));
 const deliveredFrames=(section?.outputs?.[step.id]||[]).filter(path=>/^frames\/.+\.png$/i.test(path)&&!seen.has(path))
  .map(path=>({path,label:t('workbench.frame')+path.slice(7,-4),kind:'image'}));
 const rawForms=(section?.outputs?.[step.id]||[]).filter(path=>/^forms\/[^/]+\.json$/.test(path)&&!seen.has(path));
 const named=rawForms.length>1||base.some(item=>item.path.startsWith('forms/'));
 const deliveredForms=rawForms.map(path=>({path,label:named?t('workbench.form')+path.slice(6,-5):t('workbench.keyform'),kind:'file'}));
 const items=step.status==='pending'?[]:available([...deliveredFrames,...deliveredForms,...base]);
 const message=section?.messages?.[step.id];
 const notice=!message?'':step.status==='throttled'?waitBox(message):['failed','blocked','interrupted'].includes(step.status)?errorBox(message):`<p class="step-activity">${esc(message)}</p>`;
 return artifacts(items,index,step.id,'nine-artifacts')+(section?.products?.[step.id]?`<p class="step-activity">${tHtml('status.available')}</p>`:'')+notice;
}
function processArtifacts(index, step) {
 const section=data.sections[index];
 const workspace=section?.workspaces?.[step.id];
 if(!workspace)return '';
 const shown=new Set();
 if(stages[index].id==='facial-rig')for(const item of intermediatePreviews(index,step.id))shown.add(item.path);
 const items=data.files.filter(path=>path.startsWith(workspace+'/'));
 const listing=processFileList(items,[workspace],data.fileVersions);
 const pictures=listing.folders.flatMap(group=>group.files).filter(path=>!shown.has(path)&&/\.(png|jpe?g|webp)$/i.test(path))
  .sort((a,b)=>Number(data.fileVersions?.[b]?.split(':')[0]??0)-Number(data.fileVersions?.[a]?.split(':')[0]??0)).slice(0,3);
 const strip=pictures.length?`<span class="process-strip" aria-hidden="true">${pictures.map(path=>`<img alt="" loading="lazy" src="${esc(artifact(path,true))}">`).join('')}</span>`:'';
 const render=paths=>artifacts(paths.map(path=>({path,label:path.split('/').at(-1),kind:/\.(png|jpe?g|webp|svg|kra)$/i.test(path)?'image':/\.mp4$/i.test(path)?'video':'file'})),index,step.id,'process-artifacts');
 return (items.length?`<details class="process-files" data-details="process:${index}:${step.id}"><summary><span>${tHtml('workbench.processCount', { total: listing.total })}${listing.shown<listing.total?tHtml('workbench.shown', { shown: listing.shown }):''}</span>${strip}</summary>${listing.folders.map(({folder,total,files})=>`<details class="process-group" data-details="process-folder:${index}:${step.id}:${esc(folder)}"><summary>${esc(folder.replace(/^(\d{3,})(?:\/|$)/,(_,no)=>'Agent #'+no+(folder===no?'':' · '))||t('workbench.root'))} <small>${tHtml('workbench.folderCount', { total })}${files.length<total?tHtml('workbench.latest', { files: files.length }):''}</small></summary>${render(files)}</details>`).join('')}</details>`:'');
}
// A skipped lane (no dress-up, nothing to make) counts as complete.
const finished=stage=>stage.status==='done'||stage.status==='skipped';
function rigThumbnail(index) {
 const {name,preview}=rigPanels[index];
 const title=esc(stages[index].name);
 const model=preview.folder===data.directory&&preview.available?'available':'pending';
 const controls=name==='body'
  ? [['X',t('workbench.turn'),t('workbench.horizontal')],['Y',t('workbench.pitch'),t('workbench.vertical')],['Z',t('workbench.tilt'),t('workbench.horizontal')]]
  : [['gaze',t('workbench.gaze'),t('workbench.follow')],['blink',t('workbench.blink'),t('workbench.blinkHint')]];
 const buttons=controls.map(([id,label,hint])=>`<button type="button" data-preview-input="${id}" aria-pressed="false" title="${esc(hint)}" disabled>${esc(label)}</button>`).join('');
 const pending=name==='facial'&&archivedFiles.has('character.kra')
  ? `<div class="pending-artwork"><img alt="${tHtml('workbench.face')}" src="${artifact('character.kra',true)}"></div>`:'';
 return `<section class="kra-preview-panel head-preview-panel ${name}-rig-panel" data-${name}-preview data-model="${model}" aria-label="${title}${tHtml('workbench.stepsPreview')}">
  <h3>${icon('layers')}${title}${tHtml('workbench.steps')}</h3>
  <div class="preview-step-plan">${flowStepList(sectionSteps[index],{index,esc,icon,statusMark,statusLabel})}</div>
  ${name==='head'?`<div class="head-preview-levels" role="group" aria-label="${tHtml('controls.headVisibility')}">${headVisibilityButtons(true)}</div>`:''}
  ${pending}<canvas aria-label="${tHtml('workbench.mouse')}"></canvas>
  ${name==='head'?'':`<div class="preview-inputs" role="group" aria-label="${title}${tHtml('workbench.mapping')}">${buttons}</div>`}
  <p data-rig-status data-${name}-status role="status">${model==='available'&&preview.stepDir?tHtml('workbench.ready')+esc(preview.stepDir):tHtml('workbench.waiting')}</p>
  <a data-${name}-studio href="./studio?${new URLSearchParams({project:state.name,workspace:'rig'})}">${icon('eye')}${tHtml('common.studio', { title: stages[index].name })}</a>
 </section>`;
}
function flowCard(index) {
 const stage=stages[index],status=observedDisplayStatus(index,stage.status),closed=state.collapsedSections.has(index);
 return `<section class="section-lane ${stage.status} ${closed?'collapsed':''} ${stage.id==='shadow'?'shadow-lane':''}" data-section="${index}"><div class="section-heading"><button data-stage="${index}" aria-label="${tHtml('workbench.deliveries', { value: stage.name })}"><span class="node-number">${String(index+1).padStart(2,'0')}</span><h2>${esc(stage.name)}</h2>${statusMark(status)}${kritaBadge(index)}</button>${data.sections[index]?.threadId?`<small class="thread-id" title="${esc(data.sections[index].threadId)}">${tHtml('common.thread')} · ${esc(data.sections[index].threadId)}</small>`:''}<button class="icon-button" data-section-toggle="${index}" aria-label="${closed?tHtml('layerPanel.expand'):tHtml('layerPanel.collapse')}${tHtml('workbench.section', { value: stage.name })}" aria-expanded="${!closed}">${icon(closed?'chevron':'down')}</button></div>${!closed&&stage.status==='skipped'?`<p class="lane-summary skipped-lane">${esc(data.sections[index]?.summary||t('workbench.skip'))}</p>`:''}${!closed&&['failed','blocked'].includes(stage.status)&&laneFailure(data.sections[index])?errorBox(laneFailure(data.sections[index]),'lane-error'):''}${closed?`<div class="lane-collapsed-body"><span>${stage.status==='skipped'?tHtml('workbench.skip'):esc(statusLabel(status))}</span>${stage.status==='skipped'?'':`<small>${sectionSteps[index].filter(finished).length} / ${sectionSteps[index].length} ${tHtml('workbench.step')}</small>`}${(()=>{const note=stage.status==='skipped'?data.sections[index]?.summary||t('workbench.skip'):['failed','blocked'].includes(stage.status)?laneFailure(data.sections[index]):'';return note?`<p class="${['failed','blocked'].includes(stage.status)?'status-error':''}" title="${esc(note)}">${esc(note)}</p>`:'';})()}</div>`:`<div class="section-steps">${rigPanels[index]?rigThumbnail(index):kraPreviewPanel(index)}${sectionSteps[index].map(step=>stepNode(index,step)).join('')}</div>`}</section>`;
}
function inspector() {
 const stage=stages[state.stage],step=selectedStep(),item=state.asset;
 const image=item?.kind==='image',video=item?.kind==='video';
 return `<aside class="output-inspector" aria-label="${tHtml('workbench.inspect')}"><header class="output-heading"><div><small>${data.run?.archive?tHtml('workbench.archive'):item?.fromFiles?tHtml('workbench.files'):`${esc(stage.name)} · ${esc(step.title)}`}</small><h2>${esc(item?.label||step.title)}</h2></div><button class="icon-button" data-action="close-inspector" aria-label="${tHtml('workbench.close')}">${icon('close')}</button></header><div class="output-scroll">
 ${video?`<div class="output-video"><video controls autoplay playsinline preload="auto" src="${artifact(item.path,false,item.execution)}" aria-label="${esc(item.label)}"></video></div>`:image?`<div class="output-caption"><span>${tHtml('workbench.current')}</span>${data.reference?`<label><input type="checkbox" id="compare-reference" ${state.compare?'checked':''}>${tHtml('workbench.compare')}</label>`:''}</div><div class="output-image ${state.compare?'compare':''}">${state.compare&&data.reference?`<figure><img src="${artifact(data.reference)}" alt="${tHtml('workbench.simplified')}"><figcaption>${tHtml('workbench.simplified')}</figcaption></figure>`:''}<figure><a href="${artifact(item.path,false,item.execution)}" target="_blank" rel="noopener"><img loading="lazy" ${/\.svg$/i.test(item.path)?'data-svg-artifact':''} src="${artifact(item.path,false,item.execution)}" alt="${esc(item.label)}"></a><figcaption>${tHtml('workbench.full')}</figcaption></figure></div>`:item?/\.md(?:\.tmp)?$/.test(item.path)?`<article class="report-document">${renderReport(item.text??t('workbench.reading'),[],path=>artifact(path))}</article>`:`<pre class="artifact-text">${esc(item.text??t('workbench.reading'))}</pre>`:`<p class="step-note">${esc(step.note||t('workbench.onCanvas'))}</p>`}
 ${item?`<a class="artifact-source" href="${artifact(item.path,false,item.execution)}" target="_blank" rel="noopener">${esc(item.path)} ${icon('arrow')}</a>`:''}</div></aside>`;
}
function overviewCard(stage,index) {
 const status=observedDisplayStatus(index,stage.status),skipped=stage.status==='skipped',reason=String(data.sections?.[index]?.summary||'').trim();
 return `<article class="overview-card ${skipped?'skipped':status} ${state.stage===index?'selected':''}" data-overview="${index}">
 <button class="overview-stage" data-stage="${index}" aria-label="${tHtml('task.stepProgress',{name:stage.name})}"><span class="node-number">${String(index+1).padStart(2,'0')}</span><h3>${esc(stage.name)}</h3>${kritaBadge(index)}</button>
 ${(['failed','blocked'].includes(status)||skipped)&&reason?`<p class="overview-reason ${skipped?'':'status-error'}" title="${esc(reason)}">${esc(reason)}</p>`:''}
 <div class="overview-footer"><span class="execution-state ${status}">${statusMark(status)}${skipped?tHtml('task.skip'):esc(statusLabel(status))}</span><div class="overview-actions"><button class="button" data-stage="${index}">${icon('eye')}${tHtml('task.open')}</button></div></div>
 </article>`;
}
function preparationPanel() {
 const preparations=data.preparations??[];
 if(!preparations.length)return '';
 if(preparations.every(item=>item.state==='completed')&&(data.status!=='running'||data.run?.activeSections?.length))return '';
 const labels={python:'Python 3.12',upscayl:'Upscayl',ffmpeg:'FFmpeg',chromium:'Chromium',git:'Git',rust:t('workbench.rust'),codex:t('workbench.codex')};
 const formatBytes=bytes=>(bytes/1048576).toFixed(1)+' MiB';
 const doneItems=preparations.filter(item=>item.state==='completed');
 const activeItems=preparations.filter(item=>item.state!=='completed');
 const failedCount=activeItems.filter(item=>item.state==='failed').length;
 const cards=activeItems.map(item=>{
  const active=item.state==='running'&&data.status==='running';
  const kind=item.state==='failed'?'failed':active?'running':'interrupted';
  const status=item.state==='failed'?t('workbench.failed'):active?t('workbench.running'):t('workbench.interrupted');
  const name=labels[item.tool]??item.tool;
  const downloaded=item.bytes?.received,total=item.bytes?.total;
  const determinate=Number.isFinite(total)&&total>0&&Number.isFinite(downloaded);
  const clamped=determinate?Math.max(0,Math.min(downloaded,total)):0;
  const metrics=determinate?`${formatBytes(downloaded)} / ${formatBytes(total)} · ${Math.round((clamped/total)*100)}%`:Number.isFinite(downloaded)?formatBytes(downloaded):'';
  return `<li class="preparation-card is-${kind}" data-prep-tool="${esc(item.tool)}">
   <div class="preparation-row"><div class="preparation-name"><strong>${esc(name)}</strong><span class="preparation-badge">${esc(status)}</span></div>${metrics?`<small class="preparation-metrics">${metrics}</small>`:''}</div>
   <p class="preparation-message">${esc(item.message)}</p>
   ${active?`<progress aria-label="${tHtml('workbench.progress', { value: name })}" ${determinate?`value="${clamped}" max="${total}"`:''}></progress>`:''}
  </li>`;
 }).join('');
 const chips=doneItems.map(item=>{
  const name=labels[item.tool]??item.tool;
  return `<li class="preparation-chip" data-prep-tool="${esc(item.tool)}" title="${esc(item.message||t('workbench.toolReady', { value: name }))}">${icon('check')}<span>${esc(name)}</span><small>${tHtml('workbench.done')}</small></li>`;
 }).join('');
 const summary=t('workbench.summary', { doneItems: doneItems.length, preparations: preparations.length, amount: failedCount?t('workbench.failures', { failedCount }):'' });
 return `<section class="preparation-panel" aria-label="${tHtml('workbench.preparation')}">
  <div class="preparation-head"><div class="preparation-title"><h2>${tHtml('workbench.preparation')}</h2><span class="preparation-summary${failedCount?' has-failed':''}">${esc(summary)}</span></div><small class="preparation-log-hint" title="${esc(data.logPath||'workflow.log')}">${tHtml('workbench.log')}</small></div>
  ${cards?`<ul class="preparation-active">${cards}</ul>`:''}
  ${chips?`<ul class="preparation-done" aria-label="${tHtml('workbench.tools')}">${chips}</ul>`:''}
 </section>`;
}
function archivePage() {
 const previews=[
  ['character.png',t('workbench.character')],['base-character.png',t('workbench.characterLayers')],['clothing.png',t('workbench.clothingLayers')],
  ['preview.svg',t('workbench.parts')],['occlusion.svg',t('workbench.occlusion')],['clothing-preview.svg',t('workbench.clothes')],
  ['clothing-occlusion.svg',t('workbench.clothesDepth')],['lighting/normal.png',t('studioView.normal')],['lighting/depth.png',t('studioView.depthMap')],
 ].map(([path,label])=>({path,label,kind:'image'}));
 return `${pageHeading()}<section class="workflow-shell"><div class="section-overview archive-overview">
 <div class="overview-heading"><div><h2>${esc(state.name)}</h2><p>${tHtml('workbench.readOnly')}</p></div></div>
 ${artifacts(previews,0,'layers','archive-previews')}</div>${state.inspect?inspector():''}</section>`;
}
function projectPage() {
 if(!state.name)return `${pageHeading()}<section class="empty-workspace"><h2>${tHtml('task.start')}</h2><p>${tHtml('task.createHint')}</p><p>${esc(state.directory)}</p><button class="primary" data-action="new">${tHtml('task.new')}</button></section>`;
 // The character preparation is shared; then the character and clothing lanes run in parallel and merge.
 const cards=indexes=>indexes.filter(visibleStage).map(index=>overviewCard(stages[index],index)).join('');
 const column=(kind,title,html)=>html?`<div class="overview-column ${kind}"><small class="overview-column-title">${title}</small>${html}</div>`:'';
 const lanes=[{name:tHtml('task.character'),stages:[1]},{name:tHtml('task.clothing'),stages:[2,3]}].map(lane=>({...lane,html:cards(lane.stages)})).filter(lane=>lane.html);
 return `${pageHeading()}${preparationPanel()}${runNotice()}<section class="section-overview">
 <div class="overview-heading"><div><h2>${tHtml('task.pipeline')}</h2><p>${data.clothingSkipReason?tHtml('task.noClothing'):data.clothingRequired?tHtml('task.clothingOn'):tHtml('task.clothingAuto')}</p></div></div>
 <div class="overview-flow">${column('overview-start',tHtml('task.prep'),cards([0]))}${lanes.length?`<div class="overview-lanes">${lanes.map(lane=>`<div class="overview-lane"><small class="overview-column-title">${lane.name}</small><div class="overview-lane-cards">${lane.html}</div></div>`).join('')}</div>`:''}${column('overview-merge',tHtml('task.merge'),cards(mergeStages))}</div><p class="route-summary">${data.run?`${tHtml('task.route')} · ${esc(stages.find(stage=>stage.id===data.run.from)?.name)} → ${esc(stages.find(stage=>stage.id===data.run.to)?.name)}${workflowSectionVisible('normal-depth',data.run,false)&&data.run.to!=='normal-depth'?' · '+tHtml('task.lighting'):''}`:tHtml('task.noRoute')} · ${tHtml('task.routeHint')}</p></section>
 ${state.inspect&&state.asset?.fromFiles?inspector():''}`;
}
// The section's machine-wide Krita slot, beside its own execution state:
// queued for a slot, or holding one (with Krita running or not yet started).
function kritaBadge(index) {
 const krita=data.sections?.[index]?.krita;
 if(!krita)return '';
 const time=value=>new Date(value).toLocaleTimeString(document.documentElement.lang);
 const usage=krita.limit?t('workbench.usage', { value: data.kritaInUse??'?', total: krita.limit }):'';
 const count=krita.limit?`<small>${esc(data.kritaInUse??'?')}/${esc(krita.limit)}</small>`:'';
 if(krita.state==='waiting')return `<span class="krita-badge waiting" title="${tHtml('common.queued',{slots:usage||t('workbench.slots'),time:time(krita.since)})}">${tHtml('workbench.queued')}${count}</span>`;
 const detail=krita.state==='running'?t('workbench.started', { value: krita.version, total: krita.pid, amount: time(krita.startedAt) }):t('workbench.reserved');
 return `<span class="krita-badge ${krita.state==='running'?'running':'reserved'}" title="${esc(detail)}${usage?' · '+esc(usage):''}">${krita.state==='running'?tHtml('workbench.using'):tHtml('workbench.slot')}${count}</span>`;
}
function graph() {
 if(!state.name)return `<section class="empty-workspace"><h2>${tHtml('workbench.noTask')}</h2><button class="button" data-page="project">${tHtml('workbench.select')}</button></section>`;
 const cards=indexes=>indexes.filter(visibleStage).map(flowCard).join('');
 const lanes=flowLanes.map((lane,i)=>({...lane,name:t(lane.key),html:cards(lane.stages),i})).filter(lane=>lane.html);
 const merge=cards([assemblyStage])+`<div class="flow-shadow-branches">${cards([shadowStage,lightingStage])}</div>`+cards(modelStages);
 const switcher=lanes.length>1?`<nav class="lane-switch" aria-label="${tHtml('flow.switch')}">${lanes.map(lane=>`<button data-lane="${lane.i}" class="${state.lane===lane.i?'active':''}" aria-label="${tHtml('flow.show',{name:lane.name})}" aria-pressed="${state.lane===lane.i}" title="${esc(lane.name)}"><span></span><small>${esc(lane.name)}</small></button>`).join('')}</nav>`:'';
 const taskLabel=esc(data.displayName||state.name)+' · '+(data.run?esc(stages.find(stage=>stage.id===data.run.from)?.name)+' → '+esc(stages.find(stage=>stage.id===data.run.to)?.name):tHtml('status.available'));
 return `<section class="workflow-shell"><div class="flow-area"><div class="flow-toolbar"><button class="button preview-back" data-page="project">${icon('branch')}${tHtml('flow.back')}</button><span title="${taskLabel}">${taskLabel}</span><div class="flow-legend">${Object.keys(statusNames).map(status=>`<span>${statusMark(status)}${esc(statusLabel(status))}</span>`).join('')}</div><div class="canvas-tools"><button data-action="zoom-out" aria-label="${tHtml('flow.zoomOut')}">−</button><button data-action="zoom-reset" id="zoom-label">100%</button><button data-action="zoom-in" aria-label="${tHtml('flow.zoomIn')}">＋</button><button data-action="zoom-fit">${tHtml('flow.fit')}</button></div>${!data.runnerAlive&&!data.lockHeld?`<button class="button" data-action="run-options">${tHtml('task.options')}</button>`:''}${stepToolbar()}</div>
 ${preparationPanel()}<div class="flow-scroll" tabindex="0" aria-label="${tHtml('workbench.canvas')}"><div class="flow-size" data-flow-layout><div class="flow-world preview-world" data-flow-layout><svg class="flow-connectors" aria-hidden="true"></svg><div class="flow-input">${data.original?`<a href="${artifact(data.original)}" target="_blank" rel="noopener"><img src="${artifact(data.original)}" alt="${tHtml('workbench.input')}"></a>`:icon('image')}<b>${tHtml('flow.input')}</b></div><div class="flow-grid"><div class="flow-lanes">${lanes.map(lane=>`<div class="flow-lane" data-lane-row="${lane.i}">${lane.html}</div>`).join('')}</div>${merge?`<div class="flow-merge" style="margin-top:${state.mergeShift}px">${merge}</div>`:''}</div></div></div></div>${switcher}
 <footer class="flow-footnote">${tHtml('flow.pan')}${lanes.length>1?' · '+tHtml('flow.lanes'):''} · ${tHtml('flow.enlarge')}</footer></div>${state.inspect?inspector():''}</section>`;
}
function runNotice() {
 if(data.status==='layout')return `<div class="run-notice error"><span>${icon('info')}${esc(data.message)}</span></div>`;
 const message=data.run?.error||data.lastLogMessage||t('task.noRun');
 const stopped=['failed','blocked','interrupted'].includes(data.status);
 return `<details data-details="run-notice" class="run-notice ${['failed','blocked'].includes(data.status)?'error':''}" ${stopped?'open':''}><summary>${icon(['failed','blocked'].includes(data.status)?'info':'clock')}<span>${stopped?esc(taskStatusNames(data.status))+' · ':''}${esc(message.split('\n')[0])}</span><small>${tHtml('task.logs')}</small></summary><div>${data.errors.length?`<pre class="status-error">${esc(data.errors.join('\n'))}</pre>`:''}<pre>${esc(message)}</pre><pre class="live-log">${esc(data.logs||t('task.noLogs'))}</pre><small>${tHtml('task.log')} · ${esc(data.logPath||data.directory)}${data.logUpdatedAt?' · '+tHtml('task.logTime')+' · '+esc(new Date(data.logUpdatedAt).toLocaleString(document.documentElement.lang)):''}${data.run?.updatedAt?' · '+tHtml('task.saveTime')+' · '+esc(new Date(data.run.updatedAt).toLocaleString(document.documentElement.lang)):''}</small></div></details>`;
}
let flowObserver;
// Lane geometry from the last layout, in world units: where each lane's view starts and how tall it is.
let laneMetrics={tops:[0],heights:[0]},laneAnimation=null;
const laneCount=()=>laneMetrics.tops.length;
const laneScrollTop=(lane=state.lane)=>(laneMetrics.tops[lane]??0)*state.zoom;
// The vertical scroll range inside a lane: empty when the lane fits the viewport.
function laneRange(lane=state.lane) {
 const viewport=document.querySelector('.flow-scroll'),top=laneScrollTop(lane);
 return [top,top+Math.max(0,(laneMetrics.heights[lane]??0)*state.zoom-viewport.clientHeight)];
}
function modelConnection(run,source='shadow',target=liveRoute[0]) {
 const enabled=run?.live===true;
 const start=liveRoute.indexOf(run?.from),end=liveRoute.indexOf(run?.to);
 const serial=liveRoute.includes(target)&&(source==='shadow'||liveRoute.includes(source))
  &&!(source==='shadow'&&run?.from==='normal-depth')
  &&start<=liveRoute.indexOf(source)&&end>=liveRoute.indexOf(target);
 const label=serial&&enabled?t('workbench.auto'):serial?t('workbench.sequential'):source==='shadow'&&run?.to==='shadow'?t('workbench.shadow'):t('workbench.standalone');
 const names=liveRoute.slice(Math.max(0,start),end+1).map(id=>stages.find(stage=>stage.id===id).name);
 const detail=!run?t('workbench.noRange'):run.to==='shadow'?t('workbench.endShadow'):end<0?t('workbench.noModel')
  :(serial&&enabled?t('workbench.after'):t('workbench.range'))+names.join(' → ');
 return {enabled,serial,label,detail};
}
function connectFlow() {
 const world=document.querySelector('.flow-world');
 if(!world)return;
 const viewport=document.querySelector('.flow-scroll'),merge=world.querySelector('.flow-merge'),grid=world.querySelector('.flow-grid');
 const left=viewport.scrollLeft,top=viewport.scrollTop,previousZoom=state.zoom;
 const atEnd=left>0&&viewport.scrollWidth-viewport.clientWidth-left<2;
 // Layout in world units, independent of the current zoom and merge shift.
 const rows=[...world.querySelectorAll('[data-lane-row]')];
 const gridTop=grid.offsetTop,mergeHeight=merge?.offsetHeight||0,pad=12;
 // Each lane is framed like the first: its row sits where the first row sits in the first lane.
 const tops=rows.map(row=>row.offsetTop-rows[0].offsetTop);
 const heights=rows.map((row,i)=>Math.max(gridTop+row.offsetTop+row.offsetHeight,gridTop+tops[i]+mergeHeight)+pad-tops[i]);
 laneMetrics=rows.length?{tops,heights}:{tops:[0],heights:[world.offsetHeight]};
 if(state.lane>=laneCount())state.lane=0;
 if(!laneAnimation)state.mergeShift=laneMetrics.tops[state.lane];
 if(merge)merge.style.marginTop=`${state.mergeShift}px`;
 // A collapsed browser pane has no usable height. Fitting it would erase the horizontal scroll range.
 const availableHeight=viewport.clientHeight-8;
 if(availableHeight>0&&(state.autoHeight||state.zoom===null))state.zoom=Math.min(1,Math.max(.05,availableHeight/Math.max(...laneMetrics.heights)));
 state.zoom??=1;
 const transform=`scale(${state.zoom})`;
 const zoomChanged=world.style.transform!==transform;
 world.style.transform=transform;
 if(zoomChanged)for(const {preview} of Object.values(rigPanels))preview.resize();
 const size=document.querySelector('.flow-size');
 // The last lane can always scroll to the top of the viewport.
 size.style.width=`${world.offsetWidth*state.zoom}px`;size.style.height=`${Math.max(world.offsetHeight*state.zoom,laneScrollTop(laneCount()-1)+viewport.clientHeight)}px`;
 // ResizeObserver also runs outside render(). Keep the user's location when
 // artwork changes the fitted scale or the canvas bounds; stay at the right edge.
 viewport.scrollLeft=atEnd?viewport.scrollWidth-viewport.clientWidth:left*(previousZoom?state.zoom/previousZoom:1);
 viewport.scrollTop=top;
 document.querySelector('#zoom-label').textContent=Math.round(state.zoom*100)+'%';
 const bounds=world.getBoundingClientRect();
 const box=selector=>{const element=world.querySelector(selector);if(!element)return null;const r=element.getBoundingClientRect();return {x:(r.left-bounds.left)/state.zoom,y:(r.top-bounds.top)/state.zoom,w:r.width/state.zoom,h:r.height/state.zoom};};
 const input=world.querySelector('.flow-input'),cards=stages.map((_,i)=>box(`[data-section="${i}"] .section-heading`));
 const svg=world.querySelector('.flow-connectors'),paths=[];
 // Labels sit on their line as pills, turned upright on a vertical run that is long enough.
 const status=done=>done==='skipped'?'skipped':done?'done':'pending',labels=[];
 const textWidth=text=>[...text].reduce((sum,char)=>sum+(/[　-鿿]/.test(char)?11:6.4),0)+14;
 const path=(d,state,connection)=>paths.push(`<path class="${state}"${connection?` data-connection="${connection}"`:''} d="${d}" marker-end="url(#flow-arrow-${state})"/>`);
 const label=(text,x,y,state,upright=false)=>{const w=textWidth(text);labels.push(`<g class="flow-label ${state}"${upright?` transform="rotate(90 ${x} ${y})"`:''}><rect x="${x-w/2}" y="${y-8}" width="${w}" height="16" rx="8"/><text x="${x}" y="${y+4}">${text}</text></g>`);};
 // From the right of `a` to the left of `b`, turning at `turn` when they are not level.
 const link=(a,b,text,done,turn,from=a.y+a.h/2,to=b.y+b.h/2,connection)=>{
  const state=status(done);
  if(Math.abs(from-to)<2){path(`M${a.x+a.w} ${from} H${b.x-6}`,state,connection);label(text,(a.x+a.w+b.x-6)/2,from,state);return;}
  path(`M${a.x+a.w} ${from} H${turn} V${to} H${b.x-6}`,state,connection);
  if(Math.abs(from-to)>=textWidth(text)+24)label(text,turn,(from+to)/2,state,true);
  // Starts right of the source card: a pill wider than its run must not slide under that card.
  else label(text,Math.max((a.x+a.w+turn)/2,a.x+a.w+textWidth(text)/2+6),from,state);
 };
 if(input&&cards[0]){
  const entryY=cards[0].y+cards[0].h/2;
  const offset=entryY-input.offsetTop-input.offsetHeight/2;
  input.style.transform=`translateY(${offset}px)`;
  path(`M${input.offsetLeft+input.offsetWidth} ${entryY} H${cards[0].x-6}`,status(!!data.original),'input-preparation');
 }
 for(const [a,b,text,done] of [[cards[0],cards[1],t('common.part'),finished(stages[0])],[cards[2],cards[3],t('common.part'),finished(stages[2])],[cards[4],cards[5],t('workbench.kra'),finished(stages[4])]])
  if(a&&b)link(a,b,text,done);
 if(cards[4]&&cards[9]){
  const assembly=cards[4],maps=cards[9];
  link(assembly,maps,t('workbench.png'),finished(stages[4]),(assembly.x+assembly.w+maps.x-6)/2,
   assembly.y+assembly.h*.75,undefined,'assembly-normal-depth');
 }
 const first=modelStages[0];
 if(cards[5]&&cards[first]&&liveRoute.length){
  const connection=modelConnection(data.run),done=connection.serial&&finished(stages[5]);
  link(cards[5],cards[first],connection.label,done,(cards[5].x+cards[5].w+cards[first].x-6)/2,undefined,undefined,'shadow-'+stages[first].id);
 }
 // Standalone facial and motion work can also follow the latest available head or body model.
 const models=modelStages.filter(index=>cards[index]);
 for(let i=1;i<models.length;i++){
  const source=models[i-1],target=models[i];
  const id=`${rigPanels[source]?.name??stages[source].id}-${stages[target].id}`;
  const connection=modelConnection(data.run,stages[source].id,stages[target].id);
  link(cards[source],cards[target],connection.label,finished(stages[source])&&(connection.serial||finished(stages[target])),
   (cards[source].x+cards[source].w+cards[target].x-6)/2,undefined,undefined,id);
 }
 // The clothing lane hangs off the character preparation, down the left gutter.
 if(cards[0]&&cards[2]){
  const preparation=box('[data-node="0:preparation"]'),collapsed=box('[data-section="0"] .lane-collapsed-body'),from=preparation?preparation.y+40:collapsed?collapsed.y+collapsed.h/2:cards[0].y+cards[0].h+20,x=cards[0].x-34,to=cards[2].y+cards[2].h/2,state=status(!!data.reference);
  path(`M${cards[0].x} ${from} H${x} V${to} H${cards[2].x-6}`,state);
  label(t('workbench.simplified'),x,(from+to)/2,state,to-from>=textWidth(t('workbench.simplified'))+24);
 }
 // Both lanes merge into the assembly, entering its heading side by side.
 if(cards[4]){
  const middle=cards[4].y+cards[4].h/2;
  if(cards[1])link(cards[1],cards[4],t('workbench.base'),finished(stages[1]),cards[4].x-30,undefined,middle-(cards[3]?7:0));
  if(cards[3]){
   const skipped=data.sections[3]?.skipped;
   link(cards[3],cards[4],skipped?t('workbench.skipClothing'):t('workbench.clothing'),skipped?'skipped':finished(stages[3]),cards[4].x-56,
    undefined,middle+(cards[1]?7:0),'clothing-assembly');
  }
 }
 paths.push(...labels);
 svg.setAttribute('viewBox',`0 0 ${world.offsetWidth} ${world.offsetHeight}`);
 svg.innerHTML=`<defs>${['done','pending','skipped'].map(status=>`<marker id="flow-arrow-${status}" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 6 3 0 6" fill="${status==='done'?'#86b7a8':status==='skipped'?'#81919a':'#a7b3c0'}"/></marker>`).join('')}</defs>${paths.join('')}`;
}
// Slides the canvas to another lane; the merge column travels along so it stays in view.
function switchLane(lane) {
 const viewport=document.querySelector('.flow-scroll');
 if(!viewport||lane<0||lane>=laneCount()||lane===state.lane&&!laneAnimation)return;
 const fromTop=viewport.scrollTop,fromShift=state.mergeShift,started=performance.now(),duration=380;
 state.lane=lane;state.canvasTop=0;
 document.querySelectorAll('[data-lane]').forEach(button=>{const active=Number(button.dataset.lane)===lane;button.classList.toggle('active',active);button.setAttribute('aria-pressed',active);});
 const animation=laneAnimation={};viewport.classList.add('animating');
 const frame=now=>{
  if(laneAnimation!==animation)return;
  const t=Math.min(1,(now-started)/duration),ease=t<.5?4*t*t*t:1-(-2*t+2)**3/2;
  state.mergeShift=fromShift+(laneMetrics.tops[lane]-fromShift)*ease;
  connectFlow();
  viewport.scrollTop=fromTop+(laneScrollTop(lane)-fromTop)*ease;
  if(t<1)requestAnimationFrame(frame);else{laneAnimation=null;viewport.classList.remove('animating');connectFlow();viewport.scrollTop=laneScrollTop(lane);state.canvasLeft=viewport.scrollLeft;}
 };
 requestAnimationFrame(frame);
}
function zoomCanvas(value,fit=false) {
 const viewport=document.querySelector('.flow-scroll'),previous=state.zoom;
 const centerX=viewport.scrollLeft+viewport.clientWidth/2,centerY=viewport.scrollTop+viewport.clientHeight/2;
 state.autoHeight=fit;state.zoom=Math.min(1.5,Math.max(.2,value));connectFlow();
 viewport.scrollLeft=fit?0:centerX*state.zoom/previous-viewport.clientWidth/2;
 const [min,max]=laneRange();
 viewport.scrollTop=fit?min:Math.min(max,Math.max(min,centerY*state.zoom/previous-viewport.clientHeight/2));
}
async function openAsset(item,index,stepId) {
 // A KRA is binary: the drawer shows its saved composite, never its bytes as text.
 if(item.kind==='file'&&/\.kra$/i.test(item.path))item={...item,kind:'image'};
 state.stage=index;state.selectedStep=stepId;state.inspect=true;state.asset={...item,execution:assetVersion(item,index,stepId)};
 const selected=state.asset;render();
 if(item.kind==='file') {
  try{const response=await fetch(artifact(item.path,false,selected.execution));if(!response.ok)throw new Error(t('workbench.readOutput'));selected.text=await response.text();}
  catch(error){selected.text=error.message;}
  if(state.asset===selected&&state.inspect)render();
 }
}
let versions, configFiles=[], configDirectory='', configText='', schemaText='', diffText='', configBusy=false;
// What the knowledge browser previews, by extension; anything else is offered for download.
const textFile=/\.(md|markdown|txt|json|jsonc|ya?ml|toml|csv|tsv|[cm]?[jt]s|py|sh|xml|html?|css|ini|log)$/i;
const mediaKind=file=>/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(file)?'image':/\.(mp4|m4v|webm|mov|ogv)$/i.test(file)?'video':/\.(mp3|wav|ogg)$/i.test(file)?'audio':textFile.test(file)?'text':'binary';
const configQuery=file=>`?ref=${encodeURIComponent(state.ref)}&path=${encodeURIComponent(file)}`;
const envEditor=createEnvEditor({get,post,toast,render});
function setConfigBusy(busy) {
 configBusy=busy;
 document.querySelectorAll('.version-bar input,.version-bar select,.config-workspace button,.config-workspace input,[data-action=history]').forEach(node=>{node.disabled=busy;});
}
async function refreshConfigFile() {
 setConfigBusy(true);
 try {await loadConfigFile();render();} catch(error) {toast(error.message);} finally {setConfigBusy(false);}
}
async function loadConfig() {
 if(state.configMode==='env'){await envEditor.load();return;}
 setConfigBusy(true);
 try {
  versions=await get('./api/config/versions?ref='+encodeURIComponent(state.ref));
  if(!versions.git)state.ref='worktree';
  const snapshot=await get('./api/config/files?ref='+encodeURIComponent(state.ref)); configFiles=snapshot.paths;configDirectory=snapshot.directory;
  if(!configFiles.includes(state.file)) state.file=configFiles[0]||'';
  await loadConfigFile();
 } catch(error) { toast(error.message); } finally {setConfigBusy(false);}
}
async function loadConfigFile() {
 configText='';schemaText='';diffText='';
 if(!state.file) {configText=t('workbench.empty');return;}
 if(mediaKind(state.file)==='text')configText=(await get('./api/config/content'+configQuery(state.file))).text;
 // Descriptions live in knowledge; their schemas stay with the code and come from the server.
 if(/\/tools\/[^/]+\/description\.md$/.test(state.file))schemaText=(await get('./api/config/schema?path='+encodeURIComponent(state.file))).text;
 if(state.diff) diffText=(await get('./api/config/diff'+configQuery(state.file)+'&base='+encodeURIComponent(state.base||'HEAD~2'))).text;
}
function markdown(text) {
 // The prototype renders text, headings and code; it never inserts source HTML.
 let inCode=false;
 return text.split('\n').map(line=> {
  if(line.startsWith('```')) {inCode=!inCode;return inCode?'<pre>':'</pre>';}
  if(inCode) return esc(line)+'\n';
  if(!line.trim()) return '';
  const heading=line.match(/^(#{1,4})\s+(.+)/);
  const content=esc(heading?heading[2]:line).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');
  if(heading) return `<h${heading[1].length+1}>${content}</h${heading[1].length+1}>`;
  return `<p${/^[-*] /.test(line)?' class="md-bullet"':''}>${content}</p>`;
 }).join('');
}
function jsonLines(text) {
 return text.split('\n').map((line,i)=>`<div class="code-line"><span class="line-number">${i+1}</span><code>${esc(line).replace(/(&quot;.*?&quot;)(\s*:)?/g,(_,str,colon)=>`<span class="${colon?'json-key':'json-string'}">${str}</span>${colon||''}`).replace(/\b(false|true|null)\b/g,'<span class="json-value">$1</span>')}</code></div>`).join('');
}
// The knowledge files as folders, the way they sit in the directory. A folder whose only
// content is one folder shares its row (prompts / groups). Folders around the selected file
// open by themselves; one the user opened or closed stays so until the page reloads.
function configTree() {
 const scope=file=>file;
 const families=[['part-layering',t('knowledge.partsStage')],['raster-layering',t('knowledge.paint')],['clothing-part-layering',t('knowledge.clothingParts')],['clothing-raster-layering',t('knowledge.clothingPaint')],['character-assembly',t('knowledge.assembly')],['shadow',t('knowledge.shadowStage')],['head-nine-axis',t('knowledge.head')],['body-nine-axis',t('knowledge.body')],['shared',t('knowledge.shared')],['',t('knowledge.other')]];
 const query=state.configFilter.toLowerCase();
 const owned=file=>families.some(([prefix])=>prefix&&scope(file).startsWith(prefix+'/'));
 const count=node=>node.files.length+[...node.folders.values()].reduce((sum,child)=>sum+count(child),0);
 const isOpen=(path,fallback)=>query?true:state.configFolders.get(path)??fallback;
 const fileRow=(file,depth)=>`<button data-config-file="${esc(file)}" class="config-file ${state.file===file?'active':''}" style="--depth:${depth}" title="${esc(file)}">${icon(file.endsWith('.json')?'code':mediaKind(file)==='image'||mediaKind(file)==='video'?'image':'file')}<span>${esc(file.split('/').at(-1))}</span></button>`;
 const folderRows=(node,depth)=>[...[...node.folders].sort(([a],[b])=>a.localeCompare(b)).map(([name,child])=>{
  let label=name;
  while(!child.files.length&&child.folders.size===1){const [[next,inner]]=child.folders;label+=' / '+next;child=inner;}
  return `<details class="config-folder" data-config-folder="${esc(child.path)}" style="--depth:${depth}" ${isOpen(child.path,scope(state.file).startsWith(child.path+'/'))?'open':''}><summary title="${esc(child.path)}">${icon('chevron')}${icon('folder')}<span>${esc(label)}</span><small>${count(child)}</small></summary>${folderRows(child,depth+1)}</details>`;
 }),...node.files.sort().map(file=>fileRow(file,depth))].join('');
 return families.map(([prefix,label])=> {
  const files=configFiles.filter(file=>(prefix?scope(file).startsWith(prefix+'/'):!owned(file))&&(!query||file.toLowerCase().includes(query)));
  if(!files.length)return '';
  const root={path:prefix,folders:new Map(),files:[]};
  for(const file of files){
   let node=root;
   for(const part of scope(file).split('/').slice(prefix?1:0,-1)){
    if(!node.folders.has(part))node.folders.set(part,{path:(node.path?node.path+'/':'')+part,folders:new Map(),files:[]});
    node=node.folders.get(part);
   }
   node.files.push(file);
  }
  const key=prefix||'.',active=prefix?scope(state.file).startsWith(prefix+'/'):!!state.file&&!owned(state.file);
  return `<details class="config-family" data-config-folder="${key}" ${isOpen(key,active)?'open':''}><summary>${icon('chevron')}${icon(prefix==='shared'?'code':'folder')}<span>${label}</span><small>${files.length}</small></summary><div>${folderRows(root,0)}</div></details>`;
 }).join('');
}
// Selecting a file, and remembering a folder the user opened or closed for the next render.
function bindConfigTree() {
 document.querySelectorAll('[data-config-file]').forEach(b=>b.onclick=async()=>{state.file=b.dataset.configFile;await refreshConfigFile();});
 document.querySelectorAll('[data-config-folder]>summary').forEach(summary=>summary.onclick=()=>{if(!state.configFilter)state.configFolders.set(summary.parentElement.dataset.configFolder,!summary.parentElement.open);});
}
function configPage() {
 const tabs=`<nav class="config-mode-tabs" aria-label="${tHtml('nav.configTabs')}"><button data-config-mode="env" class="${state.configMode==='env'?'active':''}">${tHtml('nav.env')}</button><button data-config-mode="files" class="${state.configMode==='files'?'active':''}">${tHtml('nav.knowledge')}</button></nav>`;
 return state.configMode==='env'?`<div class="page-heading config-heading"><div><div class="breadcrumb">${tHtml('nav.space')} ${icon('chevron')}<span>${tHtml('nav.local')}</span></div><h1>${tHtml('nav.config')}</h1><p>${tHtml('nav.intro')}</p></div></div>${tabs}${envEditor.view()}`:tabs+promptConfigPage();
}
function configPreview(currentFile) {
 const kind=mediaKind(state.file),raw='./api/config/raw'+configQuery(state.file);
 if(kind==='image')return `<div class="media-preview"><img src="${raw}" alt="${esc(currentFile)}"></div>`;
 if(kind==='video')return `<div class="media-preview"><video src="${raw}" controls preload="metadata"></video></div>`;
 if(kind==='audio')return `<div class="media-preview"><audio src="${raw}" controls preload="metadata"></audio></div>`;
 if(kind==='binary')return `<div class="empty-diff">${icon('info')}${tHtml('knowledge.unsupported')}<a class="button" href="${raw}" download="${esc(currentFile)}">${tHtml('knowledge.download')}</a></div>`;
 return /\.(md|markdown)$/i.test(currentFile)?markdown(configText):`<pre>${esc(configText)}</pre>`;
}
function promptConfigPage() {
 const isTool=/\/tools\/[^/]+\/description\.md$/.test(state.file), currentFile=state.file.split('/').at(-1)||'', toolName=isTool?state.file.split('/').at(-2):currentFile;
 const kind=mediaKind(state.file), type=isTool?t('common.description'):kind==='text'?(currentFile.split('.').at(-1)||'TEXT').toUpperCase():kind.toUpperCase();
 const sourceRefs=['worktree',...new Set(['origin/main','upstream/main',...(versions?.branches||[])].filter(ref=>versions?.branches?.includes(ref)))];
 const versionBar=versions?.git?`<div class="version-bar"><span class="version-label">${icon('branch')}${tHtml('knowledge.version')}</span><select id="config-ref" aria-label="${tHtml('knowledge.knowledgeVersion')}">${sourceRefs.map(ref=>`<option value="${esc(ref)}" ${ref===state.ref?'selected':''}>${ref==='worktree'?tHtml('knowledge.worktree'):esc(ref)}</option>`).join('')}${versions.commits.filter(c=>c.sha===state.ref).map(c=>`<option selected value="${c.sha}">${c.short}</option>`).join('')}</select><span class="version-sha">${versions.commits[0]?.short||'…'}</span><span class="version-description">${state.ref==='worktree'?tHtml('knowledge.local'):tHtml('knowledge.snapshot')}</span><span class="spacer"></span><label class="diff-toggle"><input type="checkbox" id="config-diff" ${state.diff?'checked':''}>${tHtml('knowledge.diff')}</label><select id="config-base" aria-label="${tHtml('knowledge.baseRef')}">${versions.commits.slice(1).map((c,i)=>`<option value="${c.sha}" ${(state.base?state.base===c.sha:i===1)?'selected':''}>${tHtml('knowledge.compareBase', { short: c.short })} ${esc(c.title.slice(0,32))}</option>`).join('')}</select></div>`
  :`<div class="version-bar"><span class="version-label">${icon('folder')}${tHtml('knowledge.folder')}</span><span class="version-description">${tHtml('knowledge.noGit')}</span></div>`;
 const diffing=state.diff&&versions?.git;
 return `<div class="page-heading config-heading"><div><div class="breadcrumb">${tHtml('knowledge.space')} ${icon('chevron')}<span>${tHtml('knowledge.knowledge')}</span></div><h1>${tHtml('knowledge.pipeline')} <span class="subtitle-tag">${tHtml('knowledge.readonly')}</span></h1><p>${tHtml('knowledge.browseKnowledge')}<code>${esc(configDirectory)}</code>${tHtml('knowledge.changeFolder')}</p></div>${versions?.git?`<button class="button" data-action="history">${icon('history')}${tHtml('knowledge.history')}</button>`:''}</div>
 ${versionBar}
 <div class="config-workspace"><aside class="config-tree"><div class="pane-title"><h3>${tHtml('knowledge.knowledge')}</h3><span class="count-badge">${configFiles.length}</span></div><div class="tree-search">${icon('search')}<input id="config-search" value="${esc(state.configFilter)}" placeholder="${tHtml('knowledge.searchHint')}" aria-label="${tHtml('knowledge.searchKnowledge')}"></div><div class="config-tree-scroll">${configTree()}</div><div class="config-tree-footer">${icon('lock')}${tHtml('knowledge.browseOnly')}</div></aside>
 <section class="config-content"><div class="config-file-heading"><div class="config-file-icon">${icon(isTool?'code':kind==='image'||kind==='video'?'image':'file')}</div><div><h2>${esc(toolName)}</h2><code>${esc(state.file.replace(/\/description\.md$/,''))}</code></div><span class="spacer"></span><span class="small-tag">${esc(type)}</span></div><div class="config-tabs"><button class="active">${icon(diffing?'branch':'eye')}${diffing?tHtml('knowledge.difference'):tHtml('knowledge.preview')}</button><span>${tHtml('knowledge.versionFile')}</span></div>
 ${diffing?`<div class="diff-content">${diffText?diffText.split('\n').map(line=>`<pre class="${line.startsWith('+')?'addition':line.startsWith('-')?'deletion':''}">${esc(line)}</pre>`).join(''):`<div class="empty-diff">${icon('check')}${tHtml('knowledge.unchanged')}</div>`}</div>`:`<div class="config-pair"><article class="markdown-panel"><header><span>${icon('file')}${esc(currentFile)}</span><small>${esc(type)}</small></header><div class="markdown-body">${configPreview(currentFile)}</div></article>${schemaText?`<article class="schema-panel"><header><span>${icon('code')}schema.json</span><small>${tHtml('knowledge.schema')}</small></header><div class="code-body">${jsonLines(schemaText)}</div></article>`:''}</div>`}
 <div class="config-content-footer">${icon('info')}${tHtml('knowledge.schemaHint')}</div></section></div>`;
}
function render() {
 const focused=document.activeElement;
 const focusId=focused?.id;
 const selection=focused?.tagName==='INPUT'&&focused.type==='text'?[focused.selectionStart,focused.selectionEnd]:null;
 const previous=document.querySelector('.flow-scroll');
 // The vertical position is kept relative to the focused lane, which may move as cards change.
 if(previous){state.canvasLeft=previous.scrollLeft;state.canvasTop=previous.scrollTop-laneScrollTop();}
 const treeScroll=Object.fromEntries([...document.querySelectorAll('[data-tree-scroll]')].map(node=>[node.dataset.treeScroll,node.scrollTop]));
 const outputScroll=document.querySelector('.output-scroll')?.scrollTop||0;
 document.querySelectorAll('[data-details]').forEach(node=>state.details.set(node.dataset.details,node.open));
 flowObserver?.disconnect();
 const archive=data.run?.archive;
 morph(document.querySelector('#app'),header()+`<main class="main ${state.page==='config'?'config-page':!archive&&state.page==='preview'?'preview-main':'project-main'}">${state.page==='config'?configPage():state.loading||state.loadError?taskLoading():archive?archivePage():state.page==='preview'?graph():projectPage()}</main>`);
 bind();setConfigBusy(configBusy);
 updateRigPanels();
 if(state.page==='config'&&state.configMode==='env')envEditor.bind();
 document.querySelectorAll('[data-details]').forEach(node=>{if(state.details.has(node.dataset.details))node.open=state.details.get(node.dataset.details);});
 loadVideoCovers(document.querySelector('#app'));
 // A run that newly stops opens its notice once; closing it afterwards sticks.
 const stopped=['failed','blocked','interrupted'].includes(data.status);
 if(stopped&&state.noticeStatus!==data.status){const notice=document.querySelector('[data-details="run-notice"]');if(notice){notice.open=true;state.details.set('run-notice',true);}}
 state.noticeStatus=data.status;
 saveView();
 if(focusId&&focused&&!focused.isConnected){const replacement=document.getElementById(focusId);replacement?.focus({preventScroll:true});if(selection&&replacement?.tagName==='INPUT')replacement.setSelectionRange(...selection);}
 const output=document.querySelector('.output-scroll');if(output)output.scrollTop=outputScroll;
 if(!archive&&state.page==='preview'&&state.name&&!state.loading&&!state.loadError) {
  connectFlow();
  const viewport=document.querySelector('.flow-scroll');viewport.scrollLeft=state.canvasLeft;
  const [min,max]=laneRange();viewport.scrollTop=laneAnimation?viewport.scrollTop:Math.min(max,Math.max(min,min+state.canvasTop));
  document.querySelectorAll('[data-tree-scroll]').forEach(node=>{node.scrollTop=treeScroll[node.dataset.treeScroll]||0;});
  flowObserver=new ResizeObserver(connectFlow);flowObserver.observe(document.querySelector('.flow-world'));flowObserver.observe(viewport);
  // A map can move down as shadow files load without changing the overall world height.
  document.querySelectorAll('.flow-shadow-branches>.section-lane').forEach(node=>flowObserver.observe(node));
 }
}
const resolutions = ['1K', '2K', '3K', '4K'];
function executionRangeFields(from,to) {
 const options=selected=>runnableStages.map(stage=>`<option value="${stage.id}" ${stage.id===selected?'selected':''} data-i18n="stage.${esc(stage.id)}"></option>`).join('');
 return `<label class="field-label" for="task-from" data-i18n="taskDialog.from"></label><select id="task-from" name="from" required><option value="" disabled data-i18n="taskDialog.chooseFrom"></option>${options(from)}</select><label class="field-label" for="task-to" data-i18n="taskDialog.to"></label><select id="task-to" name="to" required><option value="" disabled data-i18n="taskDialog.chooseTo"></option>${options(to)}</select>`;
}
function executionFields(run) {
 const size=run?.size??resolutions[0];
 return `<label class="field-label" for="task-standard" data-i18n="taskDialog.pose"></label>
 <select id="task-standard" name="standard" aria-describedby="task-standard-note">
   <option value="" disabled ${run?.standard===undefined?'selected':''} data-i18n="${run?'taskDialog.unknownPose':'taskDialog.choosePose'}"></option>
   <option value="true" ${run?.standard===true?'selected':''} data-i18n="taskDialog.standard"></option>
   <option value="false" ${run?.standard===false?'selected':''} data-i18n="taskDialog.keep"></option>
 </select>
 <p id="task-standard-note" class="pose-detail" data-i18n="taskDialog.poseHint"></p>
 <label class="standard-option live-option"><div><b data-i18n="taskDialog.autoRig"></b><p data-i18n="taskDialog.autoHint"></p></div><input type="checkbox" name="live" ${run?.live?'checked':''} role="switch" data-i18n-aria="taskDialog.autoRig" aria-describedby="task-live-note"></label><p id="task-live-note" class="live-detail" aria-live="polite"></p>
 <label class="field-label" for="task-clothing" data-i18n="taskDialog.split"></label>
 <select id="task-clothing" name="clothingMode" aria-describedby="task-clothing-note"><option value="auto" data-i18n="taskDialog.detect"></option><option value="off" ${run?.clothingMode==='off'?'selected':''} data-i18n="taskDialog.off"></option></select>
 <p id="task-clothing-note" class="dialog-note"><span data-i18n="taskDialog.splitHint"></span><span data-i18n="${data.clothingModeLocked&&run?'taskDialog.locked':'taskDialog.editable'}"></span></p>
 <label class="standard-option"><div><b data-i18n="taskDialog.maps"></b><p data-i18n="taskDialog.mapsHint"></p></div><input type="checkbox" name="normalDepth" ${!!run?.normalDepth?'checked':''} role="switch" data-i18n-aria="taskDialog.maps"></label>
 <label class="field-label" for="task-size" data-i18n="taskDialog.resolution"></label><select id="task-size" name="size" aria-describedby="task-size-note">${resolutions.map(value=>`<option value="${value}" ${value===size?'selected':''}>${value}</option>`).join('')}<option value="follow" data-i18n="taskDialog.followSize"></option></select><p id="task-size-note" class="dialog-note" role="status" hidden></p>
 <label class="field-label" for="task-jobs" data-i18n="taskDialog.jobs"></label><input id="task-jobs" name="jobs" type="number" min="1" required value="${run?.jobs||3}">`;
}
async function bindUpscaleEnvironment(form) {
 const choices=[...form.elements.size.options].filter(option=>option.value!==resolutions[0]);
 const note=form.querySelector('#task-size-note');
 for(const option of choices)option.disabled=true;
 note.hidden=false;setText(note,'taskDialog.check');
 const availability=await get('./api/upscale-environment').catch(()=>({supported:false}));
 if(!form.isConnected)return;
 if(availability.supported){
  for(const option of choices)option.disabled=false;
  note.hidden=true;
 }else{
  bindLabel(note,()=>{note.textContent=(availability.reason||t('taskDialog.checkFailed'))+t('taskDialog.only');});
 }
}
function bindExecutionFields(form,run) {
 let rangeEdited=false;
 const update=()=>{
  const {from:fromField,to:toField,clothingMode}=form.elements;
  const clothesOff=clothingMode.value==='off';
  for(const option of fromField.options)option.disabled=clothesOff&&option.value.startsWith('clothing-');
  if(clothesOff&&fromField.value.startsWith('clothing-')){fromField.value='';rangeEdited=true;}
  const from=fromField.value;
  const startupLocked=form.hasAttribute('data-startup-locked');
  const {standard,live}=form.elements;
  standard.disabled=startupLocked||from!=='part-layering';
  standard.required=!standard.disabled;
  const created=form.id==='new-task-form'&&startupLocked;
  clothingMode.disabled=created||form.id==='task-options-form'&&data.clothingModeLocked===true;
  live.disabled=created;
  let to=form.elements.to.value;
  if(!rangeEdited){
   const changed=live.checked!==(run?.live===true);
   to=defaultTaskEnd(from,run?.to,changed?live.checked:undefined,liveRoute);
  }
  for(const option of toField.options)option.disabled=routeIndex(option.value)<routeIndex(from)||clothesOff&&option.value.startsWith('clothing-');
  if(clothesOff&&to.startsWith('clothing-')){to='';rangeEdited=true;}
  if(to&&routeIndex(to)<routeIndex(from)){to=from;rangeEdited=true;}
  toField.value=to;
  const includesMask=from&&to&&routeIndex(from)<=routeIndex('shadow')&&routeIndex(to)>=routeIndex('shadow');
  form.elements.normalDepth.disabled=!includesMask||to==='normal-depth';
  form.elements.size.disabled=startupLocked;
  const detail=form.querySelector('.live-detail');
  bindLabel(detail,()=>{detail.textContent=modelConnection({from,to,live:live.checked}).detail+t('common.period');});
 };
 form.querySelectorAll('[name=from],[name=to]').forEach(select=>select.onchange=()=>{
  rangeEdited=true;
  update();
 });
 form.elements.clothingMode.onchange=update;
 form.elements.standard.onchange=update;
 form.elements.live.onchange=update;update();
 return {rangeEdited:()=>rangeEdited,update};
}
function showRunOptions() {
 const dialog=document.querySelector('#new-task'),run=data.run,from=run?.from||'part-layering',to=run?.to||'shadow';
 const displayName=tasks.find(task=>task.name===state.name)?.displayName||'';
 dialog.innerHTML=`<div class="modal-heading"><div><h2></h2><p data-i18n="taskDialog.fixed"></p></div><button class="icon-button" data-i18n-aria="studio.close" data-close>${icon('close')}</button></div>
 <form id="task-options-form" data-startup-locked><div class="new-task-columns"><div>${data.original?`<img class="resume-reference" src="${artifact(data.original)}" data-i18n-alt="taskDialog.original">`:''}<label class="field-label" for="task-name" data-i18n="taskDialog.taskName"></label><input id="task-name" value="${esc(state.name)}" readonly><label class="field-label" for="task-displayName" data-i18n="taskDialog.displayName"></label><input id="task-displayName" name="displayName" value="${esc(displayName)}">${executionRangeFields(from,to)}<p class="dialog-note" data-i18n="taskDialog.continue"></p></div><div>${executionFields(run)}
 <label class="field-label" for="task-krita" data-i18n="taskDialog.krita"></label><div class="path-field"><input id="task-krita" name="krita" value="${esc(run?.krita||'')}"><button type="button" class="button" data-task-pick="krita" data-i18n="taskDialog.browse"></button></div>
 <label class="field-label" for="task-knowledge" data-i18n="taskDialog.taskKnowledge"></label><div class="path-field"><input id="task-knowledge" name="knowledge" value="${esc(run?.knowledge||'')}" data-i18n-placeholder="taskDialog.defaultKnowledge"><button type="button" class="button" data-task-pick="knowledge" data-i18n="taskDialog.browse"></button></div>
 <p class="dialog-note" data-i18n="taskDialog.paths"></p></div></div>
 <p class="form-error" role="alert"></p><div class="modal-footer"><span data-i18n="taskDialog.saveHint"></span><button type="button" class="button" data-close data-i18n="taskDialog.cancel"></button><button class="primary" type="submit" data-i18n="taskDialog.save"></button></div></form>`;
 setText(dialog.querySelector('h2'),'taskDialog.options',{ value: state.name });
 translateElements(dialog);dialog.showModal();dialog.querySelectorAll('[data-close]').forEach(button=>button.onclick=()=>dialog.close());
 const form=dialog.querySelector('form'),{rangeEdited}=bindExecutionFields(form,run);
 form.querySelectorAll('[data-task-pick]').forEach(button=>button.onclick=async()=>{
  const field=form.elements[button.dataset.taskPick];
  const path=await settings.pick({kind:field.name==='krita'?'file':'dir',path:field.value.trim(),titleKey:field.name==='krita'?'taskDialog.pickKrita':'taskDialog.pickKnowledge'});
  if(path)field.value=path;
 });
 form.onsubmit=async event=>{
  event.preventDefault();const button=form.querySelector('[type=submit]');button.disabled=true;form.querySelector('.form-error').textContent='';
  try{
   const payload={name:state.name};
   if(form.elements.krita.value.trim()!==(run?.krita||''))payload.krita=form.elements.krita.value.trim();
   if(form.elements.knowledge.value.trim()!==(run?.knowledge||''))payload.knowledge=form.elements.knowledge.value.trim();
   if(form.elements.displayName.value.trim()!==displayName)payload.displayName=form.elements.displayName.value.trim();
   const liveChanged=form.elements.live.checked!==(run?.live===true);
   if(rangeEdited()&&(liveChanged||form.elements.from.value!==from||form.elements.to.value!==to)){payload.from=form.elements.from.value;payload.to=form.elements.to.value;}
   if(liveChanged)payload.live=form.elements.live.checked;
   if(!form.elements.clothingMode.disabled&&form.elements.clothingMode.value!==(run?.clothingMode||'auto'))payload.clothingMode=form.elements.clothingMode.value;
   if(!form.elements.normalDepth.disabled&&form.elements.normalDepth.checked!==!!run?.normalDepth)payload.normalDepth=form.elements.normalDepth.checked;
   if(Number(form.elements.jobs.value)!==(run?.jobs||3))payload.jobs=Number(form.elements.jobs.value);
   await post('task-options',payload);dialog.close();await refreshTask(true);toast(t('taskDialog.saved'));
  }catch(error){form.querySelector('.form-error').textContent=error.message;}finally{button.disabled=false;}
 };
}
function showNew() {
 const dialog=document.querySelector('#new-task');state.uploaded=null;
 dialog.innerHTML=`<div class="modal-heading"><div><h2 data-i18n="taskDialog.new"></h2><p data-i18n="taskDialog.intro"></p></div><button class="icon-button" data-i18n-aria="studio.close" data-close>${icon('close')}</button></div>
 <form id="new-task-form"><div class="new-task-columns"><div><label class="field-label" data-i18n="taskDialog.reference"></label><label class="upload-zone" id="upload-zone"><input id="image-input" type="file" accept="image/png,image/jpeg,image/webp" hidden><span class="upload-icon">${icon('upload')}</span><b data-i18n="taskDialog.upload"></b><p data-i18n="taskDialog.formats"></p></label><label class="field-label" for="task-image" data-i18n="taskDialog.server"></label><input id="task-image" name="image" data-i18n-placeholder="taskDialog.path"><label class="field-label" for="task-name" data-i18n="taskDialog.taskName"></label><input id="task-name" name="name" required maxlength="128" pattern="[\\p{L}\\p{N}][\\p{L}\\p{N}._\\-]{0,127}" data-i18n-title="taskDialog.nameRule" data-i18n-placeholder="taskDialog.name"><label class="field-label" for="task-displayName" data-i18n="taskDialog.displayName"></label><input id="task-displayName" name="displayName" data-i18n-placeholder="taskDialog.optional">${executionRangeFields('part-layering','shadow')}<p class="dialog-note" id="task-location"></p></div><div>${executionFields()}</div></div><p class="form-error" role="alert"></p><div class="modal-footer"><span data-i18n="taskDialog.background"></span><button type="button" class="button" data-close data-i18n="taskDialog.cancel"></button><button class="primary" type="submit" data-i18n="taskDialog.create"></button></div></form>`;
 setText(dialog.querySelector('#task-location'),'taskDialog.location',{ directory: state.directory });
 translateElements(dialog);dialog.showModal();dialog.querySelectorAll('[data-close]').forEach(button=>button.onclick=()=>dialog.close());
 let previewURL,created=false;
 const upload=file=>{if(created)return;if(!file?.type.startsWith('image/'))return toast(t('taskDialog.image'));if(file.size>20*1024*1024)return toast(t('taskDialog.limit'));state.uploaded=file;if(previewURL)URL.revokeObjectURL(previewURL);previewURL=URL.createObjectURL(file);const zone=dialog.querySelector('#upload-zone');zone.classList.add('has-image');zone.style.backgroundImage=`url("${previewURL}")`;setText(zone.querySelector('b'),null,file.name);};
 dialog.querySelector('#image-input').onchange=event=>upload(event.target.files[0]);const zone=dialog.querySelector('#upload-zone');zone.ondragover=event=>event.preventDefault();zone.ondrop=event=>{event.preventDefault();upload(event.dataTransfer.files[0]);};
 dialog.addEventListener('close',()=>{if(previewURL)URL.revokeObjectURL(previewURL);},{once:true});
 const form=dialog.querySelector('form'),{update}=bindExecutionFields(form);
 void bindUpscaleEnvironment(form);
 form.onsubmit=async event=>{
  event.preventDefault();const fields=new FormData(form),button=form.querySelector('[type=submit]');button.disabled=true;form.querySelector('.form-error').textContent='';
  try{
   const payload={name:fields.get('name').trim(),displayName:fields.get('displayName').trim(),from:fields.get('from'),to:fields.get('to'),jobs:Number(fields.get('jobs'))};
   if(!form.elements.normalDepth.disabled)payload.normalDepth=fields.get('normalDepth')==='on';
   if(!created){
    const initial={...payload,image:fields.get('image'),size:fields.get('size'),live:fields.get('live')==='on',clothingMode:fields.get('clothingMode')};
    const standard=fields.get('standard');
    if(standard==='true'||standard==='false')initial.standard=standard==='true';
    if(state.uploaded)initial.upload=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(state.uploaded);});
    await settings.withSoftware(selected=>post('tasks',{...initial,...selected}));
    created=true;form.elements.name.readOnly=true;form.elements.image.disabled=true;form.querySelector('#image-input').disabled=true;
    form.setAttribute('data-startup-locked','');update();
   }
   state.name=payload.name;rememberTask(state.directory,state.name);setText(button,'taskDialog.starting');await settings.withSoftware(selected=>post('start',{...payload,...selected}));dialog.close();await refreshTask(true);toast(t('taskDialog.startedTask'));
  }catch(error){form.querySelector('.form-error').textContent=error.message;if(created){setText(button,'taskDialog.retryStart');await refreshTask(true);}}finally{button.disabled=false;}
 };
}
function showFiles() {
 const dialog=document.querySelector('#directory-dialog');dialog.innerHTML=`<div class="modal-heading"><div><h2></h2><p data-i18n="taskDialog.filesHint"></p></div><button class="icon-button" data-i18n-aria="studio.close" data-close>${icon('close')}</button></div><input id="file-filter" data-i18n-placeholder="taskDialog.filter" data-i18n-aria="taskDialog.filterFiles"><div class="all-files"></div>`;
 const listing=filter=>{
  const matched=data.files.filter(path=>path.toLowerCase().includes(filter.toLowerCase()));
  const listing=processFileList(matched,[''],data.fileVersions);
  const shown=listing.folders.flatMap(folder=>folder.files);
  dialog.querySelector('.all-files').innerHTML=`<p></p>`+shown.map(path=>`<button data-open-file="${esc(path)}">${icon(path.endsWith('.kra')?'layers':'file')}<span>${esc(path)}</span></button>`).join('');
  setText(dialog.querySelector('.all-files p'),'taskDialog.matches',{matched:matched.length,shown:shown.length});
  dialog.querySelectorAll('[data-open-file]').forEach(button=>button.onclick=()=>{const path=button.dataset.openFile,index=Math.max(0,stages.findIndex(stage=>path.startsWith(stage.id+'/')));dialog.close();if(path.endsWith('.kra'))window.open(artifact(path),'_blank','noopener');else openAsset({path,fromFiles:true,label:path.split('/').at(-1),kind:/\.(png|jpe?g|webp|svg)$/i.test(path)?'image':'file'},index,'step01');});
 };
 setText(dialog.querySelector('h2'),'taskDialog.allFiles',{ value: state.name });
 translateElements(dialog);dialog.showModal();dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.querySelector('#file-filter').oninput=e=>listing(e.target.value);listing('');
}
function showHistory() {
 const dialog=document.querySelector('#directory-dialog');dialog.innerHTML=`<div class="modal-heading"><div><h2 data-i18n="knowledge.history"></h2><p data-i18n="taskDialog.historyHint"></p></div><button class="icon-button" data-i18n-aria="studio.close" data-close>${icon('close')}</button></div><div class="commit-list">${(versions?.commits||[]).map((c,i)=>`<button data-commit="${c.sha}"><span class="commit-node">${icon('branch')}</span><div><b>${esc(c.title)}</b><small>${c.short}${i===0?'<span data-i18n="taskDialog.headCommit"></span>':''}</small></div>${icon('chevron')}</button>`).join('')}</div>`;translateElements(dialog);dialog.showModal();dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.querySelectorAll('[data-commit]').forEach(b=>b.onclick=async()=>{state.ref=b.dataset.commit;dialog.close();await loadConfig();render();});
}
function selectStage(index) {
 state.stage=index;state.selectedStep=defaultStep(index);
 state.asset=null;state.inspect=false;state.page='preview';state.autoHeight=true;
 // A lane stage brings its lane into focus; the merge stages keep the current one.
 if(laneOf(index)>=0){state.lane=laneOf(index);laneAnimation=null;}
 updateViewURL();render();
 focusPreviewStep();
}
function focusPreviewStep() {
 const viewport=document.querySelector('.flow-scroll');
 const preview=rigPanels[state.stage]?`[data-${rigPanels[state.stage].name}-preview]`:`[data-kra-preview="${state.stage}"]`;
 const node=document.querySelector(preview)||document.querySelector(`[data-node="${state.stage}:${state.selectedStep}"]`);
 if(!viewport||!node)return;
 viewport.scrollLeft+=node.getBoundingClientRect().left-viewport.getBoundingClientRect().left-12;
 viewport.scrollTop=laneScrollTop();state.canvasLeft=viewport.scrollLeft;state.canvasTop=0;
}
function updateViewURL() {
 const url=new URL(location.href);
 url.searchParams.set('page',state.page);url.searchParams.set('stage',state.stage);
 if(state.name)url.searchParams.set('name',state.name);
 history.replaceState(null,'',url);
}
const wheelBound=new WeakSet();
// The inner list that scrolls vertically under `target`, if any: it keeps its own vertical gestures.
function innerScroller(target,viewport) {
 for(let node=target;node&&node!==viewport;node=node.parentElement)
  if(node.matches('.inline-tree-rows')||(node.scrollHeight>node.clientHeight+1&&/auto|scroll/.test(getComputedStyle(node).overflowY)))return node;
 return null;
}
// Whether (x, y) lies on rendered text: a drag that starts there selects the text instead of panning.
function onText(x,y) {
 let node=document.caretRangeFromPoint?.(x,y)?.startContainer;
 if(!node&&document.caretPositionFromPoint)node=document.caretPositionFromPoint(x,y)?.offsetNode;
 if(node?.nodeType!==Node.TEXT_NODE||!node.textContent.trim())return false;
 // The caret APIs return the nearest text even beside it, so require the point inside the text's own boxes.
 const range=document.createRange();range.selectNodeContents(node);
 return [...range.getClientRects()].some(box=>x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom);
}
function bind() {
 document.querySelectorAll('[data-cubism-export]').forEach(button => {
  button.onclick = () => openCubismExport(taskParams(), state.name, toast);
 });
 const select=document.querySelector('#task-select');
 if(select)select.onchange=async()=>{
  state.name=select.value;rememberTask(state.directory,state.name);
  state.inspect=false;state.asset=null;state.canvasLeft=0;state.canvasTop=0;
  state.loading=true;state.loadError=null;applySnapshot({files:[],sections:[]});render();
  const url=new URL(location.href);url.searchParams.set('name',state.name);history.replaceState(null,'',url);
  try{await refreshTask(true);}catch(error){toast(t('taskDialog.readFailed')+error.message);}
 };
 document.querySelectorAll('[data-step-toolbar]').forEach(b=>b.onclick=async()=>{
  const action=b.dataset.stepToolbar,targets=recoverySteps(stepTargets(),action);
  if(!data.run){if(action==='continue')showRunOptions();return;}
  if(action==='retry'&&!confirm(t('taskDialog.confirmRetry', { value: targets.map(stepLabel).join('\n') })))return;
  b.disabled=true;
  try{const result=await settings.withSoftware(selected=>post('task-action',{name:state.name,action,...selected}));toast(result.message+t('taskDialog.restarted'));await refreshTask(true);}
  catch(error){toast(error.message);b.disabled=false;}
 });
 document.querySelectorAll('[data-page]').forEach(b=>b.onclick=async()=>{state.page=b.dataset.page;updateViewURL();if(state.page==='config')await loadConfig();render();});
 document.querySelectorAll('[data-stage]').forEach(b=>b.onclick=()=>selectStage(Number(b.dataset.stage)));
 document.querySelectorAll('[data-copy-error]').forEach(b=>b.onclick=async()=>{
  try{await navigator.clipboard.writeText(b.dataset.copyError);}
  // The clipboard API needs a secure origin; a LAN address falls back to a hidden textarea.
  catch{const area=Object.assign(document.createElement('textarea'),{value:b.dataset.copyError});document.body.append(area);area.select();document.execCommand('copy');area.remove();}
  const title=b.title;b.innerHTML=icon('check');b.title=t('taskDialog.copied');setTimeout(()=>{b.innerHTML=icon('copy');b.title=title;},1200);
 });
 document.querySelectorAll('[data-step]').forEach(b=>b.onclick=()=>{const [index,step]=b.dataset.step.split(':'),i=Number(index);const item=available(stepArtifacts[i][step])[0];if(item)openAsset(item,i,step);else{state.stage=i;state.selectedStep=step;state.asset=null;state.inspect=true;render();}});
 document.querySelectorAll('[data-asset]').forEach(b=>b.onclick=()=>openAsset(assetLookup.get(b.dataset.asset),Number(b.dataset.assetStage),b.dataset.assetStep));
 const toggle=(set,key)=>{set.has(key)?set.delete(key):set.add(key);render();};
 document.querySelectorAll('[data-section-toggle]').forEach(b=>b.onclick=()=>toggle(state.collapsedSections,Number(b.dataset.sectionToggle)));
 document.querySelectorAll('[data-step-toggle]').forEach(b=>b.onclick=()=>toggle(state.collapsedSteps,b.dataset.stepToggle));
 document.querySelectorAll('[data-tree-group]').forEach(b=>b.onclick=()=>{const index=b.dataset.treeStage;groupViews[index].selected=b.dataset.treeGroup;state.inspect=false;render();});
 document.querySelectorAll('[data-tree-expand]').forEach(b=>b.onclick=()=>{const view=groupViews[b.dataset.treeStage],id=b.dataset.treeExpand;view.expanded.has(id)?view.expanded.delete(id):view.expanded.add(id);render();});
 document.querySelectorAll('[data-expand-all]').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.expandAll),view=groupViews[i];view.depth=-1;view.search='';view.expanded=new Set(flat(sectionTree(i)).filter(node=>node.groups?.length).map(node=>node.id));render();});
 document.querySelectorAll('[data-tree-depth]').forEach(select=>select.onchange=()=>{groupViews[select.dataset.treeDepth].depth=Number(select.value);render();});
 document.querySelectorAll('[data-tree-search]').forEach(input=>input.oninput=()=>{const i=input.dataset.treeSearch,position=input.selectionStart;groupViews[i].search=input.value;render();const next=document.querySelector(`[data-tree-search="${i}"]`);next.focus({preventScroll:true});next.setSelectionRange(position,position);});
 document.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=> {
  const action=b.dataset.action;
  if(action==='new')showNew();
  else if(action==='run')showRunOptions();
  else if(action==='run-options')showRunOptions();
  else if(action==='files')showFiles();
  else if(action==='stop'){b.disabled=true;post('stop',{name:state.name}).then(result=>{toast(result.message);return refreshTask(true);}).catch(error=>{toast(error.message);b.disabled=false;});}
  else if(action==='settings')settings.show();
  else if(action==='history')showHistory();
  else if(action==='dismiss-update'){try{localStorage.setItem(dismissedKey,appVersion.latest);}catch{}render();}
  else if(action==='close-inspector'){state.inspect=false;render();}
  else if(action==='zoom-in')zoomCanvas(state.zoom+.1);
  else if(action==='zoom-out')zoomCanvas(state.zoom-.1);
  else if(action==='zoom-reset')zoomCanvas(1);
  else if(action==='zoom-fit')zoomCanvas(1,true);
 });
 const compare=document.querySelector('#compare-reference');if(compare)compare.onchange=()=>{state.compare=compare.checked;render();};
 const viewport=document.querySelector('.flow-scroll');if(viewport){
  // Plain wheel browses sideways (the usual direction); Ctrl/⌘ + wheel moves between the lanes.
  // An inner list under the pointer keeps its own plain wheel. The viewport survives refreshes (dom-morph), so its listeners are added once.
  if(!wheelBound.has(viewport)){
   wheelBound.add(viewport);
   let wheelTotal=0,wheelAt=0,wheelRest=0;
   viewport.addEventListener('wheel',event=>{
    const delta=event.deltaY*(event.deltaMode===1?20:event.deltaMode===2?viewport.clientHeight:1);
    if(event.ctrlKey||event.metaKey){
     // Also keeps the browser from zooming the page.
     event.preventDefault();
     const dy=delta,[min,max]=laneRange();
     // A lane taller than the viewport scrolls through first, then hands over to the next lane.
     if(!laneAnimation&&(dy>0?viewport.scrollTop<max-1:viewport.scrollTop>min+1)){viewport.scrollTop=Math.min(max,Math.max(min,viewport.scrollTop+dy));wheelTotal=0;return;}
     const now=performance.now();
     if(now-wheelAt>250)wheelTotal=0;
     wheelAt=now;wheelTotal+=dy;
     // One switch per gesture: a trackpad keeps sending events after the slide starts.
     if(laneAnimation||now<wheelRest||Math.abs(wheelTotal)<40)return;
     wheelTotal=0;wheelRest=now+600;switchLane(state.lane+Math.sign(dy));
     return;
    }
    if(Math.abs(event.deltaX)>=Math.abs(event.deltaY)||innerScroller(event.target,viewport))return;
    if(viewport.scrollWidth<=viewport.clientWidth)return;
    event.preventDefault();viewport.scrollLeft+=delta;
   },{passive:false});
   viewport.addEventListener('keydown',event=>{
    if(event.target!==viewport)return;
    const step={ArrowUp:-1,PageUp:-1,ArrowDown:1,PageDown:1}[event.key];
    if(step&&laneCount()>1){event.preventDefault();switchLane(state.lane+step);}
   });
  }
  // Drags and swipes: sideways pans; up or down slides to the other lane once past the lane's own range.
  // Touch leaves sideways swipes to the browser (touch-action: pan-x) and vertical ones on inner lists to the list.
  // A mouse drag that starts on text selects it and never pans; one that starts elsewhere pans and never selects.
  let drag;
  viewport.onpointerdown=e=>{
   const touch=e.pointerType!=='mouse';
   if(e.button!==0||e.target.closest('button,a,input,select,summary,.inline-tree-rows')||touch&&innerScroller(e.target,viewport))return;
   if(!touch&&onText(e.clientX,e.clientY)){
    viewport.classList.add('selecting');
    addEventListener('pointerup',()=>viewport.classList.remove('selecting'),{once:true});
    return;
   }
   // A touch on selected text adjusts the selection.
   if(touch&&!getSelection().isCollapsed&&viewport.contains(getSelection().anchorNode))return;
   drag={x:e.clientX,y:e.clientY,left:viewport.scrollLeft,top:viewport.scrollTop,axis:null,touch,id:e.pointerId};
  };
  viewport.onselectstart=e=>{if(drag||laneAnimation)e.preventDefault();};
  viewport.onpointermove=e=>{
   if(!drag||drag.id!==e.pointerId||drag.axis==='done')return;
   const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
   if(!drag.axis){
    if(Math.max(Math.abs(dx),Math.abs(dy))<6)return;
    drag.axis=Math.abs(dx)>=Math.abs(dy)?'x':'y';
    if(drag.axis==='x'&&drag.touch){drag=null;return;}
    viewport.setPointerCapture(e.pointerId);viewport.classList.add('panning');getSelection().removeAllRanges();
   }
   if(drag.axis==='x'){viewport.scrollLeft=drag.left-dx;return;}
   const [min,max]=laneRange(),wanted=drag.top-dy;
   if(!laneAnimation)viewport.scrollTop=Math.min(max,Math.max(min,wanted));
   const over=wanted<min?wanted-min:wanted>max?wanted-max:0;
   if(Math.abs(over)>48&&laneCount()>1){const next=state.lane+Math.sign(over);if(next>=0&&next<laneCount()){drag.axis='done';switchLane(next);}}
  };
  const end=()=>{drag=null;viewport.classList.remove('panning');};viewport.onpointerup=end;viewport.onpointercancel=end;
 }
 document.querySelectorAll('[data-lane]').forEach(b=>b.onclick=()=>switchLane(Number(b.dataset.lane)));
 bindConfigTree();
 document.querySelectorAll('[data-config-mode]').forEach(b=>b.onclick=async()=>{state.configMode=b.dataset.configMode;await loadConfig();render();});
 const source=document.querySelector('#config-ref');if(source)source.onchange=async()=>{state.ref=source.value;state.base=undefined;await loadConfig();render();};
 const diff=document.querySelector('#config-diff');if(diff)diff.onchange=async()=>{state.diff=diff.checked;state.base=document.querySelector('#config-base').value;await refreshConfigFile();};
 const base=document.querySelector('#config-base');if(base)base.onchange=async()=>{state.base=base.value;if(state.diff){await refreshConfigFile();}};
 const filter=document.querySelector('#config-search');if(filter)filter.oninput=()=>{state.configFilter=filter.value;document.querySelector('.config-tree-scroll').innerHTML=configTree();bindConfigTree();};
}
document.addEventListener('toggle',event=>{
 if(event.target instanceof HTMLDetailsElement&&event.target.open)loadVideoCovers(event.target);
},true);
// The file may be published between the snapshot and the image request.
// Replace a failed SVG image until the next snapshot supplies a usable path.
document.addEventListener('error',event=>{
 const image=event.target;
 if(!(image instanceof HTMLImageElement)||!image.hasAttribute('data-svg-artifact'))return;
 const message=document.createElement('span');message.className='svg-unavailable';message.setAttribute('role','status');message.textContent=t('taskDialog.wait');
 image.replaceWith(message);
},true);
await refreshTask(true).catch(()=>{});
if(state.page==='config')await loadConfig();
bindLanguage(() => {
 document.title = 'AstraLayering · ' + t('nav.title');
 ({ stepTemplates, stepArtifacts } = workflow());
 if (data.sections.length) refreshStepLabels();
 if (!state.file) configText = t('workbench.empty');
 render();
});
if(state.page==='preview')focusPreviewStep();
fetch('./api/version').then(r=>r.ok?r.json():null).then(value=>{if(value){appVersion=value;render();}}).catch(()=>{});
setInterval(()=>refreshTask().catch(error=>toast(t('taskDialog.syncFailed')+error.message)),4000);
window.addEventListener('pagehide',event=>{
 if(event.persisted){
  for(const {preview:p} of Object.values(rigPanels)){cancelAnimationFrame(p.raf);p.raf=0;p.lastTime=undefined;p.renderer?.disposeTargets?.();}
  return;
 }
 for(const {preview} of Object.values(rigPanels))preview.dispose();
});
window.addEventListener('pageshow',event=>{
 if(event.persisted)for(const {preview} of Object.values(rigPanels))preview.wake();
});
if(new URLSearchParams(location.search).get('dialog')==='new')showNew();
