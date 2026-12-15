import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { manager } from '../controller.mjs';
import { storage } from '../store.mjs';
import { normalize } from '../settings.mjs';
import { serve } from '../server.mjs';
import { digest } from '../integrity.mjs';
import { profiles } from '../desktop/scan.mjs';
import { baseline, empty, target } from '../build.mjs';
import { observe, transition } from '../transaction.mjs';
import { matrix } from './matrix.mjs';
import { withLab } from './host.mjs';

export function sandbox(env,profile=baseline) {
  const installed={trusted:true,storeVersion:'fixture',profile:profile.appVersion};
  const system={installed,identity:{source:'simulator'},blockers:[]};
  return {
    domain:'fixture',inspect:async()=>system,identify:()=>({status:'EXACT',version:profile.appVersion,profile}),
    page:async (_,fn)=>fn(env),start:async()=>({status:'SIMULATED'}),
  };
}

async function settingsSession(run,settings) {
  const {url,close}=await serve(run);
  const {origin,hash}=new URL(url);
  const post=(path,body,from=origin,session=hash.slice(1))=>fetch(origin+path,{
    method:'POST',headers:{origin:from,'X-Session':session,'Content-Type':'application/json'},
    body:JSON.stringify(body),
  });
  try {
    const page=await fetch(url);
    assert(page.ok && page.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
    assert((await page.text()).includes('HALOFLUX'));
    assert.equal((await post('/api',{action:'save'},'https://example.invalid')).status,403);
    assert.equal((await post('/api',{action:'save'},origin,'invalid')).status,403);
    const loaded=await (await post('/api',{action:'init'})).json();
    assert(loaded.ok);
    if(settings){
      const script=await (await post('/preview',{settings})).text();
      assert(script.includes('__HALOFLUX_TEST__') && script.includes('about:srcdoc'));
      const saved=await (await post('/api',{action:'save',settings})).json();
      assert.deepEqual(saved.settings,settings);
    }
    assert((await post('/api',{action:'close'})).ok);
    await assert.rejects(fetch(url));
    return loaded.settings;
  } finally { close(); }
}

export async function lifecycle(options) {
  const base=realpathSync(tmpdir());
  const dir=mkdtempSync(join(base,'haloflux 测试 '));
  try {
    const store=storage(dir);
    return await withLab(baseline,async env=>{
      const ctx=sandbox(env);
      const run=manager({...options,ctx,store});
      const events=[];
      async function expect(code,...args) {
        const result=await run(...args);
        assert.equal(result.code,code,args[0]+' expected '+code+' got '+result.code);
        events.push([args[0],result.code]);
        return result;
      }
      await expect('INSTALLED','install');
      const settings=normalize({resolution:'1080p',fps:60,opacity:.72,strength:.4});
      assert.deepEqual(await settingsSession(run,settings),normalize());
      assert.deepEqual(await settingsSession(run),settings);
      await expect('INVALID_SETTINGS','save',{fps:90});
      assert.deepEqual(store.load().settings,settings);
      await expect('DIAGNOSED','doctor');
      const {id}=await expect('PREPARED','prepare');
      await expect('VERIFIED','verify',undefined,id);
      await expect('REUSED','prepare');
      await expect('CANDIDATE_INTEGRITY','activate',undefined,'0'.repeat(64));
      await expect('COMMITTED','activate',undefined,id);
      const first=await env.worker();
      await expect('UNCHANGED','activate');
      assert.deepEqual(first,await env.worker());
      const doctor=await expect('DIAGNOSED','doctor');
      assert(doctor.status.connected && doctor.status.drawFps>0 && doctor.status.subscriptions===1);
      await expect('COMMITTED','rollback');
      await expect('NO_SAME_INSTANCE_HISTORY','rollback');
      assert.equal(await env.worker(),null);
      await expect('COMMITTED','activate');
      await expect('COMMITTED','disable');
      await expect('COMMITTED','rollback');
      await expect('NO_SAME_INSTANCE_HISTORY','rollback');
      const next=normalize({sceneProfile:'LAB_MINE',resolution:'2.5k',fps:120,gradient:false});
      ctx.fault='trial';
      const rejected=await expect('INJECTED_FAILURE','activate',next);
      assert.equal(rejected.recovery,'VERIFIED');
      assert.deepEqual(store.load().settings,settings);
      ctx.fault='exit';
      await expect('INTERRUPTED','activate',next);
      await wait(1800);
      delete ctx.fault;
      await expect('DIAGNOSED','doctor');
      assert.deepEqual(store.load().settings,settings);
      await expect('COMMITTED','activate',next);
      const bound=store.load();
      const substitute={...env,documentHash:'replacement'};
      ctx.page=async(_,fn)=>fn(substitute);
      await expect('FOREIGN_OR_REPLACED','rollback');
      ctx.page=async(_,fn)=>fn(env);
      assert.equal(digest(store.load()),digest(bound));
      assert.deepEqual((await expect('COMMITTED','rollback')).settings,settings);
      await env.c.evaluate('lab.actions.disconnect()');
      await wait(100);
      const lost=await run('doctor');
      assert(!lost.ok && lost.status.state==='UNKNOWN' && lost.status.subscriptions===0);
      await expect('COMMITTED','disable');
      await expect('UNINSTALLED','uninstall');
      assert(!existsSync(store.dir));
      await expect('INSTALLED','install');
      assert.deepEqual(store.load().settings,normalize());
      await expect('UNINSTALLED','uninstall');
      const clean=await env.c.evaluate('lab.stats()');
      assert.equal(clean.workers+clean.listeners+clean.subscriptions,0);
      assert.equal(clean.workerPeak,1);
      assert.equal(clean.subscriptionPeak,1);
      assert(await env.c.evaluate("!window.__HALOFLUX_BG__&&!window.__HALOFLUX_RADAR_DEBUG__&&!window.__HALOFLUX_DESKTOP_TRANSITION__&&!document.querySelector('#haloflux-bg-style,#haloflux-bg-host,#haloflux-bg-canvas,[data-haloflux-bg]')"));
      return {events,clean};
    });
  } finally {
    assert(realpathSync(dir)===dir && dirname(dir)===base);
    rmSync(dir,{recursive:true,maxRetries:4});
  }
}

async function refusalChecks() {
  const checked=[];
  for (const {profile} of profiles.entries) {
    await withLab(profile,async env=>{
      const item=await target({resolution:'1080p'},profile);
      const targets={None:empty,Next:item},opts={recheck:env.check};
      const before=await observe(env,targets);
      const {after}=await transition(env,targets,before,'Next',opts);
      await assert.rejects(observe(env,{Next:{...item,worker:'altered'}}),{code:'WORKER_MISMATCH'});
      await env.c.evaluate('window.__HALOFLUX_BG__.setConfig({opacity:.37})');
      await assert.rejects(observe(env,targets),/CONFIG_DRIFT/);
      await env.c.evaluate('window.__HALOFLUX_BG__.setConfig({opacity:.48})');
      const current=await observe(env,targets,{settle:1500});
      assert.equal(current.workerTime,after.workerTime);
      await transition(env,targets,current,'None',opts);
      // A changed method on the same object is also a takeover. Both the
      // controller and its watchdog must leave it untouched.
      const replaceMethod=async()=>env.c.evaluate(`(()=>{
        const h=window.__HALOFLUX_BG__;
        lab.disposeFixture=h.destroy;
        h.destroy=()=>{lab.unexpectedDestroy=true};
      })()`);
      await assert.rejects(transition(env,targets,before,'Next',{...opts,fault:replaceMethod}),
        {code:'FOREIGN_OR_REPLACED'});
      assert(await env.c.evaluate('!!window.__HALOFLUX_BG__&&!lab.unexpectedDestroy&&!window.__HALOFLUX_DESKTOP_TRANSITION__'));
      await env.c.evaluate('lab.disposeFixture()');
      await observe(env,targets,{expected:'None'});
      // An intervening user action supersedes a pending activation.
      const fault=async()=>env.c.evaluate("(async()=>{await window.__HALOFLUX_BG__.destroy(); window.__HALOFLUX_BG__={manual:true};})()");
      await assert.rejects(transition(env,targets,before,'Next',{...opts,fault}),{code:'FOREIGN_OR_REPLACED'});
      assert(await env.c.evaluate('window.__HALOFLUX_BG__.manual && !window.__HALOFLUX_DESKTOP_TRANSITION__'));
      await assert.rejects(observe(env,targets),{code:'FOREIGN_OR_REPLACED'});
      checked.push(profile.appVersion);
    });
  }
  return checked;
}

export async function selftest(options) {
  const installation=await lifecycle(options);
  const versions=await refusalChecks();
  const graphics=await matrix();
  return {installation,versions,graphics};
}
