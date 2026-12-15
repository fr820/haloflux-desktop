import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { scan, profiles } from '../desktop/scan.mjs';
import { fixture } from '../desktop/fixtures.mjs';
import { desktopSourceProfiles } from '../engine/desktop/native-source.mjs';

function input(t,kind) {
  const temp=realpathSync(tmpdir());
  const folder=mkdtempSync(join(temp,'HALOFLUX 档位 test-'));
  t.after(()=>{
    assert.equal(dirname(realpathSync(folder)),realpathSync(temp));
    assert.equal(realpathSync(folder),folder);
    rmSync(folder,{recursive:true});
  });
  const {resources,data}=fixture(folder,kind);
  assert.notEqual(scan(resources).status,'EXACT');
  assert.notEqual(scan(resources).status,'ADAPTED');
  return scan(resources,data);
}

test('three pinned profiles match the native adapter and reviewed archive fingerprints',()=>{
  assert.equal(profiles.schema,1);
  assert.deepEqual(profiles.entries.map(e=>e.profile.appVersion),['26.1201.41126','26.1209.22210','26.1209.41427']);
  assert.equal(profiles.baseline,'26.1209.41427');
  assert.equal(createHash('sha256').update(JSON.stringify(profiles.entries)).digest('hex'),
    'b962c1784446b6e93c2f30c2078d7babd2e536cf3a52fddbf25b32f95268a12e');
  assert.deepEqual(profiles.entries.map(e=>e.profile),desktopSourceProfiles);
  for(const entry of profiles.entries) {
    assert.deepEqual(Object.keys(entry.fingerprints),['bootstrap','services','consumer','host']);
    assert.equal(entry.servicesMode,entry.profile.servicesChunk?'dynamic':'static');
    assert.equal(entry.scopedCache,!!entry.profile.cache && !!entry.profile.scope);
  }
});
for(const [kind,version] of [
  ['exact','26.1209.41427'],['upgrade','26.1216.50001'],['rename','26.1216.50002'],
  ['legacy-dynamic','26.1201.41126'],['legacy-static','26.1209.22210'],
])test('isolated entry + fingerprint '+kind,t=>{
  const result=input(t,kind);
  assert.equal(result.status,['upgrade','rename'].includes(kind)?'ADAPTED':'EXACT',result.reason);
  assert.equal(result.version,version);
  assert.equal(result.profile.appVersion,version);
  assert.equal(result.evidence.scopedCache,kind==='legacy-dynamic');
  if(kind==='rename') {
    assert.match(result.profile.bootstrap,/1111111111\.js$/);
    assert.match(result.profile.services,/2222222222\.js$/);
    assert.match(result.profile.consumer,/3333333333\.js$/);
  }
});
for (const [kind,code] of Object.entries({
  drift:'BYTE_DRIFT',missing:'MISSING',broken:'TRUNCATED',oversize:'HEADER_SIZE',
  ambiguous:'AMBIGUOUS',contract:'EXPORT',snapshot:'SNAPSHOT',notification:'NOTIFICATION',
  approval:'EVENT',dispose:'DISPOSE',layout:'LAYOUT',unknown:'UNKNOWN',semantics:'SEMANTICS',
  offset:'MEMBER',unpacked:'MEMBER',link:'MEMBER',integrity:'INTEGRITY',
  'duplicate-key':'DUPLICATE_KEY','layout-index':'LAYOUT_INDEX','bad-reference':'EXPORT','bad-services':'SERVICES',
}))test('reject '+kind,t=>{
  const result=input(t,kind);
  assert.equal(result.status,'NEEDS_REVIEW');
  assert.equal(result.code,code,result.reason);
  assert.equal(result.profile,null);
  assert.ok(result.reason && result.files.length && result.retest.length);
  assert.ok(!JSON.stringify(result).includes('do not execute'));
});
