// HALOFLUX · https://github.com/Ryder191/haloflux · PolyForm Noncommercial 1.0.0
// Read only the named members required by the desktop adapter.
// Archive input is always data. Never import, evaluate, or write it to disk.
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const profiles = JSON.parse(readFileSync(new URL('profiles.json', import.meta.url), 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fingerprint = bytes => [Buffer.byteLength(bytes), sha(bytes)];
const same = (a,b) => a?.[0] === b?.[0] && a?.[1] === b?.[1];
const MiB = 1024 ** 2;
const utf8 = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});
class Refusal extends Error {
  constructor(code, message, file='scan.mjs') { super(message); this.code=code; this.file=file; }
}
function check(value, code, message, file) {
  if (!value) throw new Refusal(code, message, file);
}

// JSON.parse alone quietly accepts repeated keys. Count syntactic keys and
// compare with the parsed shape so duplicate members, even escaped, fail closed.
function json(bytes) {
  const text = utf8.decode(bytes);
  const obj = JSON.parse(text);
  let keys = 0, inString = false;
  for (let i=0; i<text.length; i++) {
    const c = text[i];
    if (inString && c==='\\') ++i;
    else if (c==='"') inString=!inString;
    else if (!inString && c===':') ++keys;
  }
  function visit(node, depth) {
    if (!node || typeof node!=='object') return;
    check(depth<64,'DEPTH','JSON 嵌套超过限制');
    if (!Array.isArray(node)) keys-=Object.keys(node).length;
    for (const child of Object.values(node)) visit(child,depth+1);
  }
  visit(obj,0);
  check(keys===0, 'DUPLICATE_KEY', '索引或版本文件存在重复键');
  return obj;
}

function archive(path, inspect) {
  const stat=lstatSync(path);
  check(stat.isFile() && !stat.isSymbolicLink(), 'ARCHIVE_TYPE','归档不是常规文件');
  const fd=openSync(path,'r');
  try {
    const before=fstatSync(fd), size=before.size;
    check(before.ino===stat.ino && before.dev===stat.dev, 'REPLACED','归档已被替换');
    const read=(length, offset)=>{
      const data=Buffer.alloc(length);
      for(let filled=0;filled<length;) {
        const n=readSync(fd,data,filled,length-filled,offset+filled);
        check(n,'TRUNCATED','归档被截断');
        filled+=n;
      }
      return data;
    };
    const prefix=read(8,0), headerSize=prefix.readUInt32LE(4);
    check(prefix.readUInt32LE(0)===4 && headerSize>=8 && headerSize<=16*MiB && headerSize<=size-8,
      'HEADER_SIZE','ASAR 头长度无效');
    const header=read(headerSize,8), length=header.readUInt32LE(4);
    check(header.readUInt32LE(0)===headerSize-4 && headerSize===8+4*Math.ceil(length/4),
      'HEADER','ASAR 索引长度无效');
    const root=json(header.subarray(8,8+length));
    const lookup=name=>{
      let m=root;
      for(const part of name.split('/')) {
        check(m?.files && !m.link && !m.unpacked && !Array.isArray(m.files) && Object.hasOwn(m.files,part),
          'MISSING','缺少成员或父项不可读取 '+name);
        m=m.files[part];
      }
      return m;
    };
    const load=(name,max=MiB)=>{
      const member=lookup(name);
      const start=8+headerSize+Number(member?.offset);
      check(member && !member.unpacked && !member.link && !member.files && typeof member.offset==='string' &&
        /^(?:0|[1-9]\d*)$/.test(member.offset) && Number.isSafeInteger(start) &&
        Number.isSafeInteger(member.size) && member.size>0 && member.size<=max &&
        start<=size && member.size<=size-start, 'MEMBER','成员越界、链接或格式无效 '+name);
      const bytes=read(member.size,start);
      if (member.integrity) {
        check(member.integrity.algorithm==='SHA256' && member.integrity.hash===sha(bytes),
          'INTEGRITY','ASAR 成员声明与实际字节不符 '+name);
      }
      return bytes;
    };
    const result=inspect({lookup,load});
    for(const after of [fstatSync(fd),lstatSync(path)]) {
      check(['size','ino','dev','mtimeMs','ctimeMs'].every(k=>before[k]===after[k]),
        'REPLACED','检查期间归档发生变化');
    }
    return result;
  } finally { closeSync(fd); }
}

