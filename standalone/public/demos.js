const demos = [
  [
    "Sign-up bug",
    "Engineering",
    "Email addresses with a trailing space fail.",
    [
      [
        "Reproduce the sign-up error",
        "An address with a trailing space is rejected. Record the steps in a comment.",
        "Try an address with a space",
        "Record the expected result",
      ],
      [
        "Fix input validation",
        "Move this task to In progress. Describe a fix in the work product.",
        "Trim surrounding whitespace",
        "Preserve invalid address checks",
      ],
      [
        "Review the regression test",
        "Check the proposed test and record a decision.",
        "Verify both inputs",
        "Record the outcome",
      ],
    ],
  ],
  [
    "CSV export",
    "Engineering",
    "Finance needs a copy without private notes.",
    [
      [
        "Define the CSV columns",
        "Write the required fields and one exclusion.",
        "Include title and stage",
        "Exclude private notes",
      ],
      [
        "Build the export",
        "Resolve the blocker after agreeing on the fields.",
        "Handle quoted titles",
        "Test an empty board",
        "Waiting for column choices",
      ],
      [
        "Write the release notes",
        "Describe the change for users and ask for review.",
        "Explain the export",
        "Include rollback steps",
      ],
    ],
  ],
  [
    "Launch pricing",
    "Content",
    "Publish the new Pro plan before launch.",
    [
      [
        "Confirm the launch price",
        "Finance approved $24 a month or $240 a year. Attach the signed rate card.",
        "Verify the monthly rate",
        "Verify annual billing",
      ],
      [
        "Update the pricing page",
        "Update the Pro plan and annual savings on the staging site.",
        "Check the monthly price",
        "Show annual savings",
      ],
      [
        "Check the final draft",
        "Request a correction, revise the text and review it again. Nothing is sent.",
        "Check both prices",
        "Confirm the final copy",
      ],
    ],
  ],
  [
    "Friday potluck",
    "Planning",
    "Who’s on setup and cleanup?",
    [
      [
        "Book the hall",
        "The hall is available on Friday. Clear the blocker after recording the booking.",
        "Check capacity",
        "Record the booking",
        "Waiting for the hall manager",
      ],
      [
        "Assign volunteer shifts",
        "Change the owner and leave a handoff comment.",
        "Cover setup",
        "Cover cleanup",
      ],
      [
        "Share the day plan",
        "Draft the schedule and ask a teammate to review it.",
        "Add arrival times",
        "Include the rain plan",
      ],
    ],
  ],
  [
    "Internet for the shop",
    "Research",
    "Which plans include weekend support?",
    [
      [
        "List what the shop needs",
        "The team needs weekend support and a monthly cost below $100. Record the criteria.",
        "Define the cost limit",
        "Specify support needs",
      ],
      [
        "Compare the three internet plans",
        "Alder costs $80 with weekdays only. Grove costs $95 with weekends. Pine costs $110 with weekends. Summarize these fictional quotes.",
        "Compare cost",
        "Check weekend coverage",
      ],
      [
        "Pick a provider",
        "Write a recommendation and explain why the other two fall short. Request review.",
        "Cite the winning quote",
        "Note a trade-off",
      ],
    ],
  ],
  [
    "Workshop sign-ups",
    "Marketing",
    "We need 30 local business owners to sign up.",
    [
      [
        "Decide who to invite",
        "The goal is 30 registrations for a workshop for local business owners. Add a short brief.",
        "Describe the audience",
        "Set the target",
      ],
      [
        "Review the invitation",
        "Draft the invitation and request feedback. Nothing is published.",
        "State the benefit",
        "Include a registration link",
      ],
      [
        "Count registrations",
        "Use the simulated results of 240 visits and 36 registrations. Compare with the goal.",
        "Calculate the sign-up rate",
        "Recommend a follow-up",
      ],
    ],
  ],
];
function demoPicker() {
  show("Explore demo projects", demoOptions());
}
function demoOptions() {
  if (cannotEditBoard()) {
    const links = demos.flatMap(([name, , lesson], i) => {
      const project = db.demoIds?.indexOf(i) ?? -1;
      return project >= 0 && activeProject(project)
        ? [btn("pr:" + project, `<b>${esc(name)}</b><small>${esc(lesson)}</small>`, "", "lesson")]
        : [];
    });
    return links.join("") || '<p class="muted">No demo projects are open. Ask a teammate who can edit projects to add one.</p>';
  }
  return demos
    .map(([name, kind, lesson], i) =>
      btn(
        "demo:" + i,
        `<b>${db.demoIds?.includes(i) ? (activeProject(db.demoIds.indexOf(i)) ? "Open · " : "Restore · ") : ""}${name}</b><small>${lesson}</small>`,
        "",
        "lesson",
      ),
    )
    .join("");
}
function loadDemo(i) {
  const [title, kind, , steps] = demos[i];
  const ids = (db.demoIds ??= db.projects.map(() => null));
  const existing = ids.indexOf(i);
  if (existing >= 0)
    return activeProject(existing)
      ? switchProject(existing)
      : restoreProject(existing);
  {
    p = db.projects.length;
    ids[p] = i;
    db.projects.push(title + " · Demo");
    let type = db.types.indexOf(kind);
    if (type < 0) {
      type = db.types.push(kind) - 1;
      db.order?.push(type);
    }
    let next = Math.max(0, ...db.tasks.map((x) => x.id));
    steps.forEach(([title, desc, first, second, block], j) =>
      db.tasks.push({
        id: ++next,
        p,
        title,
        desc,
        type,
        owner: me,
        reviewer: -1,
        s: j === 0 ? 1 : 0,
        block,
        events: [],
        date: "",
        bin: "",
        output: "",
        minutes: 0,
        checks: [
          [first, false],
          [second, false],
        ],
      }),
    );
    save();
  }
  go("project");
}
function removeDemo() {
  if (db.demoIds?.[p] != null) archiveProject();
}
