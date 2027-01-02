// Fixed, fictional exercises. Executed only in the dedicated rehearsal store.
const sleep = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const q = (s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length);
const need = (ok, msg) => {
  if (!ok) throw Error(msg);
};
const wait = async (f, msg) => {
  for (let i = 0; i < 60; i++) {
    if (f()) return;
    await sleep(50);
  }
  throw Error(msg);
};
const click = (s) => {
  let el = q(s);
  need(el && !el.disabled, s);
  el.click();
};
const act = (a) => click('[data-a="' + a + '"]');
const set = (s, v) => {
  const el = q(s);
  need(el, s);
  el.value = v;
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const settle = async () => {
  await sleep();
  await wait(() => !saving && !queued && !failed, 'save');
};
const submit = async () => {
  click('.screen .primary');
  await settle();
};
const title = 'Check pagination on the final page';
const target = () => db.tasks.find((t) => t.title === title);
const open = () => {
  go('project');
  openTask(target().id);
};
const create = async () => {
  act('new');
  set('.screen [name=title]', title);
  await submit();
  need(target(), 'task missing');
};
const backToBoard = async (bin) => {
  open();
  action(bin === 'archive' ? 'archive' : 'defer');
  await settle();
  need(target().bin === bin, bin);
  go('project', bin === 'archive' ? 3 : 2);
  openTask(target().id);
  act('restore');
  click('dialog[open] button.primary');
  await wait(() => !target().bin, 'return');
  await settle();
  go('project');
  need(db.tasks.filter((t) => t.title === title).length === 1, 'duplicate');
};
const template = 'Verify pagination';
// Reopen the saved checklist so each capture shows the persisted revision.
const inspectTemplate = (checks) => {
  const index = db.templates.length - 1;
  const [name, saved] = db.templates[index];
  need(name === template && saved === checks, 'saved template');
  act('template:' + index);
  const field = q('.screen [name=text]');
  need(q('.screen [name=title]')?.value === name && field?.value === checks, 'reopened template');
  field.scrollIntoView({ block: 'center' });
};
const steps = resume
  ? [
      [
        'relaunch',
        async () => {
          await wait(() => target(), 'lost task');
          need(target().priority === 3, 'lost priority');
          const file = await browserBoard.backup(session);
          const plan = await browserBoard.preview(new Blob([JSON.stringify(file)]), session);
          need(plan.changes > 0 && plan.tasks === db.tasks.length, 'history');
          open();
        },
      ],
    ]
  : [
      [
        'create-task',
        async () => {
          if (isDark(db) !== dark) action('theme');
          await settle();
          await create();
          go('project');
        },
      ],
      [
        'board',
        async () => {
          open();
          set('[data-change=s]', '1');
          await settle();
          go('project');
          open();
          need(task().s === 1, 'status');
          go('project');
        },
      ],
      [
        'left-rail',
        async () => {
          const before = document.querySelector('aside').offsetWidth;
          act('sidebar');
          await sleep(320);
          need(document.querySelector('aside').offsetWidth < before, 'collapse');
        },
      ],
      [
        'right-rail',
        async () => {
          act('sidebar');
          await sleep(320);
          act('pr:0');
          need(page === 'project', 'project');
          open();
          if (!q('[data-change=priority]')) act('props');
          set('[data-change=priority]', '3');
          await settle();
          open();
          need(task().priority === 3, 'priority');
        },
      ],
      [
        'task-drawer',
        async () => {
          act('back');
          need(page === 'project', 'return');
          act('open:' + target().id);
          need(task() === target() && !drawerExpanded, 'drawer');
          act('section:Results');
        },
      ],
      [
        'task-expanded',
        async () => {
          if (q('[data-a=expandTask]')) {
            act('expandTask');
            need(drawerExpanded, 'expand');
          } else need(!q('.task-context') && innerWidth === 1180, 'compact task');
          act('section:History');
          need(taskSection === 'History', 'sections');
        },
      ],
      [
        'route-activity',
        async () => {
          act('section:Plan');
          click('.activity-history');
          await wait(
            () => q('dialog[open]')?.innerText.toLowerCase().includes('priority'),
            'activity'
          );
        },
      ],
      [
        'route-backlog',
        async () => {
          q('dialog[open]').close();
          await backToBoard('backlog');
        },
      ],
      ['route-archive', async () => backToBoard('archive')],
      [
        'create-template',
        async () => {
          go('library');
          act('template');
          set('.screen [name=title]', template);
          set('.screen [name=text]', 'Open page two');
          await submit();
          inspectTemplate('Open page two');
        },
      ],
      [
        'edit-template',
        async () => {
          const revised = 'Open page two\nVerify the last row';
          set('.screen [name=text]', revised);
          await submit();
          inspectTemplate(revised);
        },
      ],
      [
        'route-templates',
        async () => {
          act('close');
          const source = JSON.stringify(db.templates);
          act('use:' + (db.templates.length - 1));
          await submit();
          need(task().checks.length === 2 && source === JSON.stringify(db.templates), 'copy');
        },
      ],
      [
        'route-workflows',
        async () => {
          go('library', 1);
          act('startSop:1');
          await submit();
          need(task().procedure && task().checks.length >= 2, 'SOP');
        },
      ],
      [
        'preview',
        async () => {
          go('library', 3);
          click('[aria-controls=skill-options]');
          act('editSkill:example');
          await submit();
          act('readSkill:' + db.resources[0].id);
          click('.skill-preview summary');
          need(q('.skill-preview pre')?.textContent === skillFile(db.resources[0]), 'preview');
        },
      ],
    ];
if (!resume)
  steps.push(
    [
      'search',
      async () => {
        act('close');
        await sleep();
        act('search');
        set('[name=query]', 'pagination on the final');
        await sleep();
        act('open:' + target().id);
        await wait(() => page === 'task' && task()?.id === target().id, 'search result');
      },
    ],
    [
      'command-palette',
      async () => {
        go('project');
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })
        );
        await sleep();
        set('[name=query]', 'Reports');
        await sleep();
        q('[name=query]').dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        );
        await wait(() => page === 'reports', 'reports');
      },
    ],
    [
      'settings-general',
      async () => {
        go('settings', 0);
        action('theme');
        await settle();
        need(isDark(db) !== dark, 'theme toggle');
        action('theme');
      },
    ],
    [
      'settings-tasks',
      async () => {
        go('settings', 1);
        for (const name of ['Validation', 'Regression']) {
          action(name === 'Validation' ? 'type' : 'type:' + (db.types.length - 1));
          set('#edit-type [name=title]', name);
          click('#edit-type .primary');
          await settle();
          need(db.types.at(-1) === name, 'type');
        }
      },
    ],
    [
      'route-operations',
      async () => {
        target().block = 'Waiting on a review';
        commit();
        await settle();
        go('reports');
        set('[data-change=reportProject]', '0');
        need(q('.totals div:nth-child(3) dd')?.innerText === '1', 'blocked total');
      },
    ],
    [
      'route-time',
      async () => {
        target().block = '';
        target().started = Date.now() - 60 * 60000;
        stopTimer(target());
        commit();
        await settle();
        go('reports', 2);
        need(q('.totals dd').innerText === '60', 'time');
      },
    ],
    [
      'route-evidence',
      async () => {
        open();
        action('output');
        set('.screen [name=text]', 'Page two ends at row 42. No rows repeated.');
        await submit();
        act('section:Results');
        need(document.body.innerText.includes('row 42'), 'results');
      },
    ],
    [
      'route-drift',
      async () => {
        go('reports', 3);
        await wait(() => q('vk-trends table'), 'trends');
        const [from, to] = document.querySelectorAll('vk-trends input[type=date]');
        from.value = to.value;
        from.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(
          () => document.querySelectorAll('vk-trends tbody tr').length === 1,
          'date range'
        );
      },
    ],
    [
      'route-decisions',
      async () => {
        const prior = db.tasks.find((t) => t.id !== target().id);
        log(prior, 'Changes requested · Missing row count', 'decision');
        log(prior, 'Approved · Row count verified', 'decision');
        prior.s = 3;
        commit();
        await settle();
        go('reports', 1);
        need(
          [...document.querySelectorAll('.totals dd')].map((e) => e.innerText).join() === '2,1,1',
          'decision totals'
        );
      },
    ],
    [
      'route-scoring',
      async () => {
        open();
        act('section:Results');
        need(
          task().output.includes('row 42') && document.body.innerText.includes('No rows repeated'),
          'review evidence'
        );
        need(!document.body.innerText.includes('Missing row count'), 'foreign evidence');
      },
    ],
    [
      'settings-notifications',
      async () => {
        db.alerts = [target().id];
        go('inbox');
        need(unread().length === 1, 'unread');
        act('read');
        await settle();
        need(!unread().length, 'read');
      },
    ],
    [
      'settings-scheduler',
      async () => {
        visitSettings('scheduler', '');
        click('.schedule-editor summary');
        set('.schedule-editor [name=title]', 'Daily release review');
        set(
          '.schedule-editor [name=first]',
          new Date(Date.now() + 86400000).toISOString().slice(0, 16)
        );
        q('[data-form=recurring]').requestSubmit();
        await wait(() => db.recurring?.some((r) => r.next > Date.now()), 'schedule');
      },
    ],
    [
      'task-chat',
      async () => {
        open();
        openChat(false);
        set('.chat-panel textarea', 'Unsent release note');
        closeChat();
        openTask(db.tasks.find((t) => t !== target()).id);
        openChat(false);
        need(q('.chat-panel textarea').value === '', 'private draft isolation');
        closeChat();
        open();
        openChat(false);
        need(q('.chat-panel textarea').value === 'Unsent release note', 'draft restored');
      },
    ],
    [
      'squad-chat',
      async () => {
        closeChat();
        go('project');
        openChat(false, true);
        await wait(() => q('vk-squad')?.rows, 'squad refresh');
        need(!q('vk-squad').innerText.includes('Unsent release note'), 'draft leak');
      },
    ],
    [
      'responsive-collapse',
      async () => {
        closeChat();
        go('project');
        const el = q('[data-a=sidebar]');
        el.focus();
        need(document.activeElement === el, 'focus');
        el.click();
        await sleep(340);
        need(q('header [data-a=new]'), 'new task');
      },
    ]
  );
