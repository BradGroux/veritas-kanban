export async function seedLaunch(db, credentials) {
  const owner = await db.auth('setup', credentials),
    user = () => db.session(owner.key);
  for (const [username, name] of [
    ['eli', 'Eli Park'],
    ['maya', 'Maya Chen'],
    ['alex', 'Alex Rivera'],
  ]) {
    const { code } = db.admin(user(), 'invite', { label: name });
    await db.auth('join', { ...credentials, username, name, code });
  }
  // Keep the launch in the same local calendar as the Mac, even across a year boundary.
  const today = new Date();
  const date = offset => {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
    return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
      .map(n => String(n).padStart(2, '0')).join('-');
  };
  const rows = [
    ['Publish the pricing page', 1, 0, 5, 'Confirm annual rates', 'Schedule the update'],
    ['Enable the Pro upgrade', 0, 0, 6, 'Review rollout criteria', 'Enable for 10% of users'],
    ['Monitor payment failures', 2, 0, 7, 'Set the alert threshold', 'Confirm on-call coverage'],
    ['Fix duplicate charges', 0, 1, 2, 'Reproduce a double click', 'Test a timed-out payment'],
    ['Record the product tour', 1, 1, 3, 'Write the voiceover', 'Capture the upgrade flow'],
    ['Rehearse rollback', 2, 1, 4, 'Restore the prior build', 'Check existing subscriptions'],
    ['Triage beta feedback', 3, 2, 0, 'Group duplicate reports', 'Escalate billing issues'],
    ['Review the support FAQ', 4, 2, 1, 'Check refund terms', 'Verify the cancellation steps'],
    ['Check mobile checkout', 0, 2, -1, 'Test a monthly plan', 'Confirm the receipt'],
    ['Set Pro pricing', 4, 3, -15, 'Model costs', 'Approve the annual rate'],
    ['Ship the billing API', 0, 3, -11, 'Validate webhooks', 'Deploy to staging'],
    ['Recruit beta customers', 1, 3, -8, 'Invite pilot teams', 'Confirm access'],
  ];
  const tasks = rows.map(([title, type, s, day, a, b], i) => ({
    id: i + 1,
    p: 0,
    title,
    type,
    s,
    owner: [2, 1, 3, 1, 2, 3, 2, 3, 1, 0, 1, 2][i],
    reviewer: s === 2 ? 0 : -1,
    date: date(day),
    bin: '',
    desc: '',
    output:
      s === 2
        ? [
            'Five customers reported a blank receipt on mobile. Two others may have paid twice. See VK-4.',
            'Refund and cancellation steps verified against the Pro plan.',
            'Both monthly and annual purchases produced a single receipt.',
          ][i - 6]
        : '',
    events: [],
    minutes: [0, 0, 0, 95, 125, 45, 55, 40, 30, 75, 90, 45][i],
    checks: [
      [a, s > 0],
      [b, s > 1],
    ],
  }));
  Object.assign(tasks[3], {
    desc: 'A slow response can make a customer click Upgrade twice. Reuse the original payment request when the browser retries so a customer only pays once.',
    checks: [
      ['Reproduce two clicks on a slow connection', true],
      ['Reuse the payment request ID on retry', true],
      ['Test a timed-out payment', false],
      ['Verify one charge and one receipt', false],
    ],
    output:
      'Fixed the double click. We still need to test what happens when the bank takes too long to respond.',
    reviewer: 0,
  });
  tasks[6].desc =
    'Group beta tickets by issue and send Sam any billing problems before the rollout.';
  const extras = [
    [
      'Measure signup completion',
      'Test upgrade prompts',
      'Review conversion rates',
      'Fix coupon validation',
    ],
    ['Run customer interviews', 'Summarize onboarding gaps', 'Prioritize beta feedback'],
    ['Draft the setup guide', 'Review screenshots', 'Add a billing example'],
    ['Tune latency alerts', 'Audit backup retention', 'Test failover', 'Measure recovery time'],
    ['Review search terms', 'Set the campaign budget', 'Test the landing page'],
  ];
  let n = 12;
  extras.forEach((titles, j) =>
    titles.forEach((title, k) =>
      tasks.push({
        id: ++n,
        title,
        p: j + 1,
        s: (j + k) % 4,
        type: (j + k) % 5,
        owner: (j + k) % 4,
        reviewer: -1,
        date: date((j + k) % 4 === 3 ? -k - 1 : j + k + 1),
        bin: '',
        minutes: [75, 110, 90, 130, 60][j] + 10 * k,
        events: [],
        checks: [],
        desc: '',
        output: '',
      })
    )
  );
  const state = db.read(user());
  db.write(user(), {
    ...state,
    name: credentials.name,
    data: {
      ...state.prefs,
      projectInfo: [
        {
          manager: 0,
          icon: 'Flag',
          color: 'Blue',
          goal: 'Launch paid upgrades without duplicate charges or lost subscriptions.',
          start: date(-17),
          end: date(7),
          landing: 0,
        },
        { manager: -1, landing: 0, icon: 'ChartColumn', color: 'Purple' },
        { manager: -1, landing: 0, icon: 'MessageSquare', color: 'Green' },
        { manager: -1, landing: 0, icon: 'BookOpen', color: 'Amber' },
        { manager: -1, landing: 0, icon: 'Activity', color: 'Rose' },
        { manager: -1, landing: 0, icon: 'ChartNoAxesCombined', color: 'Cyan' },
      ],
      projects: [
        'Atlas Pro launch',
        'Checkout funnel',
        'Beta feedback',
        'Help center',
        'Site reliability',
        'Paid acquisition',
      ],
      types: ['Engineering', 'Marketing', 'Operations', 'AI review', 'Product'],
      tasks,
      messages: [],
      templates: [
        ['Ship a hotfix', 'Reproduce the bug\nTest the patch\nVerify in production'],
        ['Launch a campaign', 'Check the audience\nTest tracking links\nSet a budget'],
        [
          'Rehearse rollback',
          'Restore the prior build\nCheck active sessions\nRecord recovery time',
        ],
        [
          'Verify product claims',
          'Read the launch brief\nMatch claims to tasks\nFlag gaps for review',
        ],
        ['Triage feedback', 'Reproduce the issue\nAssign an owner\nFollow up'],
        ['Run a launch review', 'Check open risks\nConfirm owners\nRecord the decision'],
      ],
    },
  });
  return owner.key;
}
