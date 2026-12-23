import { setText, t } from '../i18n.js';
import { loadImage } from './renderer.js';
const $ = s => document.querySelector(s);
const canvas = (w,h) => { const c=document.createElement('canvas');c.width=w;c.height=h;return c; };
const pixels = image => { const c=canvas(image.width,image.height),ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);return ctx.getImageData(0,0,c.width,c.height).data; };
const raster = (rgba,w,h) => {const c=canvas(w,h);c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba),w,h),0,0);return c;};
const identity = () => ({x:0,y:0,angle:0,depth:0,visible:true,front:false,replace:''});
export class SurfacePreview {
  constructor({stage,source,session,restore,error,changed}) {
    Object.assign(this,{stage,source,session,restore,error,changed});this.epoch=0;this.poses=new Map();
    $('#surface-prepare').onclick=()=>void this.prepare();
    $('#surface-close').onclick=()=>void this.close();
    $('#surface-part').onchange=()=>this.sync();
    $('#surface-reset').onclick=()=>{this.poses.set($('#surface-part').value,identity());this.sync();this.schedule();};
    for(const key of ['x','y','angle','depth','visible','front','replace']) {
      const el=$('#surface-'+key);el.oninput=()=>{const p=this.poses.get($('#surface-part').value);if(!p)return;if(['visible','front'].includes(key))p[key]=el.checked;else if(key==='replace')p[key]=el.value;else{const value=el.valueAsNumber;if(!Number.isFinite(value))return this.sync();p[key]=Math.max(Number(el.min),Math.min(Number(el.max),value));}this.schedule();};
    }
  }
  sync() {
    const id=$('#surface-part').value,p=this.poses.get(id);if(!p)return;
    for(const key of ['x','y','angle','depth','replace'])$('#surface-'+key).value=p[key];
    for(const key of ['visible','front'])$('#surface-'+key).checked=p[key];
    const g=this.groups.get(id);setText($('#surface-stats'), 'surfacePreview.stats', { layers: g.layers.length, total: Math.round(g.known/Math.max(1,g.total)*100) });
  }
  async prepare({allowFlat=false}={}) {
    if(this.paused) return false;
    if(this.active) return true;
    if(this.fetchController) return false;
    const owner=this.source(),session=this.session();
    if(!allowFlat&&(!owner?.normal||!owner?.depth)) return this.error(t('surfacePreview.maps'));
    if(!owner||!session?.session) return this.error(t('surfacePreview.wait'));
    this.preparation = { owner, allowFlat };
    const epoch=++this.epoch,controller=new AbortController();this.fetchController=controller;this.changed();$('#surface-prepare').disabled=true;setText($('#surface-status'), 'surfacePreview.loading');
    try {
      const response=await fetch('./api/studio/layers/surfaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(session),signal:controller.signal}),packet=await response.json();
      if(!response.ok)throw Error(packet.error);
      const w=packet.width,h=packet.height;
      const imageBlob=async file=>{const u=URL.createObjectURL(file);try{return await loadImage(u);}finally{URL.revokeObjectURL(u);}};
      const assetURL = file => {
        const url = new URL('./studio-surface-asset', location.href);
        url.search = new URLSearchParams({session: session.session, revision: session.revision, variant: packet.variant || '', file});
        return url;
      };
      let colorBlob = owner.color;
      if (session.hidden?.length) {
        if (!packet.color) throw Error(t('surfacePreview.missing'));
        const color = await fetch(assetURL(packet.color), { signal:controller.signal });
        if (!color.ok) throw Error(t('surfacePreview.failed'));
        colorBlob = await color.blob();
      }
      const [baseColor,normalImage,depthImage]=await Promise.all([colorBlob,owner.normal,owner.depth].map(b=>b?imageBlob(b):null));
      const flat=(r,g,b)=>{const c=canvas(w,h),ctx=c.getContext('2d');ctx.fillStyle=`rgb(${r},${g},${b})`;ctx.fillRect(0,0,w,h);return c;};
      const baseNormal=normalImage||flat(128,128,255),baseDepth=depthImage||flat(128,128,128);
      const read=async (l,kind)=>{
        const u=assetURL(l[kind]);
        const response=await fetch(u.href,{signal:controller.signal});if(!response.ok)throw Error(`${l.name}: ${await response.text()}`);
        const blob=await response.blob();let image;
        try{image=await imageBlob(blob);}catch{throw Error(t('surfacePreview.decode', { value: l.name, kind, size: blob.size }));}
        if(image.width!==l.bounds.width||image.height!==l.bounds.height)throw Error(t('surfacePreview.size', { value: l.name, kind }));
        return pixels(image);
      };
      // Bound both network and decoder pressure, retaining every source texel
      // and the native stacking order. Cancelled preparations launch no new work.
      const layers=new Array(packet.layers.length);let next=0,completed=0;
      await Promise.all(Array.from({length:Math.min(4,layers.length)},async()=>{
        while(next<layers.length){
          controller.signal.throwIfAborted();const index=next++,l=packet.layers[index];
          const [rgba,maskedRgba]=await Promise.all([read(l,'original'),read(l,'masked')]);
          for(let p=3;p<rgba.length;p+=4){rgba[p]=Math.round(rgba[p]*l.opacity/255);maskedRgba[p]=l.visible?Math.round(maskedRgba[p]*l.opacity/255):0;}
          layers[index]={...l,rgba,maskedRgba};completed++;
          if(epoch===this.epoch)setText($('#surface-status'), 'surfacePreview.progress', { completed, layers: layers.length });
        }
      }));
      if(epoch!==this.epoch)return;
      setText($('#surface-status'), 'surfacePreview.filling');
      // Validate the snapshot against Krita's native composite before using it.
      const composite=canvas(w,h),ctx=composite.getContext('2d',{willReadFrequently:true});
      for(const l of layers){const rgba=new Uint8ClampedArray(l.rgba);for(let p=3;p<rgba.length;p+=4)rgba[p]=l.maskedRgba[p];ctx.drawImage(raster(rgba,l.bounds.width,l.bounds.height),l.bounds.x,l.bounds.y);}
      const reference=pixels(baseColor),actual=pixels(composite);let rgbError=0,alphaError=0,visible=0;
      for(let p=0;p<reference.length;p+=4){alphaError=Math.max(alphaError,Math.abs(actual[p+3]-reference[p+3]));if(reference[p+3]>40){for(let c=0;c<3;c++)rgbError+=Math.abs(actual[p+c]-reference[p+c]);visible+=3;}}
      if(alphaError>2||rgbError/Math.max(1,visible)>.5)throw Error(t('surfacePreview.unsupported'));
      const worker=new Worker(new URL('./surface-worker.js',import.meta.url),{type:'module'});this.worker=worker;
      const maps=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(t('surfacePreview.timeout'))),120000);this.cancelWorker=()=>{clearTimeout(timer);reject(Error(t('surfacePreview.cancelled')));};const finish=(fn,value)=>{clearTimeout(timer);fn(value);};worker.onmessage=({data})=>data.error?finish(reject,Error(data.error)):finish(resolve,data.maps);worker.onerror=e=>finish(reject,Error(e.message));worker.postMessage({width:w,height:h,layers,normal:pixels(baseNormal),depth:pixels(baseDepth)});});
      worker.terminate();this.worker=null;this.cancelWorker=null;if(epoch!==this.epoch)return;
      this.owner=owner;this.baseline={color:baseColor,normal:normalImage,depth:depthImage};this.size=[w,h];this.layers=layers;this.groups=new Map();this.poses.clear();
      const byId=new Map(maps.map(m=>[m.id,m]));
      for(const l of layers){l.map=byId.get(l.id);const rgba=new Uint8ClampedArray(l.rgba);for(let p=3;p<rgba.length;p+=4)rgba[p]=l.maskedRgba[p];l.color=raster(rgba,l.bounds.width,l.bounds.height);
        let g=this.groups.get(l.partId);if(!g){g={id:l.partId,layers:[],known:0,total:0,bounds:{...l.bounds}};this.groups.set(g.id,g);this.poses.set(g.id,identity());}
        g.layers.push(l);g.known+=l.map.known;g.total+=l.map.known+l.map.inferred;
        const x=Math.min(g.bounds.x,l.bounds.x),y=Math.min(g.bounds.y,l.bounds.y);g.bounds={x,y,width:Math.max(g.bounds.x+g.bounds.width,l.bounds.x+l.bounds.width)-x,height:Math.max(g.bounds.y+g.bounds.height,l.bounds.y+l.bounds.height)-y};
      }
      const options=[...this.groups.values()].map(g=>{const o=document.createElement('option');o.value=g.id;o.textContent=/^[a-f0-9]{8}-/.test(g.id)?g.layers[0].name:g.id;return o;});
      $('#surface-part').replaceChildren(...options);$('#surface-replace').replaceChildren(new Option(t('surfacePreview.original'),''),...options.map(o=>o.cloneNode(true)));
      setText($('#surface-replace').options[0], 'surfacePreview.original');
      $('#surface-controls').hidden=false;$('#surface-close').hidden=false;setText($('#surface-status'), 'surfacePreview.ready');this.active=true;this.sync();this.changed();this.update();
      return true;
    } catch(e){
      if(epoch===this.epoch){
        if(this.active) this.close();
        setText($('#surface-status'), null, e.message);
        this.error(e.message);
      }
    }
    finally{controller.abort();if(epoch===this.epoch){this.preparation=null;this.fetchController=null;this.worker?.terminate();this.worker=null;this.cancelWorker=null;this.changed();}}
  }
  pause() {
    this.paused = true;
    clearTimeout(this.timer);
    if (this.fetchController) {
      const pending = this.preparation;
      this.clear();
      this.preparation = pending;
    }
  }
  resume() {
    this.paused = false;
    const pending = this.preparation;
    this.preparation = null;
    if (this.active) this.schedule();
    else if (pending && pending.owner === this.source()) void this.prepare(pending);
  }
  schedule(){
    clearTimeout(this.timer);
    if (this.paused) return;
    this.timer=setTimeout(()=>{
      try { this.update(); } catch(error) { this.close(); this.error(error.message); }
    },100);
  }
  update(){
    if(!this.active||this.source()!==this.owner)return;
    const rest=[...this.poses.values()].every(p=>!p.x&&!p.y&&!p.angle&&!p.depth&&p.visible&&!p.front&&!p.replace);
    const zoom=this.stage.zoom,pan=[...this.stage.pan];
    if(rest){this.stage.load(this.baseline);this.stage.zoom=zoom;this.stage.pan=pan;this.stage.render();return;}
    const [w,h]=this.size,color=canvas(w,h),normal=canvas(w,h),depth=canvas(w,h);
    const contexts=[color,normal,depth].map(c=>c.getContext('2d'));
    contexts[1].fillStyle='rgb(128,128,255)';contexts[1].fillRect(0,0,w,h);
    contexts[2].fillStyle='rgb(128,128,128)';contexts[2].fillRect(0,0,w,h);
    const ordered=this.layers.map(l=>({l,p:this.poses.get(l.partId)})).sort((a,b)=>Number(a.p.front)-Number(b.p.front));
    const replacementDone=new Set();
    for(const{l,p}of ordered){if(!p.visible)continue;
      const target=this.groups.get(l.partId),donor=p.replace&&this.groups.get(p.replace);
      if(donor&&replacementDone.has(target.id))continue;
      if(donor)replacementDone.add(target.id);
      const pieces=donor?donor.layers:[l],g=donor||target,b=target.bounds,center=[b.x+b.width/2,b.y+b.height/2],sourceCenter=[g.bounds.x+g.bounds.width/2,g.bounds.y+g.bounds.height/2];
      const angle=p.angle*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
      for(const piece of pieces){const n=new Uint8ClampedArray(piece.rgba.length),d=new Uint8ClampedArray(n.length);
        for(let q=0;q<n.length;q+=4){const m=piece.map.data,nx=m[q]/127.5-1,ny=(m[q+1]/127.5-1)*this.stage.settings.normalY,alpha=piece.maskedRgba[q+3];n[q]=(cos*nx+sin*ny+1)*127.5;n[q+1]=((-sin*nx+cos*ny)*this.stage.settings.normalY+1)*127.5;n[q+2]=m[q+2];n[q+3]=alpha;d[q]=d[q+1]=d[q+2]=Math.max(0,Math.min(255,m[q+3]+p.depth*2.55));d[q+3]=alpha;}
        const images=[piece.color,raster(n,piece.bounds.width,piece.bounds.height),raster(d,piece.bounds.width,piece.bounds.height)];
        for(let i=0;i<3;i++){const ctx=contexts[i];ctx.save();ctx.translate(center[0]+p.x,center[1]+p.y);ctx.rotate(angle);ctx.drawImage(images[i],piece.bounds.x-sourceCenter[0],piece.bounds.y-sourceCenter[1]);ctx.restore();}
      }
    }
    this.stage.load({color,normal,depth});this.stage.zoom=zoom;this.stage.pan=pan;this.stage.render();
  }
  close(){
    const restore = this.active && this.source() === this.owner;
    this.clear();
    if (restore) this.restore();
  }
  clear(){this.epoch++;this.preparation=null;clearTimeout(this.timer);this.fetchController?.abort();this.fetchController=null;this.worker?.terminate();this.cancelWorker?.();this.worker=null;this.cancelWorker=null;this.active=false;this.poses.clear();this.layers=this.groups=this.baseline=this.owner=null;$('#surface-controls').hidden=true;$('#surface-close').hidden=true;$('#surface-prepare').disabled=false;setText($('#surface-status'), 'controls.complete');this.changed();}
  diagnostics(){return{active:!!this.active,parts:this.groups?[...this.groups.values()].map(g=>({id:g.id,layers:g.layers.map(l=>l.name),known:g.known,total:g.total})):[],poses:Object.fromEntries(this.poses)};}
}
