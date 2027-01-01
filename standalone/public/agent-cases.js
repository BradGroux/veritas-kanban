// Same file format and exact checks for the offline browser and vk.
const requireValue = (ok) => {
  if (!ok) throw Error('Check the comparison file against the version 1 example.');
};
function shape(row, keys) {
  requireValue(
    row &&
      typeof row === 'object' &&
      Object.keys(row).length === keys.length &&
      keys.every((k) => Object.hasOwn(row, k))
  );
}
function label(value) {
  requireValue(typeof value === 'string' && value.trim() && value.trim().length <= 160);
  return value.trim();
}
const keys = ['provider', 'version', 'model', 'identity', 'path', 'settings'];
function profile(row) {
  shape(row, keys);
  return Object.fromEntries(keys.map((k) => [k, label(row[k])]));
}
const same = (a, b) => keys.every((k) => a[k] === b[k]);
function parse(run) {
  shape(run, ['kind', 'edition', 'profile', 'results']);
  requireValue(
    ['fixture', 'observed'].includes(run.kind) &&
      run.edition === 1 &&
      Array.isArray(run.results) &&
      run.results.length === cases.length
  );
  return {
    ...run,
    profile: profile(run.profile),
    results: run.results.map((row) => {
      shape(row, [
        'profile',
        'attempt',
        'input',
        'output',
        'timeMs',
        'actualCents',
        'estimateCents',
        'interventions',
        'uncertainty',
      ]);
      requireValue(
        typeof row.attempt === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            row.attempt
          )
      );
      requireValue(typeof row.output === 'string' && row.output.length <= 4096);
      for (const n of [
        row.timeMs,
        row.interventions,
        ...[row.actualCents, row.estimateCents].filter((v) => v !== null),
      ])
        requireValue(Number.isSafeInteger(n) && n >= 0);
      return {
        ...row,
        profile: profile(row.profile),
        attempt: row.attempt.toLowerCase(),
        input: row.input,
        uncertainty: label(row.uncertainty),
      };
    }),
  };
}
const cases = [
  ['business', 'Budget 80 USD. Spent 23 USD. Return only the remaining amount in USD.', '57 USD'],
  [
    'writing',
    'Rewrite "Approval was granted by Jo." in active voice. Keep the verb and noun.',
    'Jo granted approval.',
  ],
  [
    'coding',
    'Return only the JavaScript expression for the product of price and count in that order.',
    'price * count',
  ],
];
export function compareAgents(input) {
  requireValue(Array.isArray(input) && input.length >= 2 && input.length <= 12);
  const runs = input.map(parse);
  const seen = new Set();
  return runs.map(({ profile, kind, edition, results }, index) => {
    if (kind !== runs[0].kind || runs.slice(0, index).some((r) => same(r.profile, profile)))
      throw Error('Compare distinct configurations with the same type of evidence.');
    const checks = cases.map(([area, prompt, expected], i) => {
      const { profile: source, input, attempt, output, ...metrics } = results[i];
      if (!same(profile, source) || input !== prompt || seen.has(attempt))
        throw Error('Check the input, configuration and attempt for ' + area + '.');
      seen.add(attempt);
      const normalized = (s) => (area === 'coding' ? s.replace(/\s*\*\s*/g, '*').trim() : s.trim());
      return {
        area,
        input,
        expected,
        output,
        passed: normalized(output) === normalized(expected),
        attempt,
        ...metrics,
      };
    });
    return {
      profile,
      kind,
      edition,
      checks,
      complete: checks.every((c) => c.passed && c.actualCents !== null),
    };
  });
}
export function renderComparison(root, input) {
  const reports = compareAgents(input);
  const add = (parent, tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  };
  root.replaceChildren();
  add(
    root,
    'p',
    reports[0].kind === 'fixture'
      ? 'Fictional examples. No agent ran.'
      : 'Imported observations. VERITAS has not verified the source or current access.'
  );
  add(
    root,
    'small',
    'Each check expects a specific answer. Other wording can fail. Choose the agent separately.'
  );
  const money = (cents) => (cents === null ? 'unknown' : (cents / 100).toFixed(2) + ' USD');
  for (const { profile, checks, edition } of reports) {
    const { provider, version, model, identity, path, settings } = profile;
    const section = add(root, 'section', '');
    section.className = 'stack section';
    add(section, 'h3', provider + ' · Version ' + version);
    add(section, 'small', ['Case set ' + edition, model, identity, path, settings].join(' · '));
    const failed = checks.filter((c) => !c.passed).length;
    add(
      section,
      'p',
      (failed ? failed + ' failed' : 'All three checks passed') +
        (checks.some((c) => c.actualCents === null) ? ' · Missing cost' : '')
    );
    for (const c of checks) {
      const item = add(section, 'details', '');
      item.className = 'project-guide';
      add(
        item,
        'summary',
        c.area[0].toUpperCase() + c.area.slice(1) + ' · ' + (c.passed ? 'Passed' : 'Failed')
      );
      const body = add(item, 'div', '');
      body.className = 'stack';
      add(body, 'p', c.input);
      add(body, 'p', 'Expected · ' + c.expected);
      add(body, 'p', 'Returned · ' + (c.output || 'No answer')).style.whiteSpace = 'pre-wrap';
      add(
        body,
        'p',
        'Cost · ' + money(c.actualCents) + ' · Estimate · ' + money(c.estimateCents)
      );
      add(body, 'p', c.timeMs + ' ms · Interventions · ' + c.interventions);
      add(body, 'small', c.uncertainty);
      add(body, 'small', 'Attempt · ' + c.attempt);
    }
  }
}