if (server)
  steps.splice(
    0,
    steps.length,
    [
      'board-chat',
      async () => {
        need(!session.personal && db.projects[0] === 'Release rehearsal', 'fixture');
        if (isDark(db) !== dark) action('theme');
        await settle();
        go('project');
        openChat(true);
        await wait(() => q('[data-form=room] textarea'), 'room');
        set('[data-form=room] textarea', 'Check the last page');
        q('[data-form=room]').requestSubmit();
        await wait(() => q('.chat-log')?.innerText.includes('Check the last page'), 'delivery');
      },
    ],
    [
      'settings-maintenance',
      async () => {
        closeChat();
        visitSettings('maintenance', '');
        await wait(() => q('vk-backups')?.innerText.includes('Verified'), 'backup');
      },
    ],
    [
      'settings-security',
      async () => {
        go('settings', 7);
        click('vk-browsers summary');
        await wait(() => q('vk-browsers')?.innerText.includes('This browser'), 'session');
        need(document.body.innerText.includes('@samlee'), 'account');
      },
    ]
  );
if (server && db.accounts[me].role === 'viewer')
  steps.splice(0, steps.length, [
    'route-policies',
    async () => {
      need(!session.personal && db.projects[0] === 'Release rehearsal', 'viewer fixture');
      if (isDark(db) !== dark) action('theme');
      await settle();
      const room = await api('room', { action: 'list', project: 0, workspace: session.workspace });
      need(
        room.messages.some((m) => m.body === 'Check the last page'),
        'delivery to reader'
      );
      go('settings', 3);
      need(!q('vk-oversight'), 'owner controls');
      for (const action of ['read', 'pause']) {
        let denied = false;
        try {
          await api('agent/controls', { action });
        } catch (e) {
          denied = e.status === 403;
        }
        need(denied, 'viewer ' + action);
      }
    },
  ]);
