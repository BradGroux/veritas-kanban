// Fixed cases for the isolated personal board. No user input or network access.
const checks = [];
const el = (s) => document.querySelector(s);
const need = (ok, why) => {
  if (!ok) throw Error(why);
};
const same = (actual, expected) =>
  need(JSON.stringify(actual) === JSON.stringify(expected), JSON.stringify(actual));
const until = async (fn, why) => {
  for (let i = 0; i < 120; i++) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw Error(why);
};
const settle = () => until(() => !saving && !queued && !failed, 'board save');
const check = async (id, exercise) => {
  try {
    await settle();
    need(document.body.classList.contains('dark') === dark, 'appearance');
    await exercise();
    checks.push({ id, passed: true });
  } catch (error) {
    checks.push({ id, passed: false, reason: String(error).slice(0, 180) });
  }
};
need(session.personal, 'personal workspace required');
if (isDark(db) !== dark) action('theme');
await settle();
await check(1, async () => {
  const { openRecordingStore: open } = await vkModules['./recording-store.js']();
  const result = await (async () => {
    const failure = async (p) =>
      p.then(
        () => 'unexpected success',
        (e) => e.message
      );
    let active = true;
    const store = await open('draft', () => active);
    const clip = new Blob(['sample'], { type: 'video/mp4' });
    const invalid = await failure(open('', () => true));
    const empty = await failure(store.save(2, new Blob()));
    const unknown = await failure(store.access({}));
    const original = navigator.storage.estimate;
    navigator.storage.estimate = async () => ({});
    const estimate = await failure(store.save(2, clip));
    navigator.storage.estimate = original;
    const ref = await store.save(2, clip);
    const backup = await store.backup([2]);
    await store.access(ref, 'unlink');
    const race = async (op, change) => {
      const previous = IDBObjectStore.prototype.getKey;
      IDBObjectStore.prototype.getKey = function (...args) {
        const request = previous.apply(this, args);
        queueMicrotask(change);
        return request;
      };
      try {
        return await failure(op());
      } finally {
        active = true;
        IDBObjectStore.prototype.getKey = previous;
      }
    };
    const cancelled = [];
    for (const op of [(s) => store.save(2, clip, s), (s) => store.restore(backup, s)]) {
      const controller = new AbortController();
      cancelled.push(
        await race(
          () => op(controller.signal),
          () => controller.abort()
        )
      );
    }
    const restore = await race(
      () => store.restore(backup),
      () => (active = false)
    );
    const save = await race(
      () => store.save(2, clip),
      () => (active = false)
    );
    const after = (await store.list(2)).length;
    await store.restore(backup);
    const unlink = await race(
      () => store.access(ref, 'unlink'),
      () => (active = false)
    );
    const retained = (await store.list(2)).length;
    store.close();
    return {
      invalid,
      empty,
      unknown,
      estimate,
      cancelled,
      restore,
      save,
      after,
      unlink,
      retained,
    };
  })();
  const stopped = 'Recording change canceled.';
  same(
    [result.cancelled, result.save, result.restore, result.unlink, result.after, result.retained],
    [[stopped, stopped], stopped, stopped, stopped, 0, 1]
  );
});
await check(2, async () => {
  const activity = document.createElement('vk-activity');
  const panel = document.createElement('div');
  panel.innerHTML = checklistTools();
  document.body.append(activity, panel);
  try {
    panel.querySelector('details').open = true;
    const buttons = [
      ...activity.querySelectorAll('[data-retry],[data-newer],[data-older]'),
      panel.querySelector('[data-share]'),
    ];
    same(buttons.length, 4);
    for (const button of buttons) {
      need(button.hidden && getComputedStyle(button).display === 'none', 'visible hidden action');
      button.hidden = false;
      need(button.getClientRects().length, 'unavailable after reveal');
    }
  } finally {
    activity.remove();
    panel.remove();
  }
});
await check(3, () => {
  same(
    conflictValue(
      'links',
      ['dependsOn', 'verifies', 'related'].map((kind, i) => ({ kind, target: i + 5 })),
      db
    ),
    'Depends on VK-5\nVerifies VK-6\nRelated to VK-7'
  );
  same(conflictValue('versions', ['v1'], db), '1 earlier version');
  same(
    ['archive', 'backlog'].map((v) => conflictValue('bin', v, db)),
    ['Archive', 'Backlog']
  );
});
await check(5, async () => {
  go('settings', 1);
  const before = typeOrder().slice();
  for (const finish of ['pointercancel', 'lostpointercapture', 'pointerup']) {
    const grips = document.querySelectorAll('#type-list .grip');
    const grip = grips[0];
    // Synthetic events have no OS pointer. Exercise the actual handlers for each ending.
    grip.setPointerCapture = () => {};
    const fire = (type, index) =>
      grip.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 7,
          isPrimary: true,
          bubbles: true,
          clientY: grips[index].getBoundingClientRect().top + 5,
        })
      );
    fire('pointerdown', 0);
    fire('pointermove', 2);
    need(el('#type-list .moving'), 'drag did not start');
    fire(finish, 2);
    grip.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await settle();
    const expected = before.slice();
    if (finish === 'pointerup') expected.splice(2, 0, expected.shift());
    same(typeOrder(), expected);
    need(!el('#edit-type,.moving,.before,.after'), 'drag cleanup');
  }
});
const { openImport } = await vkModules['./import-dialog.js']();
const { tables, digest } = await vkModules['./migration-receipts.js']();
await check(7, async () => {
  const task = {
    id: 'task_1',
    title: 'Verify pricing',
    project: 'Shop',
    priority: 'high',
    type: 'bug',
    status: 'todo',
  };
  const raw = JSON.stringify([
    {
      ...task,
      workspace_id: 'local',
      storage_state: 'active',
      deleted_at: null,
      task_json: JSON.stringify({ ...task, description: 'Check title' }),
    },
  ]);
  const inventory = {};
  for (const name of tables)
    inventory[name] = {
      rows: name === 'tasks' ? 1 : 0,
      sha256: await digest(name === 'tasks' ? raw : '[]'),
    };
  openImport(0, true);
  const file = (name, text) => {
    const input = el('.issue-import [name=' + name + ']');
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], name + '.json', { type: 'application/json' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const warning = () => el('.issue-import [role=alert]').textContent;
  file('file', raw);
  await until(() => el('.issue-import textarea').value, 'file');
  file('inventory', JSON.stringify({ workspace: 'local', inventory }));
  el('#preview-import').click();
  await until(() => !el('#apply-import').hidden || warning(), 'preview');
  need(!warning(), warning());
  el('#backup-ready').click();
  const revision = session.revision,
    count = db.tasks.length,
    put = IDBObjectStore.prototype.put;
  try {
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'operations') session.revision++;
      return put.apply(this, args);
    };
    el('#apply-import').click();
    await until(warning, 'missing pre-dispatch warning');
    same(warning(), 'Check the migration receipt before continuing.');
    need(el('#apply-import').hidden && db.tasks.length === count, 'unexpected import');
  } finally {
    IDBObjectStore.prototype.put = put;
    session.revision = revision;
    el('#cancel-import').click();
  }
});
await check(4, async () => {
  openImport(0, true);
  const receipt = () => el('#past button');
  const stop = () => el('[data-end-retry]');
  const original = browserBoard.api;
  try {
    await until(receipt, 'no receipt');
    el('#past details').open = true;
    for (let i = 0; i < 2; i++) {
      receipt().click();
      need(!stop(), 'stale stop');
      await until(stop, 'no retry');
      same(document.querySelectorAll('[data-end-retry]').length, 1);
    }
    browserBoard.api = async function (path, ...args) {
      if (path === 'migration-receipt') throw Error('offline');
      return original.call(this, path, ...args);
    };
    stop().click();
    await until(() => !stop() && !receipt().disabled, 'stop cleanup');
    need(document.activeElement === receipt(), 'receipt focus');
    receipt().click();
    await until(
      () => el('#past').textContent.includes('Receipt unavailable.'),
      'recheck unavailable'
    );
    need(!stop(), 'stale retry after recheck');
  } finally {
    browserBoard.api = original;
    el('#cancel-import').click();
  }
});
await check(9, () => {
  const messages = (() => {
    const form = document.createElement('form');
    document.body.append(form);
    const key = crypto.randomUUID();
    const status = document.querySelector('#save-status');
    const old = Storage.prototype.removeItem;
    try {
      Storage.prototype.removeItem = () => {
        throw Error('busy');
      };
      draftShelf.attach(form, key);
      draftShelf.discard(form);
      const cancelled = status.textContent;
      draftShelf.attach(form, key);
      form.addEventListener('submit', (event) => {
        event.stopImmediatePropagation();
        event.preventDefault();
      });
      form.requestSubmit();
      const done = draftShelf.onSave();
      form.remove();
      done();
      return [cancelled, status.textContent];
    } finally {
      Storage.prototype.removeItem = old;
    }
  })();
  same(messages, ['Could not remove this draft', 'Saved · Could not remove this draft']);
});
await check(6, async () => {
  loadDemo(1);
  await settle();
  const status = (() => {
    const key = crypto.randomUUID(),
      prefix = homeKey('draft.'),
      task = db.tasks[0].id;
    localStorage.setItem(prefix + 'broken', '{');
    const name = 'comment/' + task;
    localStorage.setItem(
      prefix + key,
      JSON.stringify({
        task,
        key,
        name,
        page: 'task',
        text: 'Keep me',
        role: db.accounts[me].role,
        time: Date.now(),
        label: 'Comment',
      })
    );
    draftShelf.conversations.set(name, key);
    commentDrafts.set(task, 'Keep me');
    go('mine', 4);
    const old = Storage.prototype.removeItem;
    try {
      Storage.prototype.removeItem = () => {
        throw Error('busy');
      };
      draftShelf.discardLocal(key);
      return [
        draftShelf.records().length,
        commentDrafts.get(task),
        draftShelf.conversations.has(name),
        document.querySelector('#save-status').innerText,
        !!document.querySelector('.undo-notice'),
      ];
    } finally {
      Storage.prototype.removeItem = old;
    }
  })();
  same(status, [1, 'Keep me', true, 'Could not remove this draft', false]);
  el('.draft-row [data-a^=resumeLocal]').click();
  same(el('[data-form=comment] input').value, 'Keep me');
  go('mine', 4);
  el('.draft-row [data-a^=discardLocal]').click();
  need(!el('.draft-row'), 'draft retained after retry');
});
await check(8, async () => {
  go('library', 4);
  action('editReference');
  const write = Storage.prototype.setItem;
  try {
    Storage.prototype.setItem = function (k, v) {
      if (k.includes('draft.')) throw Error('offline');
      return write.call(this, k, v);
    };
    await until(
      () => document.activeElement === el('.screen [name=title]'),
      'reference editor focus'
    );
    const title = el('.screen [name=title]');
    title.value = 'Notes';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    const field = el('.screen [name=body]');
    field.focus();
    field.value = 'Pending text';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.addEventListener(
      'blur',
      () => field.dispatchEvent(new Event('change', { bubbles: true })),
      { once: true }
    );
    const escape = () =>
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
    escape();
    need(
      document.activeElement.textContent === 'Keep editing',
      'focus ' +
        document.activeElement.tagName +
        ' ' +
        el('#save-status').textContent +
        ' ' +
        !!el('.draft-failure')
    );
    document.activeElement.click();
    need(document.activeElement === field && field.value === 'Pending text', 'lost draft');
    escape();
    el('.draft-failure .danger').click();
    need(!field.isConnected, 'discard');
  } finally {
    Storage.prototype.setItem = write;
  }
});
return checks.sort((a, b) => a.id - b.id);
