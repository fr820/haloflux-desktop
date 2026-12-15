// Synthetic archives. No official bytes or stored verification results.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { profiles } from './scan.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const fp=s=>[Buffer.byteLength(s),sha(s)];
const hostPath='.vite/build/app-server-host.js';
const indexPath='webview/index.html';
const detachedPath='webview/detached-window.html';
const layoutPath='webview/assets/layout.fixture.js';
const layout='data-rail-home-surface data-app-shell-frame data-app-shell-main-surface';
const end=asset=>'\n//# sourceMappingURL='+asset.split('/').at(-1)+'.map';
const chunk=asset=>asset.split('/').at(-1).split('.')[0];
const tag=asset=>asset.split('.').at(-2);

function fakeText(p) {
  // Deliberately independent test inputs, not imported scanner token lists.
  const events=[
    'getThreadExecutionState inProgress activeTurnId subscribe notification Symbol.dispose onRpcBroken',
    'turn/started turn/completed item/started item/completed serverRequest/resolved thread/status/changed',
    'item/reasoning/summaryPartAdded item/reasoning/summaryTextDelta item/reasoning/textDelta',
    'item/agentMessage/delta item/commandExecution/outputDelta item/fileChange/outputDelta item/mcpToolCall/progress',
    'item/commandExecution/requestApproval item/fileChange/requestApproval item/permissions/requestApproval willRetry',
  ].join(' ');
  const markers=[
    'local-thread data-app-shell-active-page data-app-shell-workspace data-codex-composer-root',
    'data-app-action-sidebar-thread-row data-app-action-sidebar-thread-active data-app-action-sidebar-thread-id',
    'data-app-action-sidebar-thread-host-id data-sidebar-archive-thread-id',
  ].join(' ');
  const service=p.servicesChunk?', '+p.servicesChunk+':"'+tag(p.services)+'"':'';
  return {
    index:'<meta name="codex-primary-runtime-preload" content="/'+p.consumer+'">'+
      '<script type="module" src="'+p.bootstrap+'"></script>',
    detached:'<script type="module" src="/'+p.services+'"></script>',
    host:'// fixture host\n'+events,
    bootstrap:'fixture.j="'+chunk(p.bootstrap)+'";'+p.manager+'(appServices:1); {'+
      p.consumerChunk+':"'+tag(p.consumer)+'"'+service+'} export{load as __webpack_require__};'+end(p.bootstrap),
    services:'fixture.j="'+chunk(p.services)+'";'+p.manager+'(appServices:1)'+end(p.services),
    consumer:'__rspack_esm_ids=['+p.consumerChunk+']; require("'+p.manager+'").appServices.appServerManagers; '+
      'approval-request approval-resolved turn-interrupt-started requestId conversationId '+
      markers+' '+events+end(p.consumer),
  };
}

function makeArchive(files,kind) {
  const root={files:{}};
  const parts=[];
  let pos=0;
  for(const [path,source] of Object.entries(files)) {
    const steps=path.split('/');
    const name=steps.pop();
    let node=root;
    for(const step of steps)node=node.files[step]??={files:{}};
    const bytes=Buffer.from(source);
    const row=node.files[name]={offset:String(pos),size:bytes.length,integrity:{algorithm:'SHA256',hash:sha(bytes)}};
    if(path===hostPath) {
      if(kind==='unpacked')row.unpacked=true;
      if(kind==='link')row.link='outside';
      if(kind==='offset')row.offset='9007199254740992';
      if(kind==='integrity')row.integrity.hash='0'.repeat(64);
    }
    parts.push(bytes);
    pos+=bytes.length;
  }
  let json=JSON.stringify(root);
  if(kind==='duplicate-key')json=json.replace('"files":','"fi\\u006ces":{},"files":');
  const body=Buffer.from(json);
  const size=8+Math.ceil(body.length/4)*4;
  const header=Buffer.alloc(8+size);
  header.writeUInt32LE(4);
  header.writeUInt32LE(size,4);
  header.writeUInt32LE(size-4,8);
  header.writeUInt32LE(body.length,12);
  body.copy(header,16);
  if(kind==='oversize')header.writeUInt32LE(0xffffffff,4);
  if(kind==='broken')return header.subarray(0,5);
  return Buffer.concat([header,...parts]);
}