if (!steps[step]) return { done: true };
function inspect() {
  const main = q('main'),
    header = q('main header'),
    heading = q('main header h1, main header .back'),
    overlay = q('dialog[open]');
  const rect = (e) => e.getBoundingClientRect();
  const outside = (e) =>
    rect(e).left < -1 ||
    rect(e).right > innerWidth + 1 ||
    rect(e).top < -1 ||
    rect(e).bottom > innerHeight + 1;
  if (overlay?.matches('body > .review-page')) {
    const box = rect(overlay);
    if (!overlay.innerText.trim() || !box.width || !box.height) return 'shell-blank';
    if (overlay.matches(':modal') || box.top >= innerHeight || box.bottom <= 0 ||
        box.left < -1 || box.right > innerWidth + 1 || overlay.scrollWidth > overlay.clientWidth + 1)
      return 'clipped-modal';
    if (getComputedStyle(overlay).paddingLeft !== getComputedStyle(overlay).paddingRight)
      return 'overlay-padding';
    return null;
  }
  if (
    !main ||
    !header ||
    rect(main).bottom < innerHeight - 1 ||
    rect(main).top > 1 ||
    document.documentElement.scrollWidth > innerWidth + 1
  )
    return 'shell-blank';
  if (overlay && outside(overlay)) return 'clipped-modal';
  if (
    !heading ||
    !heading.textContent.trim() ||
    Math.abs(
      rect(heading).top + rect(heading).height / 2 - rect(header).top - rect(header).height / 2
    ) > 5
  )
    return 'heading-offset';
  if (q('main header [data-a=more]') && q('main header [data-a=new]'))
    return 'context-invalid-header';
  if (overlay && getComputedStyle(overlay).paddingLeft !== getComputedStyle(overlay).paddingRight)
    return 'overlay-padding';
  for (const el of header.querySelectorAll('button')) {
    if (!el.getClientRects().length) continue;
    if (![el.textContent, el.title, el.getAttribute('aria-label')].some((v) => v?.trim()))
      return 'unnamed button';
    if (viewer() && el.dataset.a === 'new') {
      if (!el.disabled) return 'context-invalid-header';
      continue;
    }
    if (el.disabled || getComputedStyle(el).pointerEvents === 'none' || outside(el))
      return 'dead-header';
  }
  return null;
}
function seed() {
  const detected = [];
  const test = (id, el, style) => {
    const before = el.style.cssText;
    try {
      el.style.cssText += ';' + style + ' !important';
      need(inspect() === id, id);
      detected.push(id);
    } finally {
      el.style.cssText = before;
    }
  };
  const dialog = q('dialog[open]');
  // Inspect both the review page and the board it temporarily replaces.
  test('clipped-modal', dialog, 'transform:translateY(200vh)');
  test('overlay-padding', dialog, 'padding-left:89px');
  dialog.removeAttribute('open');
  try {
    test('shell-blank', q('main'), 'transform:translateY(50px)');
    test('heading-offset', q('main header h1, main header .back'), 'transform:translateY(50px)');
    const extra = q('main header').appendChild(document.createElement('button'));
    extra.dataset.a = q('main header [data-a=new]') ? 'more' : 'new';
    try {
      need(inspect() === 'context-invalid-header', 'context');
      detected.push('context-invalid-header');
    } finally {
      extra.remove();
    }
    test('dead-header', q('main header button'), 'pointer-events:none');
  } finally {
    dialog.setAttribute('open', '');
  }
  need(!inspect(), 'restore');
  return detected;
}
const [state, exercise] = steps[step];
try {
  const before = inspect();
  need(!before, before);
  await exercise();
  await settle();
  need(dark === isDark(db), 'appearance');
  const failure = inspect();
  need(!failure, failure);
  const seeds = state === 'route-activity' ? seed() : [];
  return {
    state,
    seeds,
    w: innerWidth,
    h: innerHeight,
    dark: isDark(db),
    heading: q('main h1')?.textContent || document.title,
    revision: session.revision,
  };
} catch (e) {
  return { error: state + ' ' + e.message + ' ' + document.body.innerText.slice(-380) };
}
