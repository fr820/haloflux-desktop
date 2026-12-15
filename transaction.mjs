// HALOFLUX by Ryder191. PolyForm Noncommercial 1.0.0. See LICENSE.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import { digest } from './integrity.mjs';
import { expectedPixels } from './engine/index.mjs';
const guardKey='__HALOFLUX_DESKTOP_TRANSITION__';
const states=['IDLE','THINKING','TOOL_EXEC','STREAMING','WAITING_APPROVAL','ERROR','UNKNOWN'];
export class Refusal extends Error {
  constructor(code,detail={}){super(code);this.code=code;this.detail=detail}
}
export function requireFact(ok,code,detail){if(!ok)throw new Refusal(code,detail)}

// Runs only in an already authenticated document. Do not call an unknown handle.
async function capture(engines,key,passive=false) {
  const h=window.__HALOFLUX_BG__, api=window.__HALOFLUX_RADAR_DEBUG__;
  const count=selector=>document.querySelectorAll(selector).length;
  const common={origin:performance.timeOrigin,pending:!!window[key],focus:document.hasFocus()&&!document.hidden,
    hosts:count('#haloflux-bg-host'),canvas:count('#haloflux-bg-canvas'),styleNodes:count('#haloflux-bg-style'),
    preview:!!count('#haloflux-simulation')};
  if(!h){
    const remnants=common.hosts||common.canvas||common.styleNodes||common.preview||api||
      document.documentElement.hasAttribute('data-haloflux-bg')||'__HALOFLUX_BG__' in window;
    return {...common,engine:null,foreign:!!remnants};
  }
  if(!engines.some(([id,owner])=>id===h.engineVersion && owner && h.publicOwner===owner))return {...common,foreign:true};
  if(passive)return {...common,engine:h.engineVersion,owner:h.publicOwner};
  const s=await h.status();
  if(h!==window.__HALOFLUX_BG__||api!==window.__HALOFLUX_RADAR_DEBUG__||s.engineVersion!==h.engineVersion)
    return {...common,foreign:true};
  const v=api?.desktopMvp?api.status():null, a=s.radar, host=document.querySelector('#haloflux-bg-host');
  const css=host&&getComputedStyle(host), canvas=document.getElementById('haloflux-bg-canvas');
  const geom=s.sceneGeometry;
  return {...common,engine:h.engineVersion,owner:h.publicOwner,
    view:{width:host.getBoundingClientRect().width,height:host.getBoundingClientRect().height,dpr:devicePixelRatio,
      fullscreen:!!document.fullscreenElement||Math.abs(outerWidth-screen.width)<=2&&Math.abs(outerHeight-screen.height)<=2},
    callbackHz:s.scheduler?.estimatedHz,callbacks:s.rafCallbacks,clock:s.scheduler?.cadence?.latestRaf,
    workerConfig:s.diagnostics?.config,workerTime:s.scheduler?.cadence?.timeOrigin,
    mounted:s.mounted,context:s.contextType,renderer:s.rendererId,styles:s.styles,
    pixels:s.pixels,buffer:s.drawingBufferPixels,limit:s.fpsLimit,blur:s.blurResolution,
    nativeBlocked:s.nativeBlocked,freeze:s.hostDiagnostics?.freezeCause,schedule:s.currentState,
    running:s.running,frames:s.frames,gen:s.generationId,restarts:s.hostDiagnostics?.workerRestarts,
    fallbacks:s.hostDiagnostics?.fallbacks?.length,fallback:s.hostDiagnostics?.fallbacks?.at(-1)?.code,
    recovered:s.contextRestoredCount,contextLost:s.contextLostCount,device:s.deviceEpoch,
    shown:!!(canvas&&canvas.getClientRects().length&&css?.visibility==='visible'&&getComputedStyle(canvas).visibility==='visible'),
    pointer:css?.pointerEvents,opacity:Number(css?.opacity),layer:css?.zIndex,rootLayer:getComputedStyle(document.querySelector('body>#root')).zIndex,
    scan:!!host&&getComputedStyle(host,'::after').backgroundImage.includes('repeating-linear-gradient'),
    density:geom&&[geom.version,geom.runners,geom.flyers,geom.webLayers,geom.curves,geom.strands?.length],
    profile:s.sceneProfile,config:s.config,params:s.sceneParams,workerParams:s.diagnostics?.config?.sceneParams,
    follow:s.config?.followCodex,workerFollow:s.diagnostics?.config?.followCodex,strength:s.gradientStrength,
    query:s.config?.enableGpuTimerQuery,foreign:!!api&&!v,
    link:v&&{app:v.appVersion,mode:v.mode,source:v.source,state:v.state,live:v.liveState,seq:v.seq,stream:v.stream,
      foreground:v.foreground,following:v.following,subscriptions:v.subscriptions,epoch:v.epoch,ready:v.snapshotReady,reason:v.reason||null},
    receipt:a&&{state:a.state,seq:a.dispatchSeq,stream:a.stream},
    ack:!!(v&&v.stream===a?.stream&&v.seq===a.dispatchSeq&&v.state===a.state)};
}
const call=(fn,...args)=>'('+fn+')('+args.map(x=>JSON.stringify(x)).join(',')+')';
export function summary(s){
  const keys=['name','engine','worker','pending','focus','canvas','styles','hosts','mounted','context','buffer','limit','blur',
    'opacity','schedule','profile','density','follow','workerFollow','query','preview','strength','link','receipt','ack','issue'];
  return Object.fromEntries(keys.filter(k=>s[k]!==undefined).map(k=>[k,s[k]]));
}
function validate(s,item,{active=true,live=true}={}){
  requireFact(!s.foreign&&s.engine===item.engine&&!s.preview,'BACKGROUND_CONFLICT');
  if(active)requireFact(s.focus,'FOCUS_REQUIRED');
  if(item.name==='None')return;
  const { settings }=item;
  const pixels=expectedPixels(settings,s.view).join('x');
  // Removal tolerates the host's own recorded recovery. New activations
  // still require a clean first-generation WebGL2 renderer.
  if (!live && (s.contextLost || s.fallbacks)) {
    const restored=s.gen===1&&s.renderer==='haloflux-webgl2'&&s.context==='webgl2'&&
      s.contextLost===s.recovered&&s.device===1+s.recovered;
    const fallback=s.gen===2&&s.renderer==='haloflux'&&s.context==='2d'&&s.fallbacks===1;
    requireFact((restored||fallback)&&!s.restarts&&s.hosts===1&&s.mounted&&s.running&&s.canvas===1&&
      s.styles===1&&s.shown&&s.pixels?.join('x')===pixels&&s.limit===settings.fps,'UNSTABLE_WORKER');
    assert.deepEqual(s.config,item.config,'CONFIG_DRIFT');
    const {unsafeDomOnlyFreeze,...worker}=item.config;
    assert.deepEqual(s.workerConfig,{...worker,rendererId:s.renderer,targetFps:settings.fps},'WORKER_CONFIG');
    return;
  }
  requireFact(s.mounted&&s.canvas===1&&s.hosts===1&&s.styles===1&&s.styleNodes<=1&&s.renderer==='haloflux-webgl2'&&
    s.context==='webgl2'&&s.pixels?.join('x')===pixels&&s.buffer?.join('x')===pixels&&
    s.limit===settings.fps&&s.query===false&&s.blur==='half','RENDER_SETTINGS');
  if(active)requireFact(s.schedule==='ACTIVE_120'&&s.running&&s.frames>0&&!s.freeze&&!s.nativeBlocked&&s.shown,'NOT_ACTIVE');
  requireFact(s.gen===1&&s.restarts===0&&s.fallbacks===0&&!s.contextLost,'UNSTABLE_WORKER');
  assert.deepEqual(s.config,item.config,'CONFIG_DRIFT');
  const {unsafeDomOnlyFreeze,...worker}=item.config;
  assert.deepEqual(s.workerConfig,{...worker,rendererId:'haloflux-webgl2',targetFps:settings.fps},'WORKER_CONFIG');
  for(const p of [s.params,s.workerParams])assert.deepEqual(p,item.params,'DENSITY_DRIFT');
  const {width,height}=s.view;
  const flyers=Math.round(Math.min(750,320+width*0.25)*item.params.flyerCount);
  const curves=Math.min(2600,Math.round(1000+width*height/800));
  const expectedDensity=[item.params.runnerCount,flyers,3,curves,5];
  requireFact(s.device===1&&s.profile===settings.sceneProfile&&Number.isSafeInteger(s.density?.[0])&&s.density[0]>=1&&s.density.slice(1).join(',')===expectedDensity.join(',')&&
    s.scan&&s.pointer==='none'&&s.layer==='0'&&s.rootLayer==='1'&&Math.abs(s.opacity-settings.opacity)<0.000001,'COMPOSITING_DRIFT');
  requireFact(Math.abs(s.strength-item.config.gradientStrength)<1e-6,'GRADIENT_STRENGTH');
  const v=s.link;
  requireFact(v?.app===item.appVersion,'PROFILE_MISMATCH');
  if (!settings.followCodex) {
    requireFact(!v.following&&!v.subscriptions&&v.state==='UNKNOWN'&&s.ack,'FOLLOW_DISABLED_DRIFT');
    return;
  }
  if(live){
    requireFact(s.follow&&s.workerFollow&&v.following,'FOLLOW_DISABLED');
    requireFact(v.foreground,'FOREGROUND_UNKNOWN');
    requireFact(v.mode==='live'&&v.subscriptions===1&&v.source==='AppServerManager'&&v.ready&&!v.reason&&
      v.epoch>0&&v.stream>0&&v.seq>0&&v.state===v.live&&states.includes(v.state),'NATIVE_NOT_READY');
    // The host radarFrame() deliberately sends no new packet to an inactive Worker.
    // Preserve the last receipt, never infer a fresh acknowledgement from the Host.
    if(s.schedule==='HIDDEN_SLEEP'||s.schedule==='FROZEN_0')throw new Refusal(s.schedule);
    requireFact(s.ack,'ACK_PENDING');
  }
}
export async function observe(env,targets,{expected,pending=false,diagnose=false,settle=0,allowDisconnected=false}={}){
  const list=Object.values(targets);
  const read=passive=>env.c.evaluate(call(capture,list.filter(x=>x.engine).map(x=>[x.engine,x.owner]),guardKey,!!passive));
  let s=await read(true);
  requireFact(!s.foreign&&s.origin===env.origin,'FOREIGN_OR_REPLACED');
  const item=list.find(x=>x.engine===s.engine&&(!x.engine||s.owner===x.owner));
  requireFact(item&&(!expected||item.name===expected),'UNEXPECTED_BACKGROUND');
  const w=await env.worker();
  requireFact(item.name==='None'?w===null:w?.sha256===item.worker&&Number.isFinite(w.timeOrigin),'WORKER_MISMATCH');
  const until=Date.now()+settle;
  for(;;){
    s=await read();
    requireFact(!s.foreign&&s.origin===env.origin&&s.engine===item.engine&&s.owner===item.owner&&s.workerTime===w?.timeOrigin,'INSTANCE_REPLACED');
    const result={...s,name:item.name,worker:w?.sha256??null};
    try{
      requireFact(s.pending===pending,'TRANSITION_PENDING');
      validate(s,item,{active:!diagnose,live:!allowDisconnected});
      return result;
    }catch(e){
      if(diagnose)return {...result,issue:e.code==='ERR_ASSERTION'?'CONFIG_DRIFT':e.code??'UNVERIFIED'};
      if(Date.now()>=until)throw e;
      await delay(85);
    }
  }
}

