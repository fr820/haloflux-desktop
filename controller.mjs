import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { normalize } from './settings.mjs';
import { digest, json, root } from './integrity.mjs';
import { target, empty, recipe, prepare, verify } from './build.mjs';
import { inspectSystem, withPage, startDesktop } from './desktop/official.mjs';
import { scan } from './desktop/scan.mjs';
import { observe, transition, requireFact as need, Refusal } from './transaction.mjs';
import { storage } from './store.mjs';

const version=json(join(root,'package.json')).version;
const supported=app=>['EXACT','ADAPTED'].includes(app?.status);
const advice=code=>{
  if (/ACCESS|QUERY|DENIED/.test(code)) return '系统查询受限，请检查系统权限和脚本策略。Check system permissions and script policy.';
  if (/FOCUS/.test(code)) return '17 秒内切回唯一主窗口。Focus the single client window within 17 seconds.';
  if (/DAEMON|FOREIGN|CONFLICT/.test(code)) return '保留其他背景，先用其原入口停用。Disable the other controller with its own tools.';
  if (/LISTENER|NOT_RUNNING|EXIT_CLIENT/.test(code)) return '完全退出客户端后用 start 启动调试。Quit the client fully and use start.';
  if (/REVIEW|UNTRUSTED|VERSION|AMBIGUOUS|IDENTITY/.test(code)) return '保持现状，核对安装与兼容版本。Check the installation and supported versions.';
  if (/FOREGROUND|NATIVE|ACK/.test(code)) return '展开侧栏并选择一个本地会话。Open the sidebar and select one local thread.';
  if (/CANDIDATE/.test(code)) return '检查设置和安装版本后重新 prepare。Check settings and installation before preparing again.';
  if (/HISTORY|REPLACED/.test(code)) return '无匹配的同窗口恢复记录。No matching history for this document.';
  if (/CHROME|HARDWARE/.test(code)) return '检查 Chrome x64 与硬件加速。Check Chrome x64 and hardware acceleration.';
  return '请运行 doctor --json 并查阅 README。Run doctor --json and check the README.';
};
const official={
  domain:'desktop',inspect:inspectSystem,page:withPage,start:startDesktop,
  identify:installed=>scan(installed.resources),
};

async function factsFor(ctx) {
  const system=await ctx.inspect();
  const app=system.installed.trusted?ctx.identify(system.installed):null;
  const blockers=[...system.blockers];
  if(!supported(app)) blockers.unshift(app?.status??system.blockers[0]??'UNTRUSTED_INSTALL');
  return {system,app,blockers:[...new Set(blockers)]};
}
function statusFor(facts,s) {
  return {store:facts.system.installed.storeVersion,internal:facts.app?.version,
    compatibility:facts.app?.status,blockers:facts.blockers,detail:facts.app?.code,
    connected:!!s?.mounted&&!s.issue&&s.link?.subscriptions===1, state:s?.link?.state,
    reason:s?.link?.reason??s?.issue??facts.blockers[0]??(s?.mounted?null:'UNMOUNTED'),
    buffer:s?.buffer,targetFps:s?.limit,callbackHz:s?.callbackHz,drawFps:s?.drawFps,
    fallback:s?.fallbacks?s.fallback??s.context:undefined,subscriptions:s?.link?.subscriptions,ack:s?.ack};
}
function result(code,extra={}) {return {ok:true,code,version,...extra};}
function problem(error,extra={}) {
  const code=/^[A-Z][A-Z_0-9]+$/.test(error.code)?error.code:'CHECK_FAILED';
  const exit=code==='INVALID_SETTINGS'||code==='USAGE'?2:code==='NEEDS_REVIEW'?10:
    ['ERR_ASSERTION','CHECK_FAILED','SELFTEST_FAILED'].includes(code)?30:20;
  const committed=error.detail?.committed===true;
  const message=committed?'页面已切换，最终确认未完成。先诊断，再按需撤回。Page changed. Run doctor before rollback.':advice(code);
  return {ok:false,code,exit,version,message,committed,recovery:error.detail?.recovery,...extra};
}
async function sample(env,targets,before) {
  if(!before.running || before.issue) return before;
  await delay(550);
  const after=await observe(env,targets,{diagnose:true});
  need(before.workerTime===after.workerTime,'INSTANCE_REPLACED');
  if(after.clock>before.clock) {
    after.drawFps=1000*(after.frames-before.frames)/(after.clock-before.clock);
    after.callbackHz=1000*(after.callbacks-before.callbacks)/(after.clock-before.clock);
  }
  return after;
}

