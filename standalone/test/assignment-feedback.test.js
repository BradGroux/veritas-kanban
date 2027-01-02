import test from 'node:test';
import assert from 'node:assert/strict';
import { launch, start, synced } from './support.js';

test('a rejected Mac assignment stays visible after the Run panel refresh', async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const reason = 'The repository has unsaved changes. Choose a clean checkout.';
  await page.addInitScript((message) => {
    window.webkit = {
      messageHandlers: {
        codingTask: {
          postMessage: async (payload) => {
            if (payload.action === 'check') {
              window.setupRequest = payload;
              return {
                protocol: 'setup-v1',
                profile: payload.profile,
                test: payload.test,
                agent: 'available',
                verification: 'missing',
                scratch: 'full',
                revision: 'a'.repeat(40),
              };
            }
            throw Error(message);
          },
        },
      },
    };
  }, reason);
  await page.goto(host.url + '/?personal');
  await page.waitForSelector('header');
  await synced(page);
  const button = (name) => page.getByRole('button', { name, exact: true }).first().click();
  await button('New task');
  await page.fill('.screen [name=title]', 'Fix input validation');
  await page.click('.screen .primary');
  await synced(page);
  if (!(await page.getByRole('button', { name: 'Run options' }).count()))
    await page
      .getByRole('button', { name: /Fix input validation/ })
      .first()
      .click();
  await page.evaluate(() => {
    db.automation = true;
    render();
  });
  await button('Run options');
  const snapshot = () => page.evaluate(async () => (await api('state')).shared.tasks);
  const before = await snapshot();
  assert.deepEqual(await page.evaluate(()=>[
    'Temporary storage is full. No task was sent.',
    'Run evidence exceeds the attachment limit.',
    'Make room for the patch and test output before retrying.',
    'Patch exceeds 200 KB. Split this task.',
    'Check the repository.', 'Update veritas-run.', 'Timed out.'
  ].map(codingFailureCode)),['SPACE-01','SPACE-02','SPACE-02','SPACE-02','GIT-01','SETUP-01','RUN-01']);
  assert.match(await page.locator('[data-coding-optional]').innerText(), /Optional setup for developers.*Boards, checklists, the Library and Ask AI work without this/);
  assert.match(await page.locator('[data-coding-optional] a').first().getAttribute('href'), /docs\/v7\/PROVIDERS\.md#install-without-a-source-checkout/);
  assert.match(await page.locator('[data-coding-optional] a').nth(1).getAttribute('href'), /mac\/runner\/install\.sh/);
  await page.selectOption('#coding-provider', 'copilot');
  await page.selectOption('#coding-test', 'swift');
  await button('Check setup');
  await page.waitForFunction(() => !codingJob);
  const {attempt, ...setupRequest} = await page.evaluate(() => window.setupRequest);
  assert.match(attempt,/^[0-9a-f-]{36}$/);
  assert.deepEqual(setupRequest, {
    action: 'check',
    profile: 'copilot',
    test: 'swift',
  });
  assert.match(
    await page.locator('#coding-progress').innerText(),
    /Install the selected test tool.*Temporary storage is full/
  );
  assert.equal(await page.locator('[data-setup-part="action"]').getAttribute('data-setup-status'), 'ready');
  assert.equal(await page.locator('[data-setup-part="repo"]').getAttribute('data-setup-status'), 'ready');
  assert.equal(await page.locator('[data-setup-part="agent"]').getAttribute('data-setup-status'), 'ready');
  assert.equal(await page.locator('[data-setup-part="verification"]').getAttribute('data-setup-status'), 'missing');
  assert.equal(await page.locator('[data-setup-part="scratch"]').getAttribute('data-setup-status'), 'missing');
  assert.match(await page.locator('[data-setup-part="verification"] a').getAttribute('href'), /docs\/v7\/PROVIDERS\.md#set-up-a-coding-agent/);
  assert.match(await page.innerText('[data-fix-code]'), /SPACE-01/);
  assert.match(await page.textContent('body'), /Free space at the backup destination is unknown/);
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'storage',{configurable:true,value:{
      estimate:async()=>{throw Error('No estimate')}
    }});
    document.body.append(document.createElement('vk-storage-status'));
  });
  await page.waitForFunction(()=>{
    const size=document.querySelector('vk-storage-status [data-size]').textContent;
    return size.includes('Estimated personal backup') && size.includes('Browser storage estimate unavailable');
  });
  assert.equal(await page.locator('vk-storage-status [role=alert]').count(),0);
  assert.deepEqual(await snapshot(),before);
  await page.evaluate(()=>{
    document.querySelector('vk-storage-status').remove();
    delete navigator.storage;
  });
  await page.selectOption('#coding-test', 'node');
  assert.equal(await page.locator('[data-setup-checklist]').count(), 0);
  assert.doesNotMatch(await page.locator('#coding-progress').innerText(), /storage is full/);
  await button('Choose repository…');
  await page.waitForFunction(() => !codingJob);
  assert.equal(await page.locator('#toast').innerText(), reason);
  assert.match(await page.evaluate(()=>codingHistory(task().id)),/Waiting for confirmation · Check the repository/);
  assert.deepEqual(await snapshot(), before);
  await page.evaluate(() => {
    window.webkit.messageHandlers.codingTask.postMessage = async () => {
      throw Error('Assignment cancelled.');
    };
  });
  await button('Check setup');
  await page.waitForFunction(() => !codingJob);
  assert.equal(await page.innerText('#coding-progress'), 'Setup cancelled. No task was sent.');
  assert.equal(await page.locator('[data-fix-code]').count(), 0);
  await button('Choose repository…');
  await page.waitForFunction(() => !codingJob);
  const cancelled = 'Assignment cancelled. No task was sent.';
  assert.equal(await page.innerText('#toast'), cancelled);
  assert.equal(await page.locator('[data-fix-code]').count(), 0);
  const lastRun = page.locator('[data-coding-history] li').first();
  assert.ok((await lastRun.textContent()).endsWith(cancelled));
  await page.evaluate(() => {
    window.reviewMessages = [];
    window.webkit.messageHandlers.codingTask.postMessage = async ({action,attempt}) => {
      reviewMessages.push([action,attempt]);
      if (action === 'cancel') {
        rejectReview(Error('Assignment cancelled.'));
        return true;
      }
      beginCodingReview(attempt);
      return new Promise((_,reject) => { window.rejectReview = reject; });
    };
  });
  await button('Choose repository…');
  await page.waitForFunction(() => codingJob?.reviewing);
  const pending = await page.evaluate(() => codingJob.attempt);
  await page.evaluate(() => { switchSection('Plan'); switchSection('Run'); });
  await page.waitForFunction(() => !codingJob);
  assert.deepEqual(await page.evaluate(() => reviewMessages), [['run',pending],['cancel',pending]]);
  assert.equal(await page.evaluate(id => finishCodingReview(id),pending),false);
  assert.ok((await lastRun.textContent()).endsWith(cancelled));
  await button('Choose repository…');
  await page.waitForFunction(() => codingJob?.reviewing);
  const editing = await page.evaluate(() => codingJob.attempt);
  await page.locator('[data-a=edit]').first().click();
  await page.waitForFunction(() => !codingJob);
  assert.deepEqual(await page.evaluate(() => reviewMessages.slice(-2)), [['run',editing],['cancel',editing]]);
  assert.equal(await page.locator('#actions form [name=title]').count(),1);
  await page.locator('[data-a=close],[data-a=closeActions]').first().click();
  await page.evaluate(() => switchSection('Run'));
  await page.evaluate(()=>{
    window.webkit.messageHandlers.codingTask.postMessage=({attempt})=>{
      codingProgress('Running private-fixture.',attempt);
      return new Promise(()=>{});
    };
  });
  await button('Choose repository…');
  await page.waitForFunction(()=>codingJob?.status==='Running private-fixture.');
  assert.deepEqual(await page.evaluate(() => {
    const attempt = codingJob.attempt;
    const original = task().title;
    const checks = [canDispatchCoding(attempt), canDispatchCoding(crypto.randomUUID())];
    task().title = 'Changed while awaiting approval';
    checks.push(canDispatchCoding(attempt));
    task().title = original;
    taskSection = 'Plan';
    checks.push(canDispatchCoding(attempt));
    taskSection = 'Run';
    codingJob.cancelled = true;
    checks.push(canDispatchCoding(attempt));
    codingJob.cancelled = false;
    return checks;
  }), [true, false, false, false, false]);
  await page.reload();
  await page.waitForSelector('header');
  await synced(page);
  await page.evaluate(()=>{db.automation=true;openTask(db.tasks[0].id);switchSection('Run');});
  await page.locator('[data-coding-history] summary').click();
  const history=await page.locator('[data-coding-history]').innerText();
  assert.match(history,/Running agent.*before retrying/);
  assert.doesNotMatch(history,/private-fixture|Fix input validation/);
  assert.equal(await page.evaluate(()=>codingHistory(9999)), '');
  assert.deepEqual(await snapshot(), before);

  await page.evaluate(()=>{
    const first=task();
    db.tasks.push({...structuredClone(first),id:2,title:'Review account navigation'});
    commit();
    window.calls=[];
    window.webkit.messageHandlers.codingTask.postMessage=async payload=>{
      calls.push(payload);
      if(payload.action==='cancel'){
        if(window.disconnect) throw Error('Lost bridge');
        return true;
      }
      beginCodingReview(payload.attempt);
      if (!finishCodingReview(payload.attempt) || finishCodingReview(payload.attempt))
        throw Error('Expected exactly one approval');
      codingProgress('Running agent.',payload.attempt);
      return new Promise((resolve,reject)=>{window.finish=resolve;window.interrupt=reject;});
    };
  });
  await synced(page);
  const startRun=async()=>{
    await button('Choose repository…');
    await page.waitForFunction(()=>codingJob?.status==='Running agent.');
    return page.evaluate(()=>codingJob.attempt);
  };
  const running=await startRun();
  await page.evaluate(()=>{openTask(2);switchSection('Run')});
  assert.equal(await page.locator('[data-a=cancelCoding]').count(),0);
  await page.evaluate(()=>codingProgress('Checking changes',codingJob.attempt));
  assert.doesNotMatch(await page.innerText('#coding-progress'),/Checking changes/);
  await button('Go to VK-1');
  assert.equal(await page.evaluate(()=>task().id),1);
  await button('Cancel run');
  await page.waitForFunction(()=>window.calls.at(-1).action==='cancel');
  assert.equal(await page.evaluate(()=>window.calls.at(-1).attempt),running);
  const good={diff:'diff --git a/a b/a',command:'node --test',exit:0,revision:'a'.repeat(40),log:'OK'};
  await page.evaluate(result=>finish({...result,profile:codingJob.profile}),good);
  await page.waitForFunction(()=>!codingJob);
  assert.equal(await page.evaluate(()=>task().sources?.length||0),0);
  assert.match(await lastRun.textContent(), /Cancelled.*before retrying/);
  await startRun();
  await page.evaluate(()=>{window.disconnect=true});
  await button('Cancel run');
  await page.waitForFunction(()=>codingJob?.status.startsWith('Cancellation unconfirmed'));
  await page.evaluate(result=>finish({...result,profile:codingJob.profile}),good);
  await page.waitForFunction(()=>!codingJob);
  assert.equal(await page.evaluate(()=>task().sources?.length||0),0);
  await startRun();
  const original=await page.evaluate(()=>{
    const workspace=session.workspace;
    session.workspace='different-workspace';
    codingProgress('Checking wrong workspace',codingJob.attempt);
    return workspace;
  });
  assert.equal(await page.evaluate(()=>codingJob.status),'Running agent.');
  await page.evaluate(result=>finish({...result,profile:codingJob.profile}),good);
  await page.waitForFunction(()=>!codingJob);
  await page.evaluate(workspace=>{session.workspace=workspace;render()},original);
  assert.equal(await page.evaluate(()=>task().sources?.length||0),0);
  const timed=await startRun();
  assert.notEqual(timed,running);
  await page.evaluate(old=>codingProgress('Checking stale result',old),running);
  assert.equal(await page.evaluate(()=>codingJob.status),'Running agent.');
  await page.evaluate(()=>interrupt(Error('Timed out in /private/fixture')));
  await page.waitForFunction(()=>!codingJob);
  await startRun();
  await page.evaluate(result=>finish({...result,profile:codingJob.profile}),good);
  await page.waitForFunction(()=>!codingJob);
  await synced(page);
  await page.reload();await page.waitForSelector('header');await synced(page);
  await page.evaluate(()=>{db.automation=true;openTask(1);switchSection('Run')});
  const recent=await page.evaluate(()=>codingHistory(1));
  assert.match(recent,/Saved in Results.*Running agent · Timed out.*Running agent · Cancellation unconfirmed.*Checking changes · Cancelled/);
  assert.doesNotMatch(recent,/private|fixture|stale/);
  assert.equal(await page.evaluate(()=>task().sources.length),2);
  assert.equal(await page.evaluate(()=>codingHistory(2)),'');
});
