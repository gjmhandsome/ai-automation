import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {runFormatter} from '../src/index.ts';

const text = 'Fix export spacing\nAdd a café filter · 新功能';
const cli = (args, input = '') => {
  const child = spawnSync(process.execPath, ['examples/demo.ts',...args], {
    cwd:new URL('../',import.meta.url), input, env:{}, encoding:'utf8', timeout:10_000,
  });
  assert.ifError(child.error);
  return child;
};

test('the actual Node subprocess formats UTF-8 lines in both supported formats',async () => {
  assert.equal(await runFormatter(text), '# Release Brief (draft)\n\n- Fix export spacing\n- Add a café filter · 新功能');
  assert.equal(await runFormatter(text,{format:'plain'}), 'Release Brief (draft)\n\n'+text);
});

test('bad formats, empty input, invalid timeout and byte limits are enforced',async () => {
  const fail = (value, options) => assert.rejects(async () => runFormatter(value,options));
  await fail('sample',{format:'unknown'});
  await fail('   ');
  await fail(text,{timeoutMs:0});
  await fail('界'.repeat(23000));
  await fail('A'.repeat(65535));
});

test('default and recovery demos produce the same local draft', () => {
  const ordinary = cli([]);
  const recovery = cli(['--retry']);
  for(const run of [ordinary,recovery]) {
    assert.equal(run.status,0,run.stderr);
    assert.match(run.stdout,/# Release Brief \(draft\)/);
  }
  const bullets = s=>s.split('\n').filter(line=>line.startsWith('- '));
  assert.ok(bullets(ordinary.stdout).length > 0);
  assert.deepEqual(bullets(recovery.stdout),bullets(ordinary.stdout));
});

test('review mode needs affirmative input and rejects a closed input stream', () => {
  for(const input of ['n\n', '\n', '']) {
    const denied=cli(['--review'],input);
    assert.equal(denied.status,1);
    assert.doesNotMatch(denied.stdout,/# Release Brief/);
  }
  const yes=cli(['--review'],'y\n');
  assert.equal(yes.status,0,yes.stderr);
  assert.match(yes.stdout,/# Release Brief/);
});

test('a deadline shorter than local process startup reports a timeout',async () => {
  await assert.rejects(runFormatter('review',{timeoutMs:1}),/timed out/i);
});
