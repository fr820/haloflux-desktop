import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const trusted = 'e5d511a8374a696996e8d2b02894c6d67531e1a22681344b4cb88028dab2bbc6';
const bootstrap = 'b95e011a3fba28885eb22b1936cc8a0ec47bac4c62326d6b71165a568a672a46';
const help = [
  'HALOFLUX Desktop · Windows x64 · Node 22.4+',
  'node cli.mjs install | settings | preview | doctor | start | activate [id]',
  '             prepare | verify [id] | disable | rollback | uninstall',
  '             check | build | selftest | save <JSON file> | defaults',
  'settings / preview 打开本地模拟预览。Open the local simulator.',
  'start 仅在完全退出客户端后主动开启调试。Quit fully before starting with debugging.',
  'activate / disable / rollback 请在 17 秒内切回主窗口。Focus the main window within 17 seconds.',
  'Use --json for structured results. See README for recovery and the debugging port.',
].join('\n');
const args=process.argv.slice(2);
const structured=args.at(-1)==='--json';
if(structured)args.pop();
const [action='help',arg]=args;
const usage=()=>({ok:false,code:'USAGE',exit:2,message:help});

async function main() {
  if(['help','--help','-h'].includes(action))return {ok:true,code:'HELP',message:help};
  if(!globalThis.WebSocket||Number(process.versions.node.split('.')[0])<22)
    return {ok:false,exit:20,code:'NODE_22_4_REQUIRED',message:'https://nodejs.org/'};
  const bytes=readFileSync(new URL('integrity.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
  if(createHash('sha256').update(bytes).digest('hex')!==bootstrap)throw Error('UNTRUSTED_BOOTSTRAP');
  const {checkBase,digest}=await import('./integrity.mjs');
  const check=()=>checkBase(trusted);
  const count=check();
  if(args.length>2||arg!==undefined&&!['verify','activate','save'].includes(action) ||
     ['verify','activate'].includes(action)&&arg!==undefined&&!/^[a-f0-9]{64}$/.test(arg))return usage();
  if(action==='check')return {ok:true,code:'VERIFIED_INPUTS',count,manifest:trusted};
  if(action==='build') {
    const {target,fingerprint}=await import('./build.mjs');
    const {profiles}=await import('./desktop/scan.mjs');
    const builds={};
    for(const {profile} of profiles.entries)for(const sceneProfile of ['WALLPAPER_MINE','LAB_MINE']){
      const item=await target({sceneProfile},profile);
      builds[profile.appVersion+'/'+sceneProfile]=fingerprint(item);
    }
    check();
    return {ok:true,code:'BUILT',count:Object.keys(builds).length,builds};
  }
  const release=digest([trusted,bootstrap]);
  if(action==='selftest') {
    const {selftest}=await import('./lab/selftest.mjs');
    const results=await selftest({check,release});
    check();
    return {ok:true,code:'SELFTEST_PASSED',...results};
  }
  const {manager}=await import('./controller.mjs');
  const run=manager({check,release});
  if(action==='settings'||action==='preview') {
    const installed=await run('install');
    if(!installed.ok)return installed;
    const {serve}=await import('./server.mjs');
    const {url,close}=await serve(run,check);
    const browser=spawn(join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe'),
      ['--new-window',url],{detached:true,stdio:'ignore'});
    try { await new Promise((ok,fail)=>browser.once('spawn',ok).once('error',fail)); }
    catch (error) { close(); throw error; }
    browser.unref();
    return {...installed,code:'SETTINGS',message:'关闭设置页会停止本地服务。Close the tab to stop the service.'};
  }
  if(action==='save'){
    if(!arg||!arg.toLowerCase().endsWith('.json'))return usage();
    return run('save',JSON.parse(readFileSync(arg,'utf8').replace(/^\uFEFF/,'')));
  }
  if(action==='defaults')return run('save',{});
  if(!['install','start','activate','doctor','prepare','verify','disable','rollback','uninstall'].includes(action))return usage();
  return run(action,undefined,arg);
}
let result;
try { result=await main(); }
catch(e) {
  const integrity=/^UNTRUSTED_/.test(e.message);
  result={ok:false,exit:integrity?20:e instanceof SyntaxError?2:30,
    code:integrity?e.message:e.code??'CHECK_FAILED',
    message:integrity?'请从干净副本恢复文件。Restore a clean copy.':
      action==='selftest'?'隔离测试失败。Run npm test and check Chrome hardware acceleration.':'检查文件、参数与运行环境。Check files, arguments and prerequisites.'};
}
console.log(structured?JSON.stringify(result):result.code==='HELP'?help:JSON.stringify(result,null,2));
process.exitCode=result.ok?0:result.exit??30;