export function fixture(dir,kind='exact') {
  const template=kind==='legacy-dynamic'?0:kind==='legacy-static'?1:2;
  const original=structuredClone(profiles.entries[template]);
  const initial=original.profile;
  const clean=fakeText(initial);
  original.fingerprints=Object.fromEntries(['bootstrap','consumer','services','host'].map(k=>[k,fp(clean[k])]));
  if(template===2) {
    original.index=fp(clean.index);
    original.detached=fp(clean.detached);
    original.layoutIndex=[1,sha(JSON.stringify([[layoutPath,...fp(layout)]]))];
  }
  const data={schema:1, baseline:initial.appVersion,binding:'isolated-fixture',entries:[original]};
  const p={...initial};
  if(kind==='rename'||kind==='bad-reference') {
    p.appVersion='26.1216.50002';
    for(const [i,role] of ['bootstrap','services','consumer'].entries())
      p[role]=p[role].replace(/\.[a-f0-9]{10}\.js$/,'.'+String(i+1).repeat(10)+'.js');
  } else if(kind==='unknown')p.appVersion='25.1010.12345';
  else if(!['exact','drift','legacy-dynamic','legacy-static'].includes(kind))p.appVersion='26.1216.50001';

  const text=fakeText(p);
  switch(kind) {
    case 'exact': case 'upgrade': case 'rename': case 'unknown': case 'missing': case 'broken':
    case 'ambiguous': case 'layout-index': case 'offset': case 'integrity': case 'link':
    case 'duplicate-key': case 'oversize': case 'unpacked': case 'legacy-dynamic': case 'legacy-static': break;
    case 'drift': text.host=text.host.replace('fixture','fixturz');break;
    case 'contract': case 'export': text.bootstrap=text.bootstrap.replace(p.manager,'newX');break;
    case 'snapshot': text.host=text.host.replace('activeTurnId','currentTurnId');break;
    case 'notification': text.consumer=text.consumer.replace('item/agentMessage/delta','other');break;
    case 'approval': text.consumer=text.consumer.replace('approval-resolved','new-resolved');break;
    case 'dispose': text.host=text.host.replace('Symbol.dispose','other');break;
    case 'layout': text.consumer=text.consumer.replace('data-app-shell-active-page','new-attr');break;
    case 'semantics': text.host+=';throw Error("do not execute")';break;
    case 'bad-reference': text.bootstrap=text.bootstrap.replace(tag(p.consumer),tag(initial.consumer));break;
    case 'bad-services': text.detached=text.detached.replace(p.services,'assets/unknown.js');break;
    default: throw new Error('Unknown fixture');
  }
  const app={'package.json':JSON.stringify({version:p.appVersion}),[hostPath]:text.host};
  const web={
    [indexPath]:text.index,
    [detachedPath]:text.detached,
    ['webview'+p.bootstrap]:text.bootstrap,
    ['webview/'+p.consumer]:text.consumer,
    ['webview/'+p.services]:text.services,
    [layoutPath]:kind==='layout-index'?'unknown shell':layout,
  };
  if(kind==='missing')delete web['webview/'+p.consumer];
  if(kind==='ambiguous')web['webview/'+p.consumer.replace(tag(p.consumer),'f'.repeat(10))]=text.consumer;
  mkdirSync(dir,{recursive:true});
  const resources=mkdtempSync(join(dir,'fixture-'));
  writeFileSync(join(resources,'app.asar'),makeArchive(app,kind),{flag:'wx'});
  writeFileSync(join(resources,'webview.asar'),makeArchive(web,kind),{flag:'wx'});
  return {resources,data};
}
