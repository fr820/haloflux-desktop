import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {normalize} from '../settings.mjs';
import {digest,json,root,read} from '../integrity.mjs';
import {target,recipe,verify} from '../build.mjs';
import {storage} from '../store.mjs';
import {manager} from '../controller.mjs';
import {serve} from '../server.mjs';

function temp(t) {
  const dir=mkdtempSync(join(tmpdir(),'HALOFLUX 公开版 '));
  t.after(()=>rmSync(dir,{recursive:true,maxRetries:5}));
  return dir;
}
test('new and reset settings use adaptive 60 while reopening keeps a saved 4K/120 profile',async t=>{
  const dir=temp(t);
  const store=storage(dir);
  const fresh=store.install().settings;
  assert.deepEqual(fresh,{resolution:'off',fps:60,sceneProfile:'WALLPAPER_MINE',
    opacity:0.48,gradient:true,strength:1,followCodex:true});
  assert.equal(normalize({resolution:'4k'}).fps,60);
  assert.equal(normalize({fps:120}).resolution,'off');
  const previous={...fresh,resolution:'4k',fps:120};
  await store.exclusive((data,ops)=>ops.save({...data,settings:previous}));
  const reopened=storage(dir);
  assert.deepEqual(reopened.install().settings,previous);
  const run=manager({store:reopened,check(){},release:'fixture',ctx:{}});
  const init=await run('init');
  assert.deepEqual(init.settings,previous);
  assert.deepEqual(init.defaults,fresh);
  for(const settings of [init.settings,init.defaults]){
    const {config}=await target(settings);
    assert.equal(config.windowedResolution,settings.resolution);
    assert.equal(config.fullscreenResolution,settings.resolution);
    assert.equal(config.maxFps,settings.fps);
    assert.equal(config.fullscreenMaxFps,settings.fps);
  }
  assert.equal((await run('save',{})).code,'SAVED');
  assert.deepEqual(reopened.load().settings,fresh);
});

test('atomic persistence, concurrent manager refusal and preservation of unrelated data',async t=>{
  const store=storage(temp(t));
  const first=store.install();
  await store.exclusive(async(data,ops)=>{
    await assert.rejects(store.exclusive(()=>{}),{code:'BUSY'});
    ops.save({...data,settings:normalize({resolution:'2k',fps:60})});
  });
  assert.equal(store.load().settings.resolution,'2.5k');
  assert.equal(store.install().installId,first.installId);
  const other=join(store.dir,'unrelated.txt');
  writeFileSync(other,'keep');
  await store.exclusive(async(_,ops)=>ops.uninstall());
  assert(!existsSync(store.path));
  assert.equal(read(other),'keep');
  assert.throws(()=>store.install(),{code:'USER_DIRECTORY_CONFLICT'});
});

test('modified settings and receipts are not silently trusted or overwritten', async t=>{
  const store=storage(temp(t));
  store.install();
  const changed=json(store.path);
  changed.data.settings.fps=120;
  writeFileSync(store.path,JSON.stringify(changed));
  assert.throws(()=>store.load(),{code:'STATE_INTEGRITY'});
  assert.throws(()=>store.install(),{code:'STATE_INTEGRITY'});
  assert.deepEqual(json(store.path),changed);
  const item=await target({resolution:'1080p',fps:60});
  const expected=recipe(item,{system:{installed:'fixture'},app:'fixture'},'release','sim');
  const receipt={worker:item.worker,config:digest(item.config),buffer:[1920,1080],limit:60,
    ack:true,hardware:true,subscriptions:1,clean:true};
  const candidate={recipe:expected,receipt,id:digest({recipe:expected,receipt})};
  verify(candidate,expected);
  for (const change of [{config:'edited'},{worker:'replaced'},{limit:120},{hardware:false},
    {ack:false},{buffer:[3840,2160]},{subscriptions:2},{clean:false}]) {
    const altered={recipe:expected,receipt:{...receipt,...change}};
    assert.throws(()=>verify({...altered,id:digest(altered)},expected),{code:'CANDIDATE_INTEGRITY'});
  }
  for(const change of [{domain:'desktop'},{release:'old'},{installed:'other'},{app:'changed'}])
    assert.throws(()=>verify(candidate,{...expected,...change}),{code:'STALE_CANDIDATE'});
});

test('loopback manager requires origin, exact path, ticket and JSON. Close releases port', async t=>{
  const actions=[];
  const {url,close}=await serve(async action=>{actions.push(action);return {ok:true};});
  t.after(close);
  const {origin,hash}=new URL(url);
  const headers={'X-Session':hash.slice(1),origin,'Content-Type':'application/json'};
  const request=(path,override={},body='{"action":"save"}')=>fetch(origin+path,{method:'POST',headers:{...headers,...override},body});
  assert.equal((await request('/api',{'X-Session':'foreign'})).status,403);
  assert.equal((await request('/api',{origin:'null'})).status,403);
  assert.equal((await request('/api',{'Content-Type':'text/plain'})).status,403);
  assert.equal((await request('/api/x')).status,403);
  assert.equal((await request('/api',{},'x'.repeat(4097))).status,413);
  assert.equal((await request('/api',{},'{"action":"startOther"}')).status,400);
  assert.equal((await fetch(origin+'/inputs.json')).status,403);
  assert.deepEqual(actions,[]);
  assert((await request('/api')).ok);
  assert.deepEqual(actions,['save']);
  assert((await request('/api',{},'{"action":"close"}')).ok);
  await assert.rejects(fetch(origin));
});

test('clean build with CRLF, refusal before modified input executes, no manifest regeneration', t=>{
  const dir=temp(t);
  const manifest=json(join(root,'inputs.json'));
  for (const file of ['inputs.json','cli.mjs',...Object.keys(manifest)]) {
    const to=join(dir,file);
    cpSync(join(root,file),to);
    writeFileSync(to,read(to).replaceAll('\n','\r\n'));
  }
  const run=()=>spawnSync(process.execPath,['cli.mjs','build','--json'],{cwd:dir,encoding:'utf8',windowsHide:true});
  const initial=run();
  assert.equal(initial.status,0,initial.stdout);
  assert.equal(JSON.parse(initial.stdout).count,6);
  const before=readFileSync(join(dir,'inputs.json'));
  writeFileSync(join(dir,'engine/index.mjs'),"throw Error('unexpected execution');");
  const invalid=run();
  assert.equal(invalid.status,20);
  assert.match(invalid.stdout,/UNTRUSTED_INPUT/);
  assert.deepEqual(readFileSync(join(dir,'inputs.json')),before);
  writeFileSync(join(dir,'inputs.json'),'{}');
  assert.match(run().stdout,/UNTRUSTED_MANIFEST/);
});
