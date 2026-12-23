import { escapeHtml as escape, t, tHtml } from './i18n.js';
import { parseModelPatterns } from './model-patterns.js';
// Use the schema's stable field IDs. Unknown fields keep the server label.
function fieldText(field, hint = false) {
 const match = /^(codex|claude|agv)_(api_key|base_url|models|path|image_compact_threshold|request_compact_mib|image_deduplicate)$/.exec(field.key);
 let id = field.key;
 const cli = match && {codex:'Codex', claude:'Claude Code', agv:'Antigravity'}[match[1]];
 if (match && !(hint && ['agv_api_key', 'agv_base_url'].includes(id))) {
  id = match[2] === 'image_compact_threshold' ? 'image_threshold' : match[2];
 }
 if (hint && field.type === 'image' && field.hint && id !== 'part_standardize_image_model') id = 'outline';
 return t((hint ? 'fieldHint.' : 'field.') + id, { cli, defaultValue: hint ? field.hint : field.label });
}
function optionLabel(field, value) {
 const label = field.optionLabels?.[value];
 return label && t('fieldOption.' + field.key + '_' + value, { defaultValue: label });
}

const groups = ['llm', 'image', 'video', 'connection', 'image-api', 'video-api', 'budget', 'advanced'];
export function createEnvEditor({get,post,toast,render}) {
 let data, saved, pending={}, busy=false, error='', section='llm';
 const isModel=f=>['model','image','video'].includes(f.type);
 const savedField=f=>saved.fields.find(field=>field.key===f.key);
 const ruleErrors=()=>data?data.fields.filter(f=>!f.overridden&&f.key.endsWith('_models')).flatMap(f=>{try{parseModelPatterns(value(f),f.label);return [];}catch{return [t('fieldOption.pattern',{label:fieldText(f)})];}}):[];
 const hasChanges=()=>Object.keys(pending).length>0;
 const saveStatus=()=>hasChanges()?t('env.pending',{count:Object.keys(pending).length}):t(data.exists?'env.synced':'env.unset');
 const value=f=>Object.hasOwn(pending,f.key)?pending[f.key]:savedField(f).value;
 const modelEfforts=model=>data.models.find(m=>m.id===model)?.efforts??data.efforts;
 function changed(key,next,clearSecret=false) {
  const field=saved.fields.find(f=>f.key===key);
  if(field.overridden||(!field.secret&&next===value(field)))return;
  const hadPreview=data!==saved;
  data=saved;
  if(next===field.value&&!clearSecret)delete pending[key];else pending[key]=next;
  if(hadPreview)render();
  document.querySelectorAll('[data-env-save],[data-env-preview],[data-env-discard]').forEach(b=>b.disabled=busy||!hasChanges()||(b.hasAttribute('data-env-save')||b.hasAttribute('data-env-preview'))&&ruleErrors().length>0);
  const note=document.querySelector('[data-env-count]');if(note)note.textContent=saveStatus();
  const validation=document.querySelector('[data-env-rule-errors]');if(validation){validation.textContent=ruleErrors().join(' ');validation.hidden=!ruleErrors().length;}
  const preview=document.querySelector('[data-env-file]');if(preview)preview.textContent=localPreview();
 }
 function localPreview() {
  if(!data)return '';
  const preview=data.preview.split('\n').map(line=>{
   const key=line.split('=')[0];
   return data.fields.some(f=>f.secret&&f.key===key)&&line.slice(key.length+1)===t('envEditor.hidden',{lng:'zh-CN'}) ? key+'='+t('envEditor.hidden') : line;
  }).join('\n');
  if(data!==saved)return preview;
  const updates={...pending};
  const lines=preview.split('\n').map(line=>{const key=line.split('=')[0];if(!Object.hasOwn(updates,key))return line;const val=updates[key];delete updates[key];return `${key}=${data.fields.find(f=>f.key===key)?.secret&&val?t('envEditor.hidden'):val}`;});
  for(const [key,val] of Object.entries(updates))lines.push(`${key}=${data.fields.find(f=>f.key===key)?.secret&&val?t('envEditor.hidden'):val}`);
  return lines.filter(Boolean).join('\n');
 }
 function option(v,label,current,disabled=false){return `<option value="${escape(v)}" ${v===current?'selected':''} ${disabled?'disabled':''}>${escape(label)}</option>`;}
 function defaultLabel(f){if(f.overridden)return t('envEditor.overridden');if(isModel(f))return f.type==='image'&&f.key!=='default_image_model'?t('env.inherit'):t('env.empty');const fallback=optionLabel(f,f.fallback)??(f.fallback==='true'?t('envEditor.on'):f.fallback==='false'?t('taskDialog.off'):f.fallback);return fallback?t('envEditor.fallback', { fallback }):t('envEditor.default');}
 function sourceLabel(f){return f.source==='environment'?t('envEditor.startup'):f.source==='file'?t('envEditor.local'):f.source==='cli'?(f.connectionMode==='account'?t('envEditor.account'):f.connectionMode==='cli-api'?t('envEditor.cliApi'):t('envEditor.cli')):t('envEditor.useDefault');}
 function modelSource(f){
  const source=f.source==='environment'?t('envEditor.environment'):f.source==='file'?'.env':'example.env';
  return f.sourceKey==='default_image_model'&&f.key!==f.sourceKey?t('envEditor.global')+source:source;
 }
 function modelSummary(current,next){
  const changed=current.effective!==next.effective||modelSource(current)!==modelSource(next);
  return `<dl class="env-model-summary">
   <div><dt>${tHtml('env.default')}</dt><dd data-env-default>${escape(current.fallback||t('env.notSet'))}</dd></div>
   <div><dt>${tHtml('env.current')}</dt><dd data-env-current>${escape(current.effective||t('env.notSet'))}</dd></div>
   ${changed?`<div data-env-after><dt>${tHtml('env.after')}</dt><dd>${escape(next.effective||t('env.notSet'))} · ${escape(modelSource(next))}</dd></div>`:''}
  </dl>`;
 }
 function fieldsView(){
  const fields=data.fields.filter(f=>f.section===section);
  const advanced=f=>section==='connection'&&['codex_repair_sse','agv_slow_response_redirect'].includes(f.key);
  const grid=list=>`<div class="env-fields">${list.map(fieldView).join('')}</div>`;
  const extra=fields.filter(advanced);
  const expanded=extra.some(f=>Object.hasOwn(pending,f.key)||f.effective==='true');
  return grid(fields.filter(f=>!advanced(f)))+(extra.length?`<details class="env-preview" data-env-advanced-api ${expanded?'open':''}><summary>${tHtml('envEditor.advanced')}</summary>${grid(extra)}</details>`:'');
 }
 function connectionView(){
  const modes={gateway:[t('envEditor.gateway'),t('envEditor.gatewayHint')],api:[t('envEditor.api'),t('envEditor.apiHint')],adc:['Vertex ADC',t('envEditor.adcHint')],account:[t('envEditor.account'),t('envEditor.accountHint')],'cli-api':[t('envEditor.cliApi'),t('envEditor.credentialHint')],cli:[t('envEditor.unconfirmed'),t('envEditor.unconfirmedHint')],invalid:[t('envEditor.invalid'),t('envEditor.resolve')]};
  return `<div class="env-connections">${Object.entries(data.connections||{}).map(([h,c])=>{const [label,detail]=modes[c.mode]||modes.cli;return `<article data-env-connection="${h}"><strong>${{codex:'Codex',claude:'Claude Code',agv:'Antigravity'}[h]||escape(h)}</strong><span data-env-connection-mode>${escape(label)}</span><p>${escape(detail)}</p>${c.mode==='api'||c.mode==='cli-api'?`<small>${escape(sourceLabel(c))}${c.sourceKey?` · ${escape(c.sourceKey)}`:''} · ${c.configured?tHtml('envEditor.configured'):tHtml('envEditor.unknown')}</small>`:''}</article>`;}).join('')}</div>`;
 }
 function fieldView(field) {
  const f = { ...field, label: fieldText(field), hint: field.hint && fieldText(field, true) };
  const original=savedField(f), modelField=isModel(f), locked=original.overridden;
  const current=locked&&!f.secret?original.effective:value(f), id=`env-${f.key}`;
  const source=modelField?modelSource(original):sourceLabel(f);
  const description=f.hint?`<p class="env-field-description" id="${id}-description"><em>${escape(f.hint)}</em></p>`:'';
  const attributes=(f.hint?`aria-describedby="${id}-description"`:'')+(locked?' disabled':'');
  let control;
  if(f.type==='model') {
   const selected=current||f.fallback||f.effective,index=selected.lastIndexOf('-'),model=selected.slice(0,index),effort=selected.slice(index+1);
   control=`<div class="env-model-pair"><input id="${id}" list="${id}-models" data-env-model="${f.key}" aria-label="${tHtml('envEditor.model', { label: f.label })}" ${attributes} value="${escape(current?model:'')}" placeholder="${escape(defaultLabel(f))}" autocomplete="off" spellcheck="false"><datalist id="${id}-models">${data.models.map(m=>`<option value="${escape(m.id)}">${escape(m.harness+(!m.available?t('envEditor.unavailable'):m.allowed?'':t('envEditor.excluded')))}</option>`).join('')}</datalist><select data-env-effort="${f.key}" aria-label="${tHtml('envEditor.effort', { label: f.label })}" ${attributes}>${modelEfforts(model).map(e=>option(e,e,effort)).join('')}</select></div>`;
  } else if(f.type==='image'||f.type==='video') {
   const presets=f.type==='image'?data.imageModels:data.videoModels;
   control=`<input id="${id}" data-env-value="${f.key}" list="${id}-presets" ${attributes} value="${escape(current)}" placeholder="${escape(defaultLabel(f))}" autocomplete="off" spellcheck="false"><datalist id="${id}-presets">${presets.map(model=>`<option value="${escape(model)}"></option>`).join('')}</datalist>`;
  }
  else if(f.type==='boolean'||f.type==='select')control=`<select id="${id}" data-env-value="${f.key}" ${attributes}>${[...new Set(['',...(f.options??['false','true'])])].map(v=>option(v,optionLabel(f,v)??(v==='true'?t('envEditor.on'):v==='false'?t('taskDialog.off'):v||defaultLabel(f)),current)).join('')}</select>`;
  else control=`<div class="env-input-wrap"><input id="${id}" data-env-value="${f.key}" type="${f.secret?'password':f.type==='number'?'number':'text'}" ${attributes} ${f.type==='number'?'min="0" step="any"':''} value="${escape(current)}" autocomplete="off" spellcheck="false" placeholder="${f.secret?(locked?tHtml('envEditor.locked'):f.configured?tHtml('envEditor.replace'):tHtml('envEditor.enter')):escape(f.overridden?t('envEditor.inherit'):f.fallback||t('envEditor.blank'))}" ${f.secret?'data-env-secret':''}>${f.secret&&f.configured&&!locked?`<button type="button" class="button" data-env-clear="${f.key}">${tHtml('envEditor.clear')}</button>`:''}</div>`;
  const configured=f.effectiveConfigured??f.configured;
  const status=f.secret?(Object.hasOwn(pending,f.key)?pending[f.key]?t('envEditor.replaceKey'):t('envEditor.clearKey'):f.source==='cli'?(f.connectionMode==='account'?t('envEditor.signedIn'):configured?t('envEditor.cliConfigured'):t('envEditor.cliUnknown')):configured?t('envEditor.configured'):t('envEditor.missing')):'';
  const lockNote=locked?`<small class="env-lock">${tHtml('envEditor.lock', { value: original.sourceKey||f.key })}${original.configured&&!f.secret?tHtml('envEditor.ignored', { value: original.value }):''}</small>`:'';
  const origin=!locked&&!modelField&&f.sourceKey&&f.sourceKey!==f.key?`<small>${tHtml('envEditor.source', { sourceKey: f.sourceKey })}</small>`:'';
  return `<div class="env-field"><div class="env-field-title"><label for="${id}">${escape(f.label)}</label><span class="env-source ${locked?'override':''}">${escape(source)}${locked?tHtml('envEditor.readonly'):''}</span></div>${description}${control}${modelField?modelSummary(original,f):''}${lockNote}${f.issue?`<small class="env-field-issue" role="status">${escape(f.issue)}</small>`:''}${status?`<small>${escape(status)}</small>`:''}${origin}${f.key.endsWith('_models')?`<small>${tHtml('envEditor.rules', { effective: f.effective })}</small>`:''}<code>${escape(f.key)}</code></div>`;
 }
 return {
  async load(){if(data&&hasChanges())return;busy=true;error='';try{saved=data=await get('./api/config/environment');pending={};}catch(e){error=e.message;}finally{busy=false;}},
  view(){
   if(!data)return `<section class="env-empty">${escape(error||t('envEditor.loading'))}<button class="button" data-env-reload>${tHtml('envEditor.reload')}</button></section>`;
   return `<section class="env-editor" aria-label="${tHtml('env.label')}"><div class="env-intro"><div><h2>${tHtml('env.title')}</h2><p>${tHtml('env.intro')}</p></div><div class="env-cli-status">${Object.entries(data.cli).map(([h,c])=>`<span class="${c.available?'ready':'missing'}" title="${h==='codex'&&c.available?tHtml('fieldOption.codex'):escape(c.detail)}">${c.available?'✓':'○'} ${h}</span>`).join('')}</div></div>
   <div class="env-layout"><aside class="env-nav">${groups.map(id=>`<button data-env-section="${id}" class="${section===id?'active':''}">${tHtml('env.'+id)}<small>${data.fields.filter(f=>f.section===id).length}</small></button>`).join('')}<button data-env-file-toggle class="${section==='preview'?'active':''}">${tHtml('env.preview')}</button></aside>
   <div class="env-main"><div class="env-section-heading"><div><h3>${tHtml('env.'+section)}</h3><p>${tHtml('envHint.'+section,{defaultValue:t('envHint.other')})}</p></div><button class="button" data-env-reload>${tHtml('env.reload')}</button></div>
   <p class="env-error" role="alert" data-env-rule-errors ${ruleErrors().length?'':'hidden'}>${escape(ruleErrors().join(' '))}</p>
   ${error?`<p class="env-error" role="alert">${escape(error)}</p>`:''}
   ${Object.values(data.cli).some(c=>!c.available)&&section==='llm'?`<p class="env-hint">${Object.entries(data.cli).filter(([,c])=>!c.available).map(([h])=>escape(h)).join(', ')} ${tHtml('env.cliWarning')}</p>`:''}
   ${section==='connection'?connectionView():''}
   ${fieldsView()}
   ${section==='preview'?`<details class="env-preview" open><summary>${tHtml('env.legend')}</summary><pre data-env-file>${escape(localPreview())}</pre><small>${escape(data.path)}</small></details>`:''}
   ${data.issues.length?`<details class="env-issues"><summary>${tHtml('envEditor.issues', { issues: data.issues.length })}</summary><ul>${data.issues.map(issue=>`<li>${escape(issue)}</li>`).join('')}</ul></details>`:''}</div></div>
   <footer class="env-savebar"><div><strong data-env-count>${escape(saveStatus())}</strong><span>${tHtml('env.order')}</span></div><button class="button" data-env-discard ${!hasChanges()||busy?'disabled':''}>${tHtml('env.discard')}</button><button class="button" data-env-preview ${!hasChanges()||busy||ruleErrors().length?'disabled':''}>${tHtml('env.apply')}</button><button class="primary" data-env-save ${!hasChanges()||busy||ruleErrors().length?'disabled':''}>${busy?tHtml('env.busy'):tHtml('env.save')}</button></footer></section>`;
  },
  bind(){
   if(busy){document.querySelectorAll('.env-editor input,.env-editor select,.env-editor button').forEach(node=>node.disabled=true);return;}
   document.querySelectorAll('[data-env-section]').forEach(b=>b.onclick=()=>{section=b.dataset.envSection;render();document.querySelector('.env-main').scrollTop=0;});
   const fileToggle=document.querySelector('[data-env-file-toggle]');if(fileToggle)fileToggle.onclick=()=>{section='preview';render();document.querySelector('.env-main').scrollTop=0;};
   document.querySelectorAll('[data-env-reload]').forEach(b=>b.onclick=async()=>{busy=true;error='';render();try{if(hasChanges())data=await post('config/environment/preview',{revision:data.revision,changes:pending});else await this.load();}catch(e){error=e.message;}finally{busy=false;render();}});
   const discard=document.querySelector('[data-env-discard]');if(discard)discard.onclick=async()=>{data=saved;pending={};error='';busy=true;render();await this.load();render();};
   document.querySelectorAll('[data-env-model]').forEach(input=>{
    const update=()=>{
     const key=input.dataset.envModel, model=input.value.trim();
     const select=document.querySelector(`[data-env-effort="${key}"]`);
     const field=data.fields.find(f=>f.key===key), inherited=field.fallback||field.effective;
     const efforts=modelEfforts(model||inherited.slice(0,inherited.lastIndexOf('-')));
     const effort=model?(efforts.includes(select.value)?select.value:efforts.at(-1)):inherited.slice(inherited.lastIndexOf('-')+1);
     select.innerHTML=efforts.map(level=>option(level,level,effort)).join('');
     changed(key,model?`${model}-${effort}`:'');
    };
    input.oninput=update;input.onchange=update;
   });
   document.querySelectorAll('[data-env-effort]').forEach(select=>select.onchange=()=>{const key=select.dataset.envEffort, control=document.querySelector(`[data-env-model="${key}"]`);let model=control.value;if(!model){const field=data.fields.find(f=>f.key===key);const inherited=data.models.find(m=>m.id===field.fallback.slice(0,field.fallback.lastIndexOf('-')));if(!inherited)return;model=inherited.id;control.value=model;}changed(key,`${model}-${select.value}`);});
   document.querySelectorAll('[data-env-value]').forEach(input=>{
    const update=()=>{const key=input.dataset.envValue;if(input.hasAttribute('data-env-secret')&&!input.value){changed(key,'');return;}changed(key,input.value);};
    if(input.tagName==='SELECT')input.onchange=update;else input.oninput=update;
   });
   document.querySelectorAll('[data-env-clear]').forEach(button=>button.onclick=()=>{const key=button.dataset.envClear;changed(key,'',true);render();});
   const submit=async(save)=>{
    if(ruleErrors().length)return;
    busy=true;error='';render();
    try {const next=await post('config/environment'+(save?'':'/preview'),{revision:data.revision,changes:pending});data=next;if(save){saved=next;pending={};toast(t('envEditor.saved'));}else toast(t('envEditor.preview'));}
    catch(e){error=e.message;}finally{busy=false;render();}
   };
   const save=document.querySelector('[data-env-save]');if(save)save.onclick=()=>submit(true);
   const preview=document.querySelector('[data-env-preview]');if(preview)preview.onclick=()=>submit(false);
  },
 };
}
