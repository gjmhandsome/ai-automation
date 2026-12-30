import {test} from 'node:test';
import assert from 'node:assert/strict';
import { Workflow } from '../src/index.ts';

const stage = (id, run, approval = false) => ({ id, run, approval });
const unchanged = text => text;
const mustFail = fn => assert.rejects(async () => fn());

test('ticks respect due times, independent runs and repeated polling', async () => {
  let calls = 0;
  const flow = new Workflow().step(stage('clean', input => { calls++; return input.trim(); }));
  const later = flow.schedule(' late ', 200);
  const earlier = flow.schedule(' early ', 100);
  assert.notEqual(later, earlier);
  assert.deepEqual(await flow.tick(99), []);
  const runs = await flow.tick(100);
  assert.equal(runs.length,1);
  assert.equal(runs[0].id,earlier);
  assert.equal(runs[0].value,'early');
  assert.equal(flow.get(later).status,'scheduled');
  assert.deepEqual(await flow.tick(100), []);
  assert.equal((await flow.tick(300))[0].value,'late');
  assert.equal(calls,2);
});

test('concurrent ticks claim a slow step only once', async () => {
  const permit = Promise.withResolvers();
  let calls = 0;
  const flow = new Workflow().step(stage('slow',async input => {
    calls++;
    await permit.promise;
    return input;
  }));
  const id = flow.schedule('draft',0);
  const one = flow.tick(1);
  const two = flow.tick(1);
  assert.equal(flow.get(id).status,'running');
  permit.resolve();
  const results = (await Promise.all([one,two])).flat();
  assert.equal(results.length,1);
  assert.equal(calls,1);
  assert.equal(results[0].status,'completed');
});

test('editing a returned snapshot cannot bypass the gate or change the input', async () => {
  const flow = new Workflow()
    .step(stage('clean', text => text.trim()))
    .step(stage('approve', text => text.toUpperCase(), true));
  const id = flow.schedule(' reviewed ', 0);
  const [before] = await flow.tick(0);
  assert.equal(before.status,'waiting');
  assert.equal(before.steps[1].attempts,0);
  assert.equal(before.value,'reviewed');
  const view = flow.get(id);
  try {view.steps[1].status = 'completed';view.value = 'altered';} catch {}
  assert.equal(flow.get(id).steps[1].status,'waiting');
  await mustFail(() => flow.resume(id,'yes'));
  const done = await flow.resume(id,true);
  assert.equal(done.status,'completed');
  assert.equal(done.value,'REVIEWED');
  assert.equal(before.status,'waiting');
  await mustFail(() => flow.resume(id,true));
  await mustFail(() => flow.retry(id));
});

test('rejection stops this run even if another approval is submitted', async () => {
  let called = false;
  const flow = new Workflow().step(stage('gate',unchanged,true))
    .step(stage('write', () => {called = true; return 'bad';}));
  const id = flow.schedule('text',0);
  await flow.tick(1);
  assert.equal((await flow.resume(id,false)).status,'rejected');
  await mustFail(() => flow.resume(id,true));
  await mustFail(() => flow.retry(id));
  assert.deepEqual(await flow.tick(100), []);
  assert.equal(called,false);
});

test('a delayed decision for an earlier approval cannot start or reject the next step', async () => {
  let calls = 0;
  const flow = new Workflow().step(stage('draft', unchanged, true))
    .step(stage('format', value => { calls++; return value; }, true));
  const id = flow.schedule('notes', 0);
  await flow.tick(0);
  await mustFail(() => flow.resume(id, true));
  assert.equal((await flow.resume(id, true, 'draft')).status, 'waiting');
  await mustFail(() => flow.resume(id, true, 'draft'));
  await mustFail(() => flow.resume(id, false, 'draft'));
  assert.equal(flow.get(id).steps[1].status, 'waiting');
  assert.equal(calls, 0);
  assert.equal((await flow.resume(id, true, 'format')).status, 'completed');
  assert.equal(calls, 1);
});

test('retry starts at the failed approved step without replaying earlier effects', async () => {
  let reads = 0, attempts = 0;
  const flow = new Workflow().step(stage('read',text => {reads++;return text+' A';}))
    .step(stage('format',async text => {
      if (++attempts === 1) throw new Error('private source detail');
      return text+' B';
    },true))
    .step(stage('review',text => text+' C',true));
  const id = flow.schedule('draft',0);
  await flow.tick(0);
  const failed = await flow.resume(id,true,'format');
  assert.equal(failed.status,'failed');
  assert.equal(failed.value,'draft A');
  assert.ok(failed.steps[1].error);
  assert.doesNotMatch(JSON.stringify(failed), /private source detail/);
  assert.equal(failed.steps[2].status,'pending');
  const results = await Promise.allSettled([flow.retry(id),flow.retry(id)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(flow.get(id).status,'waiting');
  const done = await flow.resume(id,true,'review');
  assert.equal(done.value,'draft A B C');
  assert.equal(reads,1);
  assert.deepEqual(done.steps.map(s=>s.attempts),[1,2,1]);
  assert.equal(done.steps[1].error,undefined);
});

test('invalid runs and changing the scheduled definition are rejected', async () => {
  assert.throws(() => new Workflow().schedule('x',0));
  const flow = new Workflow().step(stage('read', unchanged));
  assert.throws(() => flow.step(stage('read',unchanged)));
  for (const t of [-1, 1.5, NaN, Infinity]) {
    assert.throws(() => flow.schedule('text',t));
    await mustFail(() => flow.tick(t));
  }
  const id = flow.schedule('text',0);
  assert.throws(() => flow.step(stage('extra',unchanged)));
  assert.throws(() => flow.get('missing'));
  await mustFail(() => flow.retry(id));
  await mustFail(() => flow.resume(id,true));
});

test('a non-text step result fails before downstream work', async () => {
  const flow = new Workflow().step(stage('invalid',()=>null)).step(stage('after',unchanged));
  flow.schedule('text',0);
  const [run] = await flow.tick(0);
  assert.equal(run.status,'failed');
  assert.equal(run.steps[1].attempts,0);
});

test('simultaneous human decisions cannot double-execute a gated callback', async () => {
  const permit = Promise.withResolvers();
  let calls = 0;
  const flow = new Workflow().step(stage('gate',async input=>{
    calls++;
    await permit.promise;
    return input;
  },true));
  const id = flow.schedule('review',1);
  await flow.tick(1);
  const first=flow.resume(id,true);
  const second=flow.resume(id,false);
  permit.resolve();
  const results=await Promise.allSettled([first,second]);
  assert.deepEqual(results.map(result=>result.status),['fulfilled','rejected']);
  assert.equal(calls,1);
  assert.equal(flow.get(id).status,'completed');
});

test('a failed item does not prevent a second item in the same tick from finishing', async () => {
  const flow = new Workflow().step(stage('check', input=>{
    if (input==='bad') throw new Error('stop');
    return input;
  }));
  const a=flow.schedule('bad',100);
  const b=flow.schedule('good',100);
  await flow.tick(100);
  assert.equal(flow.get(a).status,'failed');
  assert.equal(flow.get(b).value,'good');
  assert.equal(flow.get(b).status,'completed');
});
