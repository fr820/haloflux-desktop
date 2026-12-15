// HALOFLUX by Ryder191. PolyForm Noncommercial 1.0.0. See LICENSE.
// The only host used here is the disposable, locally generated lab document.
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {baseline, empty, target} from '../build.mjs';
import {observe, transition} from '../transaction.mjs';
import {withLab} from './host.mjs';

const canvas = 'window.__HALOFLUX_BG__';
const rounded = n => Math.round(n * 1000) / 1000;
const modes = [
  ['4k', [3840, 2160], [2400, 1600]],
  ['2.5k', [2560, 1440], [2160, 1440]],
  ['1080p', [1920, 1080], [1620, 1080]],
  ['off', [2400, 1600], [2400, 1600]],
];

async function setView(c, width, height, deviceScaleFactor) {
  await c.call('Emulation.setDeviceMetricsOverride', {width, height, mobile: false, deviceScaleFactor});
  await wait(180); // Wait beyond the Host resize debounce.
  assert.deepEqual(await c.evaluate('[innerWidth,innerHeight,devicePixelRatio]'), [width,height,deviceScaleFactor]);
}

async function fullscreen(c, enabled) {
  // Use the DOM fullscreen API only in the headless test tab. No display mode switch.
  const result = await c.call('Runtime.evaluate', {
    expression: enabled ? 'document.documentElement.requestFullscreen()' : 'document.exitFullscreen()',
    awaitPromise: true, userGesture: true,
  });
  assert(!result.exceptionDetails, 'Headless fullscreen transition failed');
  await wait(180);
  assert.equal(await c.evaluate('!!document.fullscreenElement'), enabled);
}

async function verifyView(env, item, size, fullscreen, workerTime) {
  const read = await observe(env, {[item.name]: item}, {settle: 4000});
  assert.equal(read.workerTime, workerTime);
  assert.equal(read.view.fullscreen, fullscreen);
  assert.deepEqual(read.pixels, size);
  assert.deepEqual(read.buffer, size);
  assert.equal(read.limit, item.settings.fps);
  const actual = await env.c.evaluate(`(async()=>{
    const s=await ${canvas}.status();
    return [s.fullscreen,s.diagnostics.fullscreen,s.devicePixelRatio,s.fpsLimit,s.scheduler.targetFps,
            s.diagnostics.config.targetFps,s.gpuTiming.enabled,s.generationId,s.running];
  })()`);
  assert.deepEqual(actual, [fullscreen,fullscreen,read.view.dpr,read.limit,read.limit,read.limit,false,1,true]);
  return read;
}

async function shortRun(env, expected, fps) {
  assert.equal(env.sessions.size, 1);
  const child = {sessionId: [...env.sessions][0]};
  const timing = 'self.__HALOFLUX_TIMING__';
  await wait(850);
  assert(await env.c.evaluate(timing + '.begin()', child));
  await wait(2200);
  const {data, count, overflow} = await env.c.evaluate(timing + '.end()', child);
  assert(!overflow && count > 5 && data.length === 4 * count, 'Incomplete callback samples');
  const draws = [];
  for (let i = 0; i + 1 < count; i++) {
    // Each tuple holds callback start, rAF time, sequence and completed draws
    // *before* this callback. The next tuple tells whether this slot drew.
    const step = data[4*i + 7] - data[4*i + 3];
    assert(step === 0 || step === 1);
    if (step) draws.push(data[4*i + 1]);
  }
  assert(draws.length > 3, 'No active drawing');
  const intervals = draws.slice(1).map((t, i) => t - draws[i]).sort((a,b) => a-b);
  const percentile = q => intervals[Math.ceil(intervals.length * q) - 1];
  const span = draws.at(-1) - draws[0];
  const callbackHz = 1000 * (count-1) / (data[4*(count-1)+1] - data[1]);
  const drawFps = 1000 * intervals.length / span;
  assert(span > 1000 && intervals[0] > 0);
  assert(drawFps > 0 && drawFps <= fps + 1 && drawFps <= callbackHz + 2, 'Cadence exceeds cap');
  const s = await env.c.evaluate(canvas + '.status()');
  assert(s.running && !s.contextLostCount && !s.hostDiagnostics.fallbacks.length && !s.hostDiagnostics.workerRestarts);
  assert.deepEqual(s.drawingBufferPixels, expected);
  assert.equal(s.fpsLimit, fps);
  return {ms: rounded(span), callbackHz: rounded(callbackHz), drawFps: rounded(drawFps),
    p95Ms: rounded(percentile(0.95)), p99Ms: rounded(percentile(0.99)), maxMs: rounded(intervals.at(-1)),
    restarts: s.hostDiagnostics.workerRestarts, fallbacks: s.hostDiagnostics.fallbacks.length};
}