// Tests supply an in-process lab context only. The CLI has no endpoint, executable,
// identity or profile override, and production never evaluates stored source.
export function manager({check,release,store=storage(),ctx=official}) {
  const makeRecipe=(item,facts)=>recipe(item,facts,release,ctx.domain);
  const build=async (settings,facts,owner,name)=>target(settings,facts.app.profile,owner,name);
  async function page(action,facts,data,storeOps,candidate) {
    const readOnly=action==='doctor',rollback=action==='rollback',disable=action==='disable';
    const {system}=facts;
    need(!facts.blockers.length,facts.blockers[0]);
    return ctx.page(system,async env=>{
      need(ctx.domain==='desktop'?!env.adapt:typeof env.adapt==='function','WRONG_DOMAIN');
      const session=digest([ctx.domain,data?.installId,system.identity,env.documentHash??env.origin,digest(facts.app)]);
      if(!readOnly) {
        const deadline=Date.now()+17000;
        while(!await env.c.evaluate('document.hasFocus()&&!document.hidden')){
          need(Date.now()<deadline,'FOCUS_REQUIRED');
          await delay(250);
        }
      }
      await env.check();
      const historyOptions=[data?.history,data?.trial].filter(h=>h?.session===session);
      const targets={None:empty};
      const restore=async (record,name)=>{
        const item=await build(record.candidate.recipe.settings,facts,record.owner,name);
        verify(record.candidate,makeRecipe(item,facts));
        return item;
      };
      for (const h of historyOptions) {
        if(h.active) {
          const name=h===data.history?'Current':'Trial';
          targets[name]=await restore(h.active,name);
        }
      }
      const before=await observe(env,targets,{diagnose:readOnly,allowDisconnected:disable,settle:readOnly?0:1200});
      const history=historyOptions.find(h=>before.name==='None'?!h.active:h.active?.owner===before.owner);
      if(readOnly) {
        const actual=await sample(env,targets,before);
        const status=statusFor(facts,actual);
        if(actual.issue)return problem(new Refusal(actual.issue),{status});
        return result('DIAGNOSED',{status});
      }
      need(history||before.name==='None','NO_SAME_INSTANCE_HISTORY');
      if(rollback)need(history?.canUndo,'NO_SAME_INSTANCE_HISTORY');
      const from=targets[before.name];
      let goal=empty;
      if(rollback && history.previous) {
        candidate=history.previous;
        goal=await restore({candidate},'Next');
      } else if(!rollback && !disable) {
        goal=await restore({candidate},'Next');
      }
      if(goal.engine===from.engine)goal=from;
      else targets[goal.name]=goal;
      const change={session,canUndo:!rollback,active:goal===empty?null:{candidate,owner:goal.owner},
        previous:!rollback&&from!==empty?history.active.candidate:null};
      const recheck=async()=>{
        check();
        storeOps.check();
        need(digest(ctx.identify(system.installed))===digest(facts.app),'INPUT_CHANGED');
        if(goal!==empty)verify(candidate,makeRecipe(goal,facts));
      };
      // Stage proof before page commit. If the process dies, select only the
      // record carrying this exact document and the surviving handle's marker.
      const record=async()=>storeOps.save({...data,history:history??null,trial:change});
      const {status:outcome,after}=await transition(env,targets,before,goal.name,
        {recheck,record,fault:ctx.fault});
      if(outcome==='INTERRUPTED') throw new Refusal('INTERRUPTED');
      const saved={...data,history:outcome==='UNCHANGED'?history??null:change,trial:null};
      if(goal!==empty){
        saved.settings=goal.settings;
        saved.candidate=candidate;
      }
      try { storeOps.save(saved); }
      catch(error) {
        if(outcome==='COMMITTED')throw new Refusal('SAVE_AFTER_COMMIT',{committed:true,recovery:'UNCONFIRMED'});
        throw error;
      }
      return result(outcome,{settings:saved.settings,status:statusFor(facts,after)});
    });
  }

  async function run(action,settings,id) {
    check();
    if(action==='install'){
      need(process.platform==='win32' && process.arch==='x64','WINDOWS_X64_REQUIRED');
      need(existsSync(join(process.env.ProgramFiles,'Google/Chrome/Application/chrome.exe')),'CHROME_REQUIRED');
      const facts=await factsFor(ctx);
      const data=store.install();
      return result('INSTALLED',{settings:data.settings,status:statusFor(facts),previewOnly:!supported(facts.app)});
    }
    if(action==='init') {
      const data=store.load();
      need(data,'INSTALL_FIRST');
      return result('READY',{settings:data.settings,defaults:normalize()});
    }
    if(action==='start') {
      const {status,store,internal}=await ctx.start();
      return result(status,{status:{store,internal,connected:false,reason:'UNMOUNTED'}});
    }
    if(action==='doctor'){
      const facts=await factsFor(ctx);
      try { return await page(action,facts,store.load()); }
      catch(e){return problem(e,{status:statusFor(facts)});}
    }
    if(action==='uninstall' && !store.load())return result('ABSENT');
    return store.exclusive(async (data,ops)=>{
      if(action==='save'){
        data.settings=normalize(settings);
        ops.save(data);
        return result('SAVED',{settings:data.settings});
      }
      if(action==='uninstall') {
        if(data.history?.active||data.trial?.active) {
          const facts=await factsFor(ctx);
          if(!facts.blockers.length)await page('disable',facts,data,ops);
          else need(facts.blockers.includes('NOT_RUNNING') &&
            facts.blockers.every(b=>['NOT_RUNNING','NO_LISTENER','NOT_INSTALLED','NEEDS_REVIEW'].includes(b)),
            'DISABLE_OR_EXIT_FIRST');
        }
        ops.uninstall();
        return result('UNINSTALLED');
      }
      need(['prepare','verify','activate','disable','rollback'].includes(action),'USAGE');
      const facts=await factsFor(ctx);
      need(supported(facts.app),facts.blockers[0]);
      if(action==='rollback'||action==='disable')return page(action,facts,data,ops);
      const item=await build(settings??data.settings,facts);
      const expected=makeRecipe(item,facts);
      let candidate=data.candidate;
      const same=candidate&&digest(candidate.recipe)===digest(expected);
      if(action==='verify'||id||same)verify(candidate,expected,id);
      else {
        candidate=await prepare(item,facts.app.profile,expected);
        check();
        const now=await factsFor(ctx);
        need(digest(makeRecipe(item,now))===digest(expected),'INPUT_CHANGED');
      }
      if(action==='activate')return page(action,facts,data,ops,candidate);
      if(action==='prepare'&&!same)ops.save({...data,candidate});
      return result(action==='verify'?'VERIFIED':same?'REUSED':'PREPARED',
        {id:candidate.id,receipt:candidate.receipt,status:statusFor(facts)});
    });
  }
  return async (...args)=>{try{return await run(...args);}catch(e){return problem(e);}};
}
