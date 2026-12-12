import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEnvEditor } from '../env-editor.js';

test('repeated workbench renders keep one preview/save action and enable discard immediately', async t => {
  class Control {
    dataset:Record<string,string>={}; value=''; textContent=''; disabled=false; tagName='INPUT'; scrollTop=0;
    onclick?:()=>unknown; oninput?:()=>unknown;
    listeners:(()=>unknown)[]=[];
    addEventListener(_name:string,listener:()=>unknown){this.listeners.push(listener);}
    hasAttribute(){return false;}
    async click(){await Promise.all([this.onclick?.(),...this.listeners.map(listener=>listener())]);}
  }
  const input=new Control();input.dataset.envValue='claude_path';
  const save=new Control(),preview=new Control(),discard=new Control(),count=new Control(),main=new Control();
  save.disabled=preview.disabled=discard.disabled=true;
  const controls:Record<string,Control>={'[data-env-save]':save,'[data-env-preview]':preview,'[data-env-discard]':discard,'[data-env-count]':count,'.env-main':main};
  const original=Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{
    querySelector:(selector:string)=>controls[selector]??null,
    querySelectorAll:(selector:string)=>selector==='[data-env-value]'?[input]:selector.includes('[data-env-save],')?[save,preview,discard]:[],
  }});
  t.after(()=>original?Object.defineProperty(globalThis,'document',original):Reflect.deleteProperty(globalThis,'document'));
  const source={exists:true,revision:'initial',preview:'claude_path=',fields:[{key:'claude_path',value:'',effective:'',type:'text'}],cli:{},models:[],issues:[]};
  const posts:string[]=[],notices:string[]=[];
  let editor:ReturnType<typeof createEnvEditor>;
  editor=createEnvEditor({get:async()=>source,post:async(path:string,body:any)=>{
    posts.push(path);
    return {...source,revision:path.endsWith('/preview')?'initial':'saved',preview:'claude_path=/local/claude',fields:[{...source.fields[0],value:body.changes.claude_path,effective:body.changes.claude_path}]};
  },toast:(message:string)=>notices.push(message),render:()=>editor.bind()});
  await editor.load();editor.bind();editor.bind();
  input.value='/local/claude';input.oninput?.();
  assert.equal(save.disabled,false);assert.equal(discard.disabled,false);
  await preview.click();editor.bind();editor.bind();
  assert.equal(posts.filter(path=>path.endsWith('/preview')).length,1);
  input.value='';input.oninput?.();assert.equal(save.disabled,true);
  input.value='/local/claude';input.oninput?.();
  await save.click();
  assert.equal(posts.filter(path=>path==='config/environment').length,1);
});

test('the connection editor groups optional API compatibility flags and exposes enabled overrides', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const tab = { dataset: { envSection: 'connection' }, onclick: () => {} };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    querySelector: (selector: string) => selector === '.env-main' ? {} : null,
    querySelectorAll: (selector: string) => selector === '[data-env-section]' ? [tab] : [],
  } });
  t.after(() => original ? Object.defineProperty(globalThis, 'document', original) : Reflect.deleteProperty(globalThis, 'document'));
  for (const enabled of [false, true]) {
    const fields = ['codex_repair_sse', 'agv_slow_response_redirect'].map(key => ({
      key, section: 'connection', type: 'boolean', value: '', effective: String(enabled), fallback: 'false',
    }));
    const editor = createEnvEditor({ get: async () => ({ fields, cli: {}, issues: [], models: [] }),
      post: assert.fail, toast: assert.fail, render: () => {} });
    await editor.load(); editor.bind(); tab.onclick();
    const html = editor.view();
    const group = html.match(/<details[^>]+data-env-advanced-api([^>]*)>([\s\S]*?)<\/details>/);
    assert.ok(group);
    assert.equal(group[1].includes('open'), enabled);
    for (const { key } of fields) {
      const attr = 'data-env-value="' + key + '"';
      assert.ok(group[2].includes(attr)); assert.equal(html.split(attr).length, 2);
    }
  }
});