async function rapidChanges(env, item, workerTime) {
  // Send back-to-back resize/config messages through the public Host path.
  const steps = [
    ['1080p',60], ['4k',120], ['off',60], ['2.5k',120], ['off',120], ['1080p',60],
    [item.settings.resolution,item.settings.fps],
  ];
  await env.c.evaluate(`for(const [mode, cap] of ${JSON.stringify(steps)}) {
    ${canvas}.setConfig({windowedResolution:mode,fullscreenResolution:mode,maxFps:cap,fullscreenMaxFps:cap});
  } true`);
  const rejected = await env.c.evaluate(`[
    {maxFps:240}, {maxFps:120,fullscreenMaxFps:0}, {windowedResolution:'720p'},
    {fullscreenResolution:'8k'}, {opacity:1.1}, {gradientStrength:-1}, {followCodex:1}
  ].map(config=>{
    try { ${canvas}.setConfig(config); return false }
    catch(e) { return e instanceof TypeError && e.message.startsWith('Unsupported HALOFLUX setting: ') }
  })`);
  assert.deepEqual(rejected,Array(7).fill(true));
  const final = await verifyView(env,item,[2400,1600],false,workerTime);
  assert.equal(final.gen, 1);
  return {changes:steps.length,rejected:rejected.length};
}

async function sleepWake(env, item, workerTime) {
  const hold = await env.c.evaluate(`(async()=>{
    const h=${canvas}; h.setNativeBlocked(true);
    const a=await h.status();
    await new Promise(resolve=>setTimeout(resolve,180));
    const b=await h.status();
    h.setNativeBlocked(false);
    return [a.currentState,b.currentState,b.frames-a.frames,b.rafCallbacks-a.rafCallbacks];
  })()`);
  assert.deepEqual(hold, ['HIDDEN_SLEEP','HIDDEN_SLEEP',0,0]);
  await verifyView(env,item,[2400,1600],false,workerTime);
}

async function awaitStatus(env, test, label) {
  const until = Date.now() + 10000;
  do {
    const s = await env.c.evaluate(canvas + '?.status()');
    if (s && test(s)) return s;
    await wait(80);
  } while (Date.now() < until);
  throw Error(label);
}

async function contextRecovery(env, item, current, repeat) {
  const targets = {None:empty,[item.name]:item};
  const cleanup = async context => {
    const found = await observe(env,targets,{expected:item.name,allowDisconnected:true});
    assert.equal(found.context,context);
    assert.equal(found.worker,item.worker);
    assert.equal(found.workerTime === current.workerTime,context === 'webgl2');
    const result = await transition(env,targets,found,'None',{recheck:env.check});
    assert.equal(result.status,'COMMITTED');
    assert.equal(result.after.name,'None');
  };

  // Restrict the fault to the current isolated Worker and its one WebGL2 context.
  // Do not instrument or replace any release shader, Worker or Host source.
  await env.check();
  assert.equal(env.sessions.size, 1);
  const {c} = env;
  const child = {sessionId: [...env.sessions][0]};
  assert.equal(await c.evaluate('self.name', child), 'HALOFLUX:haloflux-webgl2');
  const group = 'haloflux-context-test';
  const {result} = await c.call('Runtime.evaluate', {expression:'WebGL2RenderingContext.prototype', objectGroup:group}, child);
  const {objects} = await c.call('Runtime.queryObjects', {prototypeObjectId:result.objectId, objectGroup:group}, child);
  const effect = async operation => {
    const response = await c.call('Runtime.callFunctionOn', {
      objectId:objects.objectId, arguments:[{value:operation}], returnByValue:true,
      functionDeclaration:`function (operation) {
        if(this.length!==1 || !(this[0].canvas instanceof OffscreenCanvas)) return 'unexpected context count';
        if(operation==='first') {
          const ext=this[0].getExtension('WEBGL_lose_context');
          if(!ext) return 'unavailable';
          this.lose=()=>ext.loseContext();
          this.restore=()=>ext.restoreContext();
        }
        const action=operation==='restore'?this.restore:this.lose;
        setTimeout(action,40);
        return 'queued';
      }`,
    }, child);
    assert(!response.exceptionDetails, 'Context exercise failed');
    return response.result.value;
  };
  const first = await effect('first');
  if (first === 'unavailable') {
    await c.call('Runtime.releaseObjectGroup', {objectGroup: group}, child);
    await cleanup('webgl2');
    return {tested:false,reason:'WEBGL_lose_context unavailable'};
  }
  assert.equal(first, 'queued');
  await awaitStatus(env, s => s.contextLost && s.contextLostCount === 1, 'WebGL loss not observed');
  assert.equal(await effect('restore'), 'queued');
  const restored = await awaitStatus(env, s => !s.contextLost && s.contextRestoredCount === 1 &&
    s.deviceEpoch === 2 && s.generationId === 1 && s.running, 'WebGL did not recover');
  assert.deepEqual(restored.drawingBufferPixels, current.buffer);
  assert.equal(restored.scheduler.cadence.timeOrigin, current.workerTime);
  assert.deepEqual(await env.worker(), {sha256:item.worker,timeOrigin:current.workerTime});
  await awaitStatus(env, s => s.submittedFrames > restored.submittedFrames, 'No frames after restore');
  if (!repeat) {
    await c.call('Runtime.releaseObjectGroup', {objectGroup: group}, child);
    await cleanup('webgl2');
    return {tested:true, restored:restored.contextRestoredCount, cleaned:true};
  }
  assert.equal(await effect('again'), 'queued');
  // Repeated context loss retires the entire Worker, including its CDP object group.
  const fallback = await awaitStatus(env, s => s.contextType === '2d' && s.generationId === 2 &&
    s.running && s.frames > 0, 'Canvas2D fallback failed');
  assert.equal(fallback.hostDiagnostics.fallbacks.length, 1);
  assert.equal(fallback.hostDiagnostics.fallbacks[0].code, 'WEBGL_CONTEXT_REPEATED_LOSS');
  assert.equal(fallback.canvas,1);
  assert.deepEqual(fallback.pixels,current.buffer);
  assert.equal(fallback.fpsLimit,item.settings.fps);
  await cleanup('2d');
  return {tested:true, restored:restored.contextRestoredCount, fallback:fallback.contextType, pixels:fallback.pixels, cleaned:true};
}

