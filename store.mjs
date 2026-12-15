import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync,
  rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { normalize } from './settings.mjs';
import { digest } from './integrity.mjs';

const product = 'fr820/haloflux-desktop:1';
function need(test,code='USER_DIRECTORY_CONFLICT') {
  if (!test) throw Object.assign(Error(code),{code});
}
function plain(path) {
  const stat = lstatSync(path);
  need(stat.isFile() && stat.nlink === 1 && stat.size < 4*1024*1024 && realpathSync(path) === path);
  return readFileSync(path,'utf8');
}

// Use one atomic document. Never clear a directory recursively or follow junctions.
export function storage(base = process.env.LOCALAPPDATA) {
  const dir = resolve(realpathSync(base),'HALOFLUX-Desktop');
  const path = join(dir,'state.json'), lock = join(dir,'owner.lock');
  function checkDir() {
    need(lstatSync(dir).isDirectory() && realpathSync(dir)===dir);
  }
  function load() {
    if (!existsSync(dir)) return null;
    checkDir();
    need(existsSync(path));
    const {data,checksum} = JSON.parse(plain(path));
    need(data.product===product && data.installId && digest(data)===checksum,'STATE_INTEGRITY');
    normalize(data.settings);
    return data;
  }
  function write(data) {
    checkDir();
    const temp = join(dir,randomUUID()+'.tmp');
    writeFileSync(temp,JSON.stringify({data,checksum:digest(data)}),{flag:'wx',flush:true});
    try { renameSync(temp,path); } catch (e) { unlinkSync(temp); throw e; }
  }
  function install() {
    if (existsSync(dir)) return load();
    mkdirSync(dir);
    const state = {product,installId:randomUUID(),settings:normalize(),candidate:null,history:null,trial:null};
    write(state);
    return state;
  }
  async function exclusive(task) {
    const current = load();
    need(current,'INSTALL_FIRST');
    if (existsSync(lock)) {
      const lease = JSON.parse(plain(lock));
      need(lease.installId===current.installId && Number.isSafeInteger(lease.pid) && lease.pid>0);
      let gone=false;
      try { process.kill(lease.pid,0); } catch (e) { gone=e.code==='ESRCH'; }
      need(gone,'BUSY');
      if (JSON.parse(plain(lock)).nonce===lease.nonce) unlinkSync(lock);
    }
    const token=JSON.stringify({pid:process.pid,installId:current.installId,nonce:randomUUID()});
    writeFileSync(lock,token,{flag:'wx'});
    let removed=false;
    try {
      let saved=load();
      function unchanged() {
        need(!removed && plain(lock)===token && digest(saved)===digest(load()),'CONCURRENT_CHANGE');
      }
      return await task(structuredClone(saved),{
        check:unchanged,
        save(next) {
          unchanged();
          write(next);
          saved=structuredClone(next);
          unchanged();
        },
        uninstall() {
          unchanged();
          unlinkSync(path);
          removed=true;
        },
      });
    } finally {
      if (plain(lock)===token) unlinkSync(lock);
      if (removed) {
        try { rmdirSync(dir); } catch (e) { if(e.code!=='ENOTEMPTY')throw e; }
      }
    }
  }
  return {install,load,exclusive,path,dir};
}
