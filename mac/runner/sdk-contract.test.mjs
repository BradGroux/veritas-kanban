// Run the installed SDK against an isolated executable. No account or live service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture } from './fixture.mjs';
import { execute } from './run.mjs';
import { dispatch } from './providers.mjs';

test('Codex SDK preserves checkout isolation, streaming, failure, cancellation and test evidence', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'vk-sdk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const job = { ...fixture(), profile: 'codex-sdk', attempt: crypto.randomUUID() };
  t.after(() => rm(job.repository, { recursive: true, force: true }));
  const original = await readFile(join(job.repository, 'price.cjs'), 'utf8');
  const program = `#!${process.execPath}
const fs=require('node:fs');
const assert=require('node:assert/strict');
const args=process.argv.slice(2);
assert.equal(args[0],'exec');
assert.ok(args.includes('sandbox_workspace_write.network_access=false'));
assert.ok(args.includes('approval_policy="never"'));
assert.equal(args[args.indexOf('--sandbox')+1],'workspace-write');
assert.ok(!args.some(arg=>arg.includes('Fixture assignment')));
assert.ok(!process.env.CODEX_API_KEY && !process.env.OPENAI_API_KEY);
const cwd=args[args.indexOf('--cd')+1];
assert.ok(cwd && cwd!==process.env.SOURCE && fs.existsSync(cwd+'/price.cjs'));
assert.ok(fs.readFileSync(0,'utf8').includes('Fixture assignment'));
console.log(JSON.stringify({type:'item.started',item:{id:'fixture',type:'agent_message',text:''}}));
if(process.env.CASE==='cancel')setTimeout(()=>process.exit(2),5000);
if(process.env.CASE==='failure')console.log(JSON.stringify({type:'turn.failed',error:{message:'fixture'}}));
if(process.env.CASE==='success'){
 fs.writeFileSync(cwd+'/price.cjs','module.exports = (p,q) => p*q;');
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,cached_input_tokens:0,output_tokens:1}}));
}
`;
  await writeFile(join(root, 'codex'), program, { mode: 0o700 });
  for (const scenario of ['success', 'failure', 'incomplete', 'cancel']) {
    const events = [];
    const controller = new AbortController();
    const run = execute(
      { ...job, title: 'Fixture assignment' },
      (message) => {
        events.push(message);
        if (scenario === 'cancel' && message === 'Codex SDK started work.') controller.abort();
      },
      controller.signal,
      (input) =>
        dispatch({
          ...input,
          env: { PATH: root, HOME: root, SOURCE: job.repository, CASE: scenario },
        })
    );
    if (scenario === 'success') {
      const result = await run;
      assert.equal(result.attempt, job.attempt);
      assert.equal(result.exit, 0);
      assert.equal(result.command, 'node --test');
      assert.match(result.log, /multiple units/);
      assert.match(result.diff, /p\*q/);
    } else if (scenario === 'failure') await assert.rejects(run, /SDK turn failed/);
    else if (scenario === 'incomplete') await assert.rejects(run, /no completed turn/);
    else {
      await assert.rejects(run, /abort|SIGTERM|cancel/i);
      assert.ok(controller.signal.aborted);
    }
    assert.equal(events.filter((m) => m === 'Codex SDK started work.').length, 1);
    assert.equal(await readFile(join(job.repository, 'price.cjs'), 'utf8'), original);
  }
});