const nativeFile='engine/desktop/native-source.mjs';
const layoutFile='engine/desktop/foreground.mjs';
const hostPath='.vite/build/app-server-host.js';
const indexPath='webview/index.html';
const detachedPath='webview/detached-window.html';
const paths=p=>({bootstrap:'webview'+p.bootstrap, services:'webview/'+p.services, consumer:'webview/'+p.consumer});
const assetRE=/^((?:\/)?assets\/(?:async\/)?)(\d+)\.([a-f0-9]{10})\.js$/;
const idOf=path=>assetRE.exec(path)?.[2];
const tagOf=path=>assetRE.exec(path)?.[3];
const baseName=path=>path.slice(path.lastIndexOf('/')+1);

// Match only the existing entry IDs, in exactly the known directories.
// A new chunk number or unproven ownership needs a human review.
function mapAsset(web,path,role) {
  const [,prefix,id]=assetRE.exec(path);
  const dir='webview/'+prefix.replace(/^\//,'').slice(0,-1);
  const names=Object.keys(web.lookup(dir).files)
    .filter(name=>name.startsWith(id+'.') && name.endsWith('.js'));
  check(names.length!==0,'MISSING',role+' 入口不存在 '+path,nativeFile);
  check(names.length===1,'AMBIGUOUS',role+' 入口不唯一 '+id,nativeFile);
  const entry=prefix+names[0];
  check(assetRE.test(entry),'NAME',role+' 文件名不符合原有构建格式',nativeFile);
  return entry;
}

// The four assets do not own every shell selector. Pin the remaining
// JS/CSS/HTML layout dependencies by *index* integrity, without reading them.
function layoutIndex(web,profile) {
  const excluded=new Set([indexPath,detachedPath,...Object.values(paths(profile))]);
  const rows=[];
  function walk(member,prefix) {
    for(const [key,child] of Object.entries(member.files)) {
      const path=prefix+'/'+key;
      if(child.files) walk(child,path);
      else if(!excluded.has(path) && /\.(?:js|html|css)$/i.test(path)) {
        check(child.integrity?.algorithm==='SHA256' && /^[0-9a-f]{64}$/.test(child.integrity.hash) &&
          !child.link && !child.unpacked && Number.isSafeInteger(child.size),
          'LAYOUT_UNPROVEN','布局依赖缺少可比较的索引摘要',layoutFile);
        rows.push([path,child.size,child.integrity.hash]);
      }
    }
  }
  walk(web.lookup('webview'),'webview');
  rows.sort(([a],[b])=>a<b?-1:a>b?1:0);
  return [rows.length,sha(JSON.stringify(rows))];
}

const notifications=['turn/started','turn/completed','item/started','item/completed','serverRequest/resolved',
  'thread/status/changed','item/reasoning/summaryPartAdded','item/reasoning/summaryTextDelta',
  'item/reasoning/textDelta','item/agentMessage/delta','item/commandExecution/outputDelta',
  'item/fileChange/outputDelta','item/mcpToolCall/progress','willRetry'];
const approval=['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval'];
const selectors=['data-app-shell-active-page','data-app-shell-workspace','data-codex-composer-root',
  'data-app-action-sidebar-thread-row','data-app-action-sidebar-thread-active','data-app-action-sidebar-thread-id',
  'data-app-action-sidebar-thread-host-id','data-sidebar-archive-thread-id','local-thread'];
function contract(text,p) {
  const required=(role,tokens,code,file=nativeFile)=>{
    const missing=tokens.filter(t=>!text[role].includes(t));
    check(!missing.length,code,role+' 缺少 '+missing.join('、'),file);
  };
  required('index',['<script type="module" src="'+p.bootstrap+'">','content="/'+p.consumer+'"'],'SCRIPT');
  // The static services asset is an entry in detached-window, not the main
  // page's manager. The main page resolves GaA7 in its own bootstrap.
  required('detached',['<script type="module" src="/'+p.services+'">'],'SERVICES');
  required('bootstrap',[p.manager+'(','appServices:',' as __webpack_require__','.j="'+idOf(p.bootstrap)+'"',
    p.consumerChunk+':"'+tagOf(p.consumer)+'"'],'EXPORT');
  required('services',[p.manager+'(','appServices:','.j="'+idOf(p.services)+'"'],'EXPORT');
  required('consumer',['("'+p.manager+'")','appServices.appServerManagers','__rspack_esm_ids=['+p.consumerChunk+']'],'OWNER');
  for(const role of ['consumer','host']) {
    required(role,['getThreadExecutionState','inProgress','activeTurnId'],'SNAPSHOT');
    required(role,['subscribe','notification',...notifications],'NOTIFICATION');
    required(role,approval,'APPROVAL');
    required(role,['Symbol.dispose','onRpcBroken'],'DISPOSE');
  }
  required('consumer',['approval-request','approval-resolved','turn-interrupt-started','requestId','conversationId'],'EVENT');
  required('consumer',selectors,'LAYOUT',layoutFile);
}

// Undo only these concrete, structurally identified names. Exact equality
// after reversal, not the presence of keywords, is the compatibility proof.
function restoreNames(text,p,old) {
  const out={...text};
  const once=(role,current,prior)=>{
    const at=out[role].indexOf(current);
    check(at>=0 && out[role].lastIndexOf(current)===at,'REFERENCE',role+' 重命名引用缺失或不唯一',nativeFile);
    out[role]=out[role].slice(0,at)+prior+out[role].slice(at+current.length);
  };
  for(const role of ['bootstrap','consumer','services']) {
    if(p[role]===old[role])continue;
    const map=path=>'//# sourceMappingURL='+baseName(path)+'.map';
    once(role,map(p[role]),map(old[role]));
    if(role==='bootstrap')once('index','src="'+p.bootstrap+'"','src="'+old.bootstrap+'"');
    if(role==='services')once('detached','src="/'+p.services+'"','src="/'+old.services+'"');
    if(role==='consumer') {
      once('index','content="/'+p.consumer+'"','content="/'+old.consumer+'"');
      const token=profile=>profile.consumerChunk+':"'+tagOf(profile.consumer)+'"';
      once('bootstrap',token(p),token(old));
    }
  }
  return out;
}

function newer(version,base) {
  if(!/^[1-9]\d\.\d{3,4}\.[1-9]\d{2,5}$/.test(version))return false;
  const parts=version.split('.').map(Number), reference=base.split('.').map(Number);
  const i=parts.findIndex((n,i)=>n!==reference[i]);
  return i>=0 && parts[i]>reference[i];
}

export function scan(resources,data=profiles) {
  let at='app.asar',version=null,reference=null;
  const fingerprints={}, changes=[];
  try {
    return archive(join(resources,at),app=>{
      at='app.asar/package.json';
      const meta=app.load('package.json');
      fingerprints.package=fingerprint(meta);
      const raw=json(meta).version;
      check(typeof raw==='string' && /^\d{1,4}(?:\.\d{1,6}){2}$/.test(raw),'VERSION','内部版本缺失或格式不明','profiles.json');
      version=raw;
      const exact=data.entries.find(e=>e.profile.appVersion===version);
      const ref=exact??data.entries.find(e=>e.profile.appVersion===data.baseline);
      check(data.schema===1 && ref, 'PROFILES','缺少参考档位','profiles.json');
      const old=ref.profile;
      reference=old.appVersion;
      if(!exact)changes.push({role:'version',from:reference,to:version});
      at='app.asar/'+hostPath;
      const host=app.load(hostPath,8*MiB);
      fingerprints.host=fingerprint(host);
      at='webview.asar';
      return archive(join(resources,at),web=>{
        const p={...old,appVersion:version};
        const text={host:utf8.decode(host)};
        for(const role of ['bootstrap','services','consumer']) {
          at='webview.asar/'+role;
          p[role]=mapAsset(web,old[role],role);
          if(old[role]!==p[role]) changes.push({role,from:old[role],to:p[role]});
          const bytes=web.load(paths(p)[role],role==='consumer'?16*MiB:2*MiB);
          fingerprints[role]=fingerprint(bytes);
          text[role]=utf8.decode(bytes);
        }
        const current=!!ref.index;
        at='webview.asar/'+indexPath;
        const index=web.load(indexPath);
        text.index=utf8.decode(index);
        fingerprints.index=fingerprint(index);
        if(current) {
          at='webview.asar/'+detachedPath;
          const detached=web.load(detachedPath);
          text.detached=utf8.decode(detached);
          fingerprints.detached=fingerprint(detached);
        }
        const expected={...ref.fingerprints,...(current && {index:ref.index,detached:ref.detached})};
        for(const role of Object.keys(expected)) {
          if(!same(fingerprints[role],expected[role]))
            changes.push({role,expected:expected[role],actual:fingerprints[role]});
        }
        check(exact || newer(version,reference),'UNKNOWN','没有可用于此内部版本的上游适配证据','profiles.json');
        check(!exact || !changes.length,'BYTE_DRIFT','已收录版本发生路径或字节漂移，禁止自动收录','profiles.json');
        at='webview.asar/entry';
        const boot='src="'+p.bootstrap+'"';
        check(text.index.includes(boot) && text.index.indexOf(boot)===text.index.lastIndexOf(boot),
          'SCRIPT','启动脚本引用缺失或不唯一',nativeFile);
        if(current) {
          at='webview.asar/layout-index';
          const layout=layoutIndex(web,p);
          if(!same(layout,ref.layoutIndex)) {
            changes.push({role:'layoutIndex',expected:ref.layoutIndex,actual:layout});
            throw new Refusal('LAYOUT_INDEX','其它布局依赖的索引变化，无法证明前台选择器仍有效',layoutFile);
          }
          at='webview.asar + app.asar/contracts';
          contract(text,p);
          const restored=restoreNames(text,p,old);
          for(const role of Object.keys(expected)) {
            check(same(fingerprint(restored[role]),expected[role]),'SEMANTICS',
              role+' 在还原已知引用后仍存在字节差异，接口语义或归属未证实',role==='index'?layoutFile:nativeFile);
          }
        } else {
          check(exact,'HISTORICAL','历史档位只允许精确匹配','profiles.json');
          if(p.servicesChunk)check(text.bootstrap.includes(String(p.servicesChunk)) &&
            text.bootstrap.includes(tagOf(p.services)),'DYNAMIC','动态 services 映射不明',nativeFile);
        }
        return {status:exact?'EXACT':'ADAPTED',version,reference,profile:p,fingerprints,changes,
          evidence:{services:ref.servicesMode,scopedCache:ref.scopedCache,manager:p.manager,
            proof:current?'pinned-equivalence':'historical-exact',
            ...(current && {layoutIndex:ref.layoutIndex,selectors,notifications,approval,
              references:{bootstrap:indexPath,consumer:'index preload + bootstrap chunk map',services:detachedPath,manager:'bootstrap'},
              snapshot:['getThreadExecutionState','inProgress','activeTurnId'],release:['Symbol.dispose','onRpcBroken']})}};
      });
    });
  } catch(err) {
    const denied=['EACCES','EPERM','EBUSY','EIO','EMFILE'].includes(err.code);
    const refusal=err instanceof Refusal;
    const code=refusal?err.code:denied?'ACCESS':err.code==='ENOENT'?'MISSING_ARCHIVE':'CORRUPT';
    const reason=refusal?err.message:denied?'归档权限不足或读取被阻止':code==='MISSING_ARCHIVE'?'缺少归档':'归档索引或成员编码损坏';
    return {status:denied?'BLOCKED':'NEEDS_REVIEW',version,reference,profile:null,fingerprints,changes,
      code,at,reason,files:denied?[]:[...new Set([err.file??'scan.mjs','profiles.json'])]
        .map(name=>name.startsWith('engine/')?name:'desktop/'+name),
      retest:['node cli.mjs selftest','node cli.mjs prepare']};
  }
}
