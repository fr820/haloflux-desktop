import {randomUUID} from 'node:crypto';
import {assemble,expectedPixels} from './engine/index.mjs';
import {normalize} from './settings.mjs';
import {sha, digest} from './integrity.mjs';
import {profiles} from './desktop/scan.mjs';
import {observe, transition, requireFact} from './transaction.mjs';
import {withLab} from './lab/host.mjs';

export const empty = Object.freeze({name:'None',engine:null,worker:null,source:null});
export const baseline = profiles.entries.find(e=>e.profile.appVersion===profiles.baseline).profile;
export async function target(input,profile=baseline,owner=randomUUID(),name='Next') {
  const settings=normalize(input);
  const item=await assemble(settings,profile);
  return {...item,settings,owner,name};
}
export function fingerprint(item) {
  return {engine:item.engine,worker:item.worker,config:digest(item.config),source:sha(item.source)};
}

export async function rehearse(item,profile) {
  return withLab(profile,async env=>{
    requireFact(env.gpu.hardware,'HARDWARE_REQUIRED');
    const targets={None:empty,Next:item};
    const opts={recheck:env.check};
    const before=await observe(env,targets);
    const {after}=await transition(env,targets,before,'Next',opts);
    const result=await transition(env,targets,after,'Next',opts);
    requireFact(result.status==='UNCHANGED' && result.after.workerTime===after.workerTime,'DUPLICATE_WORKER');
    await transition(env,targets,result.after,'None',opts);
    const stats=await env.c.evaluate('lab.stats()');
    requireFact(!stats.workers && !stats.subscriptions && !stats.listeners,'LEAK');
    return {worker:after.worker,config:digest(after.config),buffer:after.buffer,limit:after.limit,
      ack:after.ack,hardware:env.gpu.hardware,subscriptions:after.link.subscriptions,clean:true};
  });
}
export function recipe(item,facts,release,domain) {
  return {release,domain,app:digest(facts.app),installed:digest(facts.system.installed),
    settings:item.settings,build:fingerprint(item)};
}
export function verify(candidate,expected,id) {
  requireFact(candidate,'NO_CANDIDATE');
  const {recipe,receipt}=candidate;
  requireFact(digest(recipe)===digest(expected),'STALE_CANDIDATE');
  const pixels=expectedPixels(expected.settings,{width:1920,height:1080,dpr:2,fullscreen:false});
  requireFact(candidate.id===digest({recipe,receipt}) && (!id||id===candidate.id) &&
    receipt.worker===expected.build.worker && receipt.config===expected.build.config &&
    receipt.limit===expected.settings.fps && receipt.ack===true && receipt.clean===true &&
    receipt.hardware===true && receipt.subscriptions===Number(expected.settings.followCodex) &&
    digest(receipt.buffer)===digest(pixels), 'CANDIDATE_INTEGRITY');
}
export async function prepare(item,profile,expected) {
  const receipt=await rehearse(item,profile);
  const candidate={recipe:expected,receipt,id:digest({recipe:expected,receipt})};
  verify(candidate,expected);
  return candidate;
}