// This closure survives controller exit. Compare handle, document, worker creation
// time and generation again after every await, including the watchdog path.
async function begin(key,token,origin,from,to,time,config,ttl,priorId,nextId,follow,install,recover) {
  const doc=document, current=()=>window.__HALOFLUX_BG__, old=current();
  const samePage=()=>performance.timeOrigin===origin&&document===doc;
  const empty=()=>!('__HALOFLUX_BG__' in window)&&!window.__HALOFLUX_RADAR_DEBUG__&&
    !document.querySelector('#haloflux-bg-host,#haloflux-bg-canvas,#haloflux-bg-style,#haloflux-simulation,[data-haloflux-bg]');
  const active=()=>document.hasFocus()&&!document.hidden;
  if(!samePage()||window[key]||(old?.engineVersion??null)!==from||!active())return 'conflict';
  if(old&&(!priorId||old.publicOwner!==priorId))return 'conflict';
  function tag(h,id) {
    const {status,destroy}=h;
    Object.defineProperty(h,'publicOwner',{get(){
      return this===h && samePage() && h.status===status && h.destroy===destroy ? id : null;
    }});
  }
  const prior=await old?.status();
  if(!samePage()||old!==current()||window[key]||!active()||(!old&&!empty())||old&&(
    old.publicOwner!==priorId||prior.scheduler?.cadence?.timeOrigin!==time||prior.nativeBlocked||
    !(prior.generationId===1||!to&&prior.generationId===2&&prior.contextType==='2d'&&prior.hostDiagnostics?.fallbacks?.length===1)||
    !prior.mounted||prior.canvas!==1||prior.styles!==1||!prior.running||
    JSON.stringify(prior.config)!==config||window.__HALOFLUX_RADAR_DEBUG__?.status?.().mode==='simulation'))return 'conflict';
  let replacement,worker,timer,closed=false,reverting=false,settled=false,abort=false;
  let controller,canvas,snapshot,generation;
  const owns=()=>!closed&&window[key]===guard&&samePage()&&current()===replacement&&
    (to?replacement?.engineVersion===to&&replacement.publicOwner===nextId:empty());
  function release(){
    closed=true;
    clearTimeout(timer);
    window.removeEventListener('pagehide',release);
    if(window[key]===guard)delete window[key];
  }
  async function verifyOwner(){
    if(!owns())return false;
    if(!to)return true;
    const s=await replacement.status();
    return owns()&&Number.isFinite(worker)&&s.generationId===generation&&s.scheduler?.cadence?.timeOrigin===worker&&
      JSON.stringify(s.config)===snapshot&&window.__HALOFLUX_RADAR_DEBUG__===controller&&
      document.getElementById('haloflux-bg-canvas')===canvas&&
      window.__HALOFLUX_RADAR_DEBUG__?.status?.().mode!=='simulation'&&s;
  }
  async function revert(){
    abort=true;
    if(!settled)return false;
    if(reverting||closed)return false;
    reverting=true;
    try{
      const s=await verifyOwner();
      if(!s||!owns())return false;
      if(!from){ await replacement.destroy();return samePage()&&empty() }
      const request=recover(),back=current();
      tag(back,priorId);
      if(s.nativeBlocked)back?.setNativeBlocked(true);
      const prior=await request;
      return samePage()&&back===current()&&prior?.mounted&&prior.engineVersion===from&&prior.canvas===1;
    }finally{release()}
  }
  const guard={token,revert,async commit(expected){
    if(abort||!settled||reverting||!active()||worker!==expected)return false;
    const s=await verifyOwner();
    if(!s||!owns()||reverting||!active()||to&&(s.nativeBlocked||!s.mounted||!s.running||s.canvas!==1))return false;
    if(controller&&follow){
      const v=controller.status(),a=s.radar;
      if(!v.following||!v.foreground||v.mode!=='live'||v.source!=='AppServerManager'||!v.snapshotReady||
        v.subscriptions!==1||v.reason||!a||a.stream!==v.stream||a.dispatchSeq!==v.seq||a.state!==v.state)return false;
    }
    release();return true;
  }};
  window[key]=guard;
  window.addEventListener('pagehide',release,{once:true});
  timer=setTimeout(()=>revert().catch(()=>{}),ttl);
  try{
    const request=to?install():old.destroy();
    replacement=current();
    if(to&&replacement!==old&&replacement?.engineVersion===to)tag(replacement,nextId);
    controller=window.__HALOFLUX_RADAR_DEBUG__;
    const s=await request;
    worker=to?s?.scheduler?.cadence?.timeOrigin:null;
    generation=s?.generationId;
    snapshot=JSON.stringify(s?.config);
    canvas=document.getElementById('haloflux-bg-canvas');
    settled=true;
    if(abort)return await revert()?'reverted':'unconfirmed';
    if(!owns()||to&&(generation!==1||!worker||s.engineVersion!==to||!s.mounted||s.canvas!==1||s.contextType!=='webgl2'))throw Error();
    return 'pending';
  }catch(error){
    settled=true;
    if(error?.message==='Background host disposed before startup completed'){
      release();return 'taken-over';
    }
    // A rejected startup can synchronously dispose its own new host. Never
    // overwrite another handle or treat a later user removal as a failed mount.
    if(!closed&&samePage()&&window[key]===guard&&to&&replacement&&replacement!==old&&
        replacement.engineVersion===to&&replacement.publicOwner===nextId&&!worker&&empty()&&from){
      try{const back=recover();tag(current(),priorId);await back;return 'recovered-startup'}finally{release()}
    }
    return await revert()?'reverted':'unconfirmed';
  }
}

