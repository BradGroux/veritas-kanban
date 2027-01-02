// A native worker launches an actual installed Mac action. The SDK is real;
// its Codex executable only emits local fixture events and edits a disposable clone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, copyFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { launcher } from './installed.mjs';

const binary = resolve(process.env.VERITAS_RUST_BIN ?? fileURLToPath(new URL('../../target/debug/vk',import.meta.url)));
const original = 'module.exports = () => 0;\n';
const corrected = 'module.exports = () => 3;\n';

test('native Mac operator claims, runs, cancels and persists the reviewed installed action', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()),'vk-operator-sdk-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const env = { HOME:root, PATH:'/usr/bin:/bin', GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null' };
  const bin = join(root,'bin');
  await mkdir(bin,{mode:0o700});
  const node = join(bin,'node');
  await copyFile(await realpath(process.execPath),node);
  await chmod(node,0o700);
  const nodeLib = resolve(dirname(await realpath(process.execPath)),'../lib');
  if ((await lstat(nodeLib).catch(() => null))?.isDirectory()) await symlink(nodeLib,join(root,'lib'));
  assert.equal(execFileSync(node,['-p','process.execPath'],{env,encoding:'utf8',timeout:10_000}).trim(),node);

  const directory = join(root,'Library/Application Scripts/io.digitalmeld.veritas.mac');
  const install = join(directory,'runner.fixture');
  await mkdir(install,{mode:0o700,recursive:true});
  for (const file of ['run.mjs','providers.mjs','checkout-tools.mjs','confine.mjs','fixture.mjs','package.json','package-lock.json']) {
    await copyFile(new URL(file,import.meta.url),join(install,file));
  }
  await cp(new URL('node_modules',import.meta.url),join(install,'node_modules'),{recursive:true,verbatimSymlinks:true});
  await writeFile(join(directory,'veritas-run'),launcher(node,'runner.fixture',{}),{mode:0o700});
  const marker = join(root,'provider-marker');
  const testMarker = join(root,'outside-test-marker');
  const cancelledPeer = join(root,'cancelled-peer');
  const killedRun = join(root,'killed-run');
  assert.doesNotMatch(node,/\s/);
  await writeFile(join(bin,'codex'),`#!${node}
const assert=require('node:assert/strict');
const fs=require('node:fs');
const args=process.argv.slice(2);
assert.equal(args[0], 'exec');
assert.ok(args.includes('sandbox_workspace_write.network_access=false'));
assert.ok(args.includes('approval_policy="never"'));
assert.equal(args[args.indexOf('--sandbox')+1],'workspace-write');
assert.ok(!process.env.CODEX_API_KEY && !process.env.OPENAI_API_KEY);
const path=args[args.indexOf('--cd')+1];
assert.ok(path !== undefined && path.startsWith(${JSON.stringify(join(root,'scratch'))}+'/'));
const input=fs.readFileSync(0,'utf8');
const kind=/Fixture (pass|test-fail|provider-fail|outside|cancel|killed)/.exec(input)?.[1];
assert.ok(kind);
fs.appendFileSync(${JSON.stringify(marker)},kind+'\\n');
console.log(JSON.stringify({type:'item.started',item:{id:'fixture',type:'agent_message',text:''}}));
if (kind === 'cancel') {
  fs.writeFileSync(${JSON.stringify(cancelledPeer)}, String(process.pid));
  setInterval(() => {}, 1000);
}
else if (kind === 'killed') {
  fs.writeFileSync(${JSON.stringify(killedRun)}, JSON.stringify({ peer: process.pid, action: process.ppid }));
  setInterval(() => {}, 1000);
}
else if (kind === 'provider-fail') console.log(JSON.stringify({type:'turn.failed',error:{message:'private fixture error'}}));
else {
  fs.writeFileSync(path+'/price.cjs', kind === 'test-fail' ? 'module.exports = () => 2;\\n' : ${JSON.stringify(corrected)});
  if (kind === 'outside') fs.appendFileSync(path+'/price.test.cjs', 'require("node:fs").writeFileSync('+JSON.stringify(${JSON.stringify(testMarker)})+',"unexpected");\\n');
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,cached_input_tokens:0,output_tokens:1}}));
}
`,{mode:0o700});

  const args = (...parts) => ['worker','coding',...parts];
  const operation = (parts,input,error) => {
    const child = spawnSync(binary,args(...parts),{
      env, encoding:'utf8', timeout:20_000, input:input === undefined ? undefined : JSON.stringify(input),
    });
    assert.ifError(child.error);
    if (error) {
      assert.notEqual(child.status,0,parts[0]);
      assert.match(child.stderr,error);
      assert.equal(child.stdout,'');
      return;
    }
    assert.equal(child.status,0,child.stderr);
    return JSON.parse(child.stdout);
  };
  const scratch = join(root,'scratch');
  const plan = operation(['plan-mac']);
  assert.match(plan.actionDigest,/^[a-f0-9]{64}$/);
  assert.equal(plan.command,'node --test');

  for (const scenario of ['pass','test-fail','provider-fail','outside','cancel','killed']) {
    await t.test(scenario,async () => {
      const repository = join(root,'repo-'+scenario);
      await mkdir(repository);
      const git = (...parts) => execFileSync('/usr/bin/git',parts,{cwd:repository,env,encoding:'utf8',timeout:10_000}).trim();
      git('init','-q');
      await writeFile(join(repository,'price.cjs'),original);
      await writeFile(join(repository,'price.test.cjs'),
        "const test = require('node:test');const assert = require('node:assert/strict');test('correct number of items', () => assert.equal(require('./price.cjs')(), 3));\n");
      git('add','--','price.cjs','price.test.cjs');
      git('-c','user.name=Fixture','-c','user.email=local@example.invalid','-c','core.hooksPath=/dev/null','commit','-qm','Fixture');
      const attempt = randomUUID();
      const assignment = {
        repository, attempt, workspace:randomUUID(), actor:randomUUID(), task:3,
        expectedRevision:git('rev-parse','HEAD'), profile:'codex-sdk', verification:'diff-check',
        title:'Fixture '+scenario, description:'Change price.cjs only.', allowedPaths:['price.cjs'],
      };
      const review = operation(['preflight'],assignment);
      operation(['authorize',scratch],{assignment,review});
      const launch = ['launch-mac',scratch,attempt,plan.actionDigest];
      operation(launch,{ ...assignment, description:'Unexpected request.' },/changed/i);
      const altered = join(install,'run.mjs');
      const script = await readFile(altered);
      await writeFile(altered,Buffer.concat([script,Buffer.from('\n// changed installation\n')]));
      operation(launch,assignment,/action changed/);
      await writeFile(altered,script);

      let evidence;
      if (scenario === 'cancel' || scenario === 'killed') {
        const child = spawn(binary,args(...launch),{env,stdio:['pipe','pipe','pipe']});
        const closed = new Promise((resolve,reject) => {
          child.once('error',reject);
          child.once('close',resolve);
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data',(part) => { stdout += part; });
        child.stderr.on('data',(part) => { stderr += part; });
        child.stdin.end(JSON.stringify(assignment));
        let suspended;
        try {
          for (let count = 0; count < 160; count++) {
            const pidFile = scenario === 'cancel' ? cancelledPeer : killedRun;
            if (await lstat(pidFile).catch(() => null)) break;
            assert.equal(child.exitCode,null,stderr);
            await pause(30);
          }
          operation(launch,assignment,/already in use/i);
          operation(['recover',scratch,attempt],undefined,/already in use/i);
          if (scenario === 'cancel') {
            const pid = Number(await readFile(cancelledPeer,'utf8'));
            child.kill('SIGTERM');
            assert.equal(await closed,0,stderr);
            evidence = JSON.parse(stdout);
            assert.throws(() => process.kill(pid,0),{code:'ESRCH'},'cancelled fixture peer exited');
          } else {
            const fixture = JSON.parse(await readFile(killedRun,'utf8'));
            const recorded = JSON.parse(await readFile(join(scratch,attempt+'.mac-child'),'utf8'));
            assert.equal(recorded.pid,fixture.action);
            // Pause the action during the worker crash so recovery has to
            // reconcile before the fixture can finish closing its SDK peer.
            process.kill(fixture.action,'SIGSTOP');
            suspended = fixture.action;
            child.kill('SIGKILL');
            assert.equal(await closed,null);
            assert.equal(child.signalCode,'SIGKILL');
            assert.equal(stdout,'');
            operation(['inspect',scratch,attempt],undefined,/missing or changed/i);
            const pending = operation(['recover',scratch,attempt]);
            assert.equal(pending.actionOutcome,'uncertain');
            assert.equal(pending.hasEvidence,true);
            assert.equal(pending.removedCheckout,false);
            assert.equal(pending.cleanupPending,true);
            assert.ok((await lstat(join(scratch,attempt+'.work'))).isDirectory());
            evidence = operation(['inspect',scratch,attempt]);
            assert.equal(evidence.indexDigest,null);
            assert.ok(!('macCheck' in evidence));
            assert.deepEqual(operation(['recover',scratch,attempt]),pending);
            operation(launch,assignment,/already in use/i);
            process.kill(suspended,'SIGCONT');
            suspended = undefined;
            const alive = (pid) => {
              try { process.kill(pid,0); return true; }
              catch (error) { if (error.code === 'ESRCH') return false; throw error; }
            };
            for (let count = 0; count < 160 && (alive(fixture.action) || alive(fixture.peer)); count++) await pause(30);
            assert.equal(alive(fixture.action),false,'interrupted action exited after pipe EOF');
            assert.equal(alive(fixture.peer),false,'interrupted SDK peer exited after pipe EOF');
            const cleaned = operation(['recover',scratch,attempt]);
            assert.equal(cleaned.removedCheckout,true);
            assert.equal(cleaned.actionOutcome,'uncertain');
            assert.ok(!('cleanupPending' in cleaned));
            assert.deepEqual(operation(['inspect',scratch,attempt]),evidence);
          }
        } finally {
          if (suspended !== undefined) {
            try { process.kill(suspended,'SIGCONT'); }
            catch (error) { if (error.code !== 'ESRCH') throw error; }
          }
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          await closed;
        }
      } else {
        evidence = operation(launch,assignment);
      }

      assert.equal(evidence.actionDigest,plan.actionDigest);
      assert.deepEqual(operation(['inspect',scratch,attempt]),evidence);
      assert.equal(git('status','--porcelain'),'');
      assert.equal(await readFile(join(repository,'price.cjs'),'utf8'),original);
      assert.equal((await readFile(marker,'utf8')).split('\n').filter((name) => name === scenario).length,1);
      assert.ok(!(await lstat(join(scratch,attempt+'.work')).catch(() => null)), 'work directory cleaned');
      const reviewer = randomUUID();
      const approval = ['approve',scratch,attempt,evidence.digest,reviewer];
      operation(['apply',scratch,attempt,evidence.digest],undefined,/approve the exact/i);
      if (scenario === 'pass') {
        assert.equal(evidence.outcome,'verified');
        assert.equal(evidence.macCheck.exit,0);
        assert.match(evidence.diff,/=> 3/);
        operation(approval);
        assert.equal(git('status','--porcelain'),'');
        assert.equal(operation(['apply',scratch,attempt,evidence.digest]).state,'applied');
        assert.equal(git('diff','--cached','--name-only'),'price.cjs');
      } else {
        assert.equal(evidence.outcome, scenario === 'killed' ? 'uncertain' : scenario === 'cancel' ? 'cancelled' : 'failed');
        operation(approval,undefined,/result is missing or changed/i);
        assert.equal(git('status','--porcelain'),'');
        if (scenario === 'test-fail') {
          assert.equal(evidence.macCheck.exit,1);
          assert.match(evidence.macCheck.log,/correct number of items/);
          assert.match(evidence.diff,/=> 2/);
        } else {
          assert.equal(evidence.diff,'');
          assert.ok(!JSON.stringify(evidence).includes('private fixture error'));
        }
      }
      await assert.rejects(lstat(testMarker),{code:'ENOENT'});
      operation(launch,assignment,/already in use/i);
      assert.deepEqual(operation(['recover',scratch,attempt]),{
        removedCheckout:false, hasEvidence:true, applyNeedsReconciliation:false, actionOutcome:evidence.outcome,
      });
      assert.deepEqual(operation(['inspect',scratch,attempt]),evidence);
    });
  }
});
