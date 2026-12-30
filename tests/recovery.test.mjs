import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspect, materialize } from '../src/checkpoint.ts';

const cwd = new URL('../', import.meta.url);
const entry = 'examples/recovery.ts';
function scenario(t) {
  const root = mkdtempSync(join(tmpdir(),'release-test-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const path = join(root,'one');
  function invoke(action, ...args) {
    const run = spawnSync(process.execPath,[entry,action,path,...args,'--json'],{cwd,env:{},encoding:'utf8',timeout:10000});
    assert.ifError(run.error);
    return run;
  }
  function ok(action, ...args) {
    const run = invoke(action, ...args);
    assert.equal(run.status,0,run.stderr);
    return JSON.parse(run.stdout);
  }
  const parallel = (...args) => promisify(execFile)(process.execPath,[entry,args[0],path,...args.slice(1),'--json'],
    {cwd,env:{},timeout:15000}).then(run=>JSON.parse(run.stdout));
  return {root,path,invoke,ok,parallel};
}

test('a decision stays bound to the exact stored input after the source changes', t=>{
  const {root,invoke,ok} = scenario(t);
  const file = join(root,'changes.txt');
  writeFileSync(file,'LN-04 Original text');
  const {id,state,text} = ok('prepare', file);
  assert.equal(state,'waiting');
  assert.equal(text,undefined);
  writeFileSync(file,'LN-04 Different text');
  assert.equal(ok('review').text,'LN-04 · Original text');
  assert.equal(invoke('prepare',file).status,2);
  assert.equal(invoke('format').status,2);
  assert.equal(invoke('approve','stale').status,2);
  assert.equal(invoke('draft').status,2);
  assert.equal(ok('approve',id).state,'approved');
  assert.equal(invoke('reject',id).status,2);
  assert.equal(ok('format').saved,true);
  assert.match(ok('draft').text,/Original text/);
  assert.doesNotMatch(ok('draft').text,/Different text/);
  assert.equal(ok('status').text,undefined);
});

for (const phase of ['before-commit','after-commit']) {
  test('a real child process exits ' + phase + ' and a fresh process recovers', t => {
    const {ok,invoke} = scenario(t);
    const initial = ok('prepare');
    ok('approve',initial.id);
    const crash = invoke('format','--interrupt',phase);
    assert.equal(crash.status,75);
    assert.equal(crash.stdout,'');
    const before = phase === 'before-commit';
    const recovered = ok('status');
    assert.equal(recovered.id,initial.id);
    assert.equal(recovered.state,before ? 'approved' : 'completed');
    assert.deepEqual(recovered.history,before ? ['prepared','approved'] : ['prepared','approved','draft_saved']);
    const first = ok('format');
    assert.equal(first.saved,before);
    const draft = ok('draft').text;
    const retry = ok('format');
    assert.equal(retry.saved,false);
    assert.deepEqual(retry.history,['prepared','approved','draft_saved']);
    assert.equal(ok('draft').text,draft);
    assert.equal((draft.match(/LN-01/g) || []).length,1);
  });
}

test('a rejected run cannot be reopened or formatted', t=>{
  const {ok,invoke} = scenario(t);
  const {id}=ok('prepare');
  assert.equal(ok('reject',id).state,'rejected');
  assert.equal(invoke('approve',id).status,2);
  assert.equal(invoke('format').status,2);
  assert.deepEqual(ok('status').history,['prepared','rejected']);
});

test('two reviewers racing in different processes commit exactly one decision', async t=>{
  const {ok,parallel}=scenario(t);
  const {id} = ok('prepare');
  const choices = await Promise.allSettled([parallel('approve',id),parallel('reject',id)]);
  assert.equal(choices.filter(c => c.status === 'fulfilled').length,1);
  const status = ok('status');
  assert.equal(status.history.length,2);
  assert.equal(status.state,choices[0].status === 'fulfilled' ? 'approved' : 'rejected');
  const loser = choices.find(c=>c.status==='rejected');
  assert.equal(loser.reason.code,2);
});

test('four independent workers agree on one committed draft', async t => {
  const {path,ok,parallel}=scenario(t);
  ok('approve',ok('prepare').id);
  const results=await Promise.all(Array.from({length:4},()=>parallel('format')));
  assert.equal(results.filter(r=>r.saved).length,1);
  assert(results.every(r=>r.state==='completed'));
  const db = new DatabaseSync(join(path,'release.sqlite'),{readOnly:true});
  try {
    assert.equal(db.prepare('SELECT COUNT(draft) AS n FROM release').get().n,1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM history WHERE kind='draft_saved'").get().n,1);
  } finally { db.close(); }
});

test('the draft and history roll back together on an exception inside the transaction', async t => {
  const {path,ok} = scenario(t);
  ok('approve',ok('prepare').id);
  await assert.rejects(materialize(path,phase=>{
    if (phase === 'before-commit') throw new Error('stop');
  }),/stop/);
  const snapshot = inspect(path);
  assert.equal(snapshot.draft,null);
  assert.deepEqual(snapshot.history,['prepared','approved']);
  assert.equal((await materialize(path)).saved,true);
});

test('refuse malformed inputs and unsupported checkpoint versions before altering them',t=>{
  const {path,root,ok,invoke}=scenario(t);
  const file = join(root,'changes.txt');
  for(const contents of ['LN-99 original\nLN-99 duplicate','LN-01 test\0private','x'.repeat(65537),Buffer.from([255,255])]){
    writeFileSync(file,contents);
    const result=invoke('prepare',file);
    assert.equal(result.status,2);
    assert.doesNotMatch(result.stderr,/private|at file:|changes\.txt/);
  }
  assert.equal(invoke('prepare','--interrupt','before-commit').status,2);
  const {id}=ok('prepare');
  const db = new DatabaseSync(join(path,'release.sqlite'));
  try {
    db.exec('PRAGMA user_version = 999');
    assert.equal(invoke('approve',id).status,2);
    assert.equal(db.prepare('SELECT state FROM release').get().state,'waiting');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,999);
  } finally { db.close(); }
});