export async function matrix() {
  return withLab(baseline, async env => {
    const {c, gpu} = env;
    const runs = [], previews = [];
    let targets = {None:empty}, serial = 0;
    const options = {recheck:env.check};
    let current = await observe(env,targets);
    async function select(input) {
      const item = await target(input);
      item.name = 'Build' + ++serial;
      targets = {None:empty, [current.name]:targets[current.name], [item.name]:item};
      const result = await transition(env, targets, current, item.name, options);
      assert.equal(result.status, 'COMMITTED');
      current = result.after;
      return item;
    }
    for (const sceneProfile of ['WALLPAPER_MINE','LAB_MINE']) {
      // Keep the original 4K/120 visual regression independent of the installation defaults.
      const item = await select({sceneProfile,resolution:'4k',fps:120});
      const result = await env.exercise(sceneProfile);
      assert.equal(result.worker,item.worker);
      const states = [...new Set(result.receipts.map(x => x.state))];
      assert.equal(states.length,7);
      previews.push({sceneProfile, states, receipts:result.receipts.length});
      current = await observe(env,targets,{expected:item.name});
    }
    current = (await transition(env,targets,current,'None',options)).after;
    await setView(c,1920,1280,1.25);
    let rapid;
    for (const [resolution, windowPixels, fullPixels] of modes) {
      for (const fps of [120,60]) {
        const initial = resolution==='off' && fps===60;
        const item = await select(initial ? {} : {resolution,fps});
        assert.equal(item.settings.resolution,resolution);
        assert.equal(item.settings.fps,fps);
        const time = current.workerTime;
        const windowed = await verifyView(env,item,windowPixels,false,time);
        const timing = await shortRun(env,windowPixels,fps);
        await fullscreen(c,true);
        const full = await verifyView(env,item,fullPixels,true,time);
        await fullscreen(c,false);
        current = await verifyView(env,item,windowPixels,false,time);
        assert.equal(current.view.dpr,1.25);
        runs.push({resolution, targetFps:fps, dpr:current.view.dpr, window:windowed.buffer, fullscreen:full.buffer, ...timing});
        if (initial) {
          await setView(c,1280,960,1.5);
          const resized = await verifyView(env,item,[1920,1440],false,time);
          runs.at(-1).resized = {dpr:resized.view.dpr, window:resized.buffer};
          await setView(c,1920,1280,1.25);
          rapid = await rapidChanges(env,item,time);
          await sleepWake(env,item,time);
          current = await observe(env,targets,{expected:item.name});
        }
      }
    }
    assert.equal(runs.length,8);
    const rejected = await target({resolution:'1080p',fps:60,gradient:false,opacity:0.25});
    targets[rejected.name] = rejected;
    await assert.rejects(transition(env,targets,current,rejected.name,{...options,fault:'trial'}),
      e => e.code==='INJECTED_FAILURE' && e.detail.recovery==='VERIFIED');
    current = await observe(env,targets,{expected:current.name});
    const config = {resolution:'1080p',fps:60,followCodex:false};
    const final = await select(config);
    const recovery = await contextRecovery(env,final,current,false);
    if (recovery.tested) {
      current = await observe(env,targets,{expected:'None'});
      const fresh = await select(config);
      const repeat = await contextRecovery(env,fresh,current,true);
      assert.equal(repeat.tested,true);
      recovery.repeatedLoss = repeat;
    }
    const status = await c.evaluate('lab.stats()');
    assert(!status.workers && !status.subscriptions && !status.listeners);
    assert.equal(status.workerPeak,1);
    assert.equal(status.subscriptionPeak,1);
    return {gpu, worker:final.worker, previews, runs, rapid, sleepWake:true, rollback:true, recovery, clean:true};
  });
}