export async function transition(env,targets,before,toName,{recheck,record=async()=>{},fault}){
  const from=targets[before.name],to=targets[toName],token=randomUUID();
  requireFact(from&&to&&!before.issue&&!before.pending,'NO_RECOVERY');
  const test=typeof env.adapt==='function';
  requireFact(!fault||test,'FIXTURE_ONLY');
  const source=item=>item.source?'()=>('+(test?env.adapt(item.source):item.source)+'\n)':'null';
  const args=[guardKey,token,env.origin,from.engine,to.engine,before.workerTime??null,JSON.stringify(before.config)??null,
    fault==='exit'?1100:45000,from.owner??null,to.owner??null,!!to.settings?.followCodex].map(x=>JSON.stringify(x));
  const expression='('+begin+')('+[...args,source(to),source(from)].join(',')+')';
  const finish=(method,time)=>env.c.evaluate('window.'+guardKey+'?.token==='+JSON.stringify(token)+
    '&&window.'+guardKey+'.'+method+'('+JSON.stringify(time??null)+')',{timeout:16000});
  await env.check();
  await recheck();
  if(from.engine===to.engine){
    const same=await observe(env,targets,{expected:from.name,allowDisconnected:toName==='None'});
    requireFact(same.workerTime===before.workerTime,'INSTANCE_REPLACED');
    return {status:'UNCHANGED',after:same};
  }
  let committed=false,stage;
  try{
    stage=await env.c.evaluate(expression,{timeout:18000});
    requireFact(stage==='pending','TRIAL_'+String(stage).toUpperCase());
    if(fault==='exit')return {status:'INTERRUPTED'};
    const trial=await observe(env,targets,{expected:toName,pending:true,settle:6000});
    if(fault==='trial')throw new Refusal('INJECTED_FAILURE');
    if(typeof fault==='function')await fault(trial);
    await env.check();
    await recheck();
    const checked=await observe(env,targets,{expected:toName,pending:true,settle:1200});
    requireFact(checked.workerTime===trial.workerTime,'INSTANCE_REPLACED');
    await record(checked);
    requireFact(await finish('commit',checked.workerTime),'COMMIT_CONFLICT');
    committed=true;
    const after=await observe(env,targets,{expected:toName,settle:1200});
    requireFact(after.workerTime===checked.workerTime,'INSTANCE_REPLACED');
    return {status:'COMMITTED',after};
  }catch(error){
    let recovery='UNCONFIRMED',actual;
    try{
      await env.check();
      const recovered=!committed&&await finish('revert');
      const s=await observe(env,targets,{diagnose:true});
      actual=summary(s);
      if(s.name===from.name&&(recovered||stage==='reverted'||stage==='recovered-startup'||instance(s)===instance(before))){
        const confirmed=await observe(env,targets,{expected:from.name,settle:2000});
        actual=summary(confirmed);
        recovery='VERIFIED';
      }
    }catch{}
    throw new Refusal(error.code??'TRIAL_FAILED',{recovery,actual,committed});
  }
}
export const instance=s=>digest([s.origin,s.engine,s.workerTime,s.worker]);
