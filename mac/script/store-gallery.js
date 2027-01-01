// Only used in the ephemeral loopback session created by capture-gallery.mjs.
try {
  if (!server || session.personal || db.projects[0] !== 'Atlas Pro launch')
    throw Error('Expected the launch fixture');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const pages = [
    ['board', () => go('project')],
    ['engineering', () => openTask(4)],
    ['review', () => openTask(7)],
    ['skills', async () => {
      go('library', 3);
      action('editSkill:example');
      const fields = {
        title: 'triage-beta-feedback',
        summary: 'Group beta feedback by issue and flag anything that could delay the launch.',
        body: '1. Read the latest beta reports. Keep the original ticket numbers.\n2. Group reports that describe the same problem.\n3. List the steps to reproduce each issue and the devices affected.\n4. Send billing issues to the launch owner for review.',
        examples: 'Two reports mention a blank receipt on mobile. Keep both ticket numbers in one issue.',
        tests: 'Keep a missing receipt separate from a duplicate payment. Flag the payment for review.'
      };
      for (const [name, value] of Object.entries(fields)) {
        const field = document.querySelector('.screen [name=' + name + ']');
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('.screen .primary').click();
      for (let i = 0; i < 80; i++) {
        const skill = db.resources.find(item => item.name === fields.title);
        if (skill) {
          action('readSkill:' + skill.id);
          document.querySelector('.skill-preview summary').click();
          return;
        }
        await pause(100);
      }
      throw Error('Missing skill');
    }],
    ['dashboard', () => go('project', 4)],
    ['calendar', () => {
      // Show the busier month when launch week crosses a month boundary.
      const dates = db.tasks.filter(t => t.p === 0).map(t => t.date).sort();
      const [year, month] = dates[Math.floor(dates.length / 2)].split('-').map(Number);
      const now = new Date();
      calendarOffset = (year - now.getFullYear()) * 12 + month - 1 - now.getMonth();
      go('project', 6);
    }],
    ['library', () => go('library')],
    ['list', () => go('project', 1)],
    ['progress', () => go('reports', 0)],
    ['time', () => {
      go('reports', 2);
      const project = document.querySelector('[data-change="reportProject"]');
      project.value = '0';
      project.dispatchEvent(new Event('change', { bubbles: true }));
    }]
  ];
  // Recheck after the native capture delay. A task switch during that
  // interval must invalidate the gallery, even if the initial render passed.
  if (step === 3 && (page !== 'task' || id !== 7 ||
      document.querySelector('.edit h1')?.innerText !== 'Triage beta feedback' ||
      !document.body.innerText.includes('Five customers reported a blank receipt') ||
      !document.body.innerText.includes('Request changes')))
    throw Error('The captured review must show VK-7, its work and reviewer actions');
  if (step >= pages.length) return {done: true};
  if (step === 4) action('close');
  if (isDark(db) !== (step >= 6)) action('theme');
  p = 0;
  const [state, display] = pages[step];
  await display();
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  if (state === 'time') {
    const rows = [...document.querySelectorAll('.time-row')];
    if (reportProject !== 0 || rows.length !== 9 ||
        rows.some(row => row.getBoundingClientRect().bottom > innerHeight))
      throw Error('Expected all nine timed launch tasks to fit');
  }
  const title = document.querySelector('.edit h1')?.innerText;
  if ((state === 'engineering' && title !== 'Fix duplicate charges') ||
      (state === 'review' && title !== 'Triage beta feedback'))
    throw Error('Wrong task for ' + state);
  const expected = [
    ['project', 0], ['task'], ['task'], ['library'], ['project', 4], ['project', 6],
    ['library', 0], ['project', 1], ['reports', 0], ['reports', 2]
  ][step];
  if (page !== expected[0] || (expected.length > 1 && view !== expected[1]) ||
      (state !== 'skills' && document.querySelector('.skill-preview')))
    throw Error('Unexpected screen for ' + state + ' (' + page + ', ' + view + ')');
  const dark = document.body.classList.contains('dark');
  if (dark !== (step >= 6)) throw Error('Wrong board appearance for ' + state);
  return {state, dark};
} catch (error) {
  return {error: String(error)};
}
