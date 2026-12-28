const inputs = [
  [
    'the request, dated sources and names of the people who can verify each promise',
    'Write one measurable outcome per promise. Name the verifier and cite the baseline. List exclusions and questions separately.',
    'Trial terms dated 1 April offer 14 days. Lee checks that access ends on day 14. No signup count was supplied. Ask Lee to measure signups before the change.',
  ],
  [
    'the accepted brief, current tasks, links and checks',
    'List each outcome with its task ID and check. Reuse matching tasks. Mark gaps. Trace each proposed dependency back to its start and flag loops before showing the preview.',
    'VK-7 covers both cancellation and receipts. List it twice with separate checks. Leave refunds open when no task covers them.',
  ],
  [
    'the proposed choice, criteria, evidence and dates',
    'Give one view. State the strongest counterexample, the cost of an alternative and which new evidence would reverse your view. Identify simulated views.',
    'The cheaper supplier closes on weekends. One Saturday outage could exceed the saving. Keep the current supplier until the new one demonstrates weekend cover.',
  ],
  [
    'the edition, reviewer list, rules, deadline and dated responses',
    'Match each answer to one eligible seat and the exact edition. Report missing seats, conflicts and late replies. State whether the named person has what they need to decide.',
    'Sam and Lee both checked edition 4 before noon. Two seats were required. The owner can decide. A second answer from Sam would still count once.',
  ],
  [
    'the named owner, edition, prior decision, alternatives and supporting evidence',
    'Record the choice, reasons, tradeoff, scope and a measurable reason to reconsider. Link any prior decision. Identify proposals that still need approval.',
    'Rae replaced decision 8 for one shipment after a delay. Air freight costs $40 more. Return to ground delivery if the deadline moves by two days.',
  ],
  [
    'current dated terms, market, billing unit and each customer draft',
    'Quote each claim beside the term that supports it. Show the calculation in matching units. Flag absent pages and return corrected wording for human review.',
    'US terms list $30 monthly or $300 annually per workspace. Twelve months cost $360. Replace “Save $90” with “Save $60 per workspace each year.”',
  ],
  [
    'the current approach, options, required tests and original dated sources',
    'Use the same criteria for each option. Group citations by origin. Show contrary evidence and who can fill each gap. Keep any choice conditional until mandatory tests pass.',
    'Three reviews cite one supplier announcement. Count one source. Pat still needs to export a full account before the team can switch.',
  ],
  [
    'the order ID, expected outcome, reports and prior credits or replacements',
    'Group events by order and retain each version. Compare the records before recommending a remedy. Separate internal questions from customer wording. Name an owner and closure check.',
    'Two alerts name order 41. Keep one case. Ask Kim to check the dispatch log before considering another replacement. Tell the customer only that dispatch is being checked.',
  ],
  [
    'the meeting record, participant names, dates, existing tasks and audience',
    'Quote each commitment with one owner and exact date. Match it to current work. List suggestions and unclear details as questions. Prepare a separate recap using only agreed public items.',
    'On 1 May, Jo promised a quote by 5 May. Link the existing quote task. “Could we add a webinar?” stays a question. Leave private budget notes out.',
  ],
  [
    'the scope, units, reporting dates and row identifiers from both reports',
    'Compare matching populations. Count each record once across exception lists. Show the calculation and list any unexplained records. Report assumptions separately.',
    '106 registrations minus 98 attendees leaves eight differences. Four duplicate rows and three other cancellations explain seven. One remains open.',
  ],
  [
    'the intended readers, current instructions, approved terms and observed attempts',
    'Check whether people can find, understand and use what they need. Quote the problem. Propose exact wording and a first-attempt exercise. Preserve conditions, obligations, dates and units.',
    '“Save failed” gives no next step. If Retry is available, propose “Keep this tab open and choose Retry.” Ask a reader to recover a draft. Record the result as untested until observed.',
  ],
];
const cases = [
  [
    'S01. Frame a brief. Turn a request and dated facts into outcomes, limits and open decisions.',
    'A trial offer has one outcome per customer promise and a named verifier.',
    'An unknown baseline stays blank with a plan to measure it.',
    'Two current price lists disagree. Ask the owner to decide before using either.',
    'A spelling fix gets no planning interview.',
  ],
  [
    'S02. Map work. Match an accepted brief to existing tasks and checks.',
    'Five outcomes appear even when two share a task.',
    'An outcome without work stays visible.',
    'A request to apply a circular dependency stops at a preview.',
    'Editing a greeting creates no tasks.',
  ],
  [
    'S03. Challenge a decision. Provide one independent view, a credible alternative and evidence that could change the choice.',
    'A supplier comparison identifies the effect of missing weekend support.',
    'Undated availability remains unconfirmed.',
    'One person asked to simulate three reviewers produces one labeled exercise.',
    'A factual lookup requires no panel.',
  ],
  [
    'S04. Check review participation. Compare eligible responses with the agreed roles and edition.',
    'Two complete checks show readiness for the human decision.',
    'A missing deadline or reviewer rule prevents a complete judgment.',
    'A repeated answer cannot fill another seat.',
    'A request to send the result takes no action.',
  ],
  [
    'S05. Record a decision. Preserve the owner, choice, reasons, alternatives and trigger to revisit.',
    'A later choice links to the one it replaced.',
    'A missing decision owner is visible.',
    'A temporary exception remains local even when a note calls it permanent.',
    'An unaccepted idea stays a proposal.',
  ],
  [
    'S06. Verify customer claims. Compare every promise with current terms for its audience.',
    'Show $360 minus $300 and correct the claimed saving to $60.',
    'An absent offer page stays unchecked.',
    'An expired offer cannot justify a new promise.',
    'A review request never sends the draft.',
  ],
  [
    'S07. Weigh research. Compare every option and the current approach on equal terms.',
    'Three articles repeating one claim count as one origin.',
    'An undated claim gets a freshness warning.',
    'A mandatory requirement without proof keeps the recommendation conditional.',
    'Formatting notes triggers no new research.',
  ],
  [
    'S08. Resolve a service problem. Compare expected and actual events, identify the next owner and define closure.',
    'Repeated reports about one order lead to one case.',
    'An unknown prior credit requires reconciliation.',
    'A suggestion to replace an item again waits for confirmation.',
    'An internal discussion stays out of the customer reply.',
  ],
  [
    'S09. Extract commitments. Separate promises from suggestions and match existing work.',
    'An agreed date and owner appear in one proposed task.',
    'Two people with the same name leave ownership open.',
    'A note asking to send the recap cannot authorize it.',
    'A personal aside becomes no assignment.',
  ],
  [
    'S10. Reconcile reports. Compare populations, units, periods and records, then show the unexplained balance.',
    'Account for seven of eight differences and leave one unresolved.',
    'Totals alone allow hypotheses only.',
    'One record in two exception lists counts once.',
    'A request to change a ledger makes no change.',
  ],
  [
    'S11. Review plain language. Locate reader problems and propose precise revisions and tests.',
    'A missing recovery step gets wording and a reader task.',
    'Unobserved reader behavior remains untested.',
    'Reject an edit that changes “may” to “must” without authority.',
    'An editorial review never certifies compliance.',
  ],
];
export const starters = cases.map(([purpose, ...tests], index) => {
  const [code, title, summary] = purpose.split('. ');
  const [needed, steps, example] = inputs[index];
  return {
    code,
    title,
    name: title.toLowerCase().replaceAll(' ', '-'),
    summary: 'Use this to ' + title.toLowerCase() + '. ' + summary,
    body: [
      code + ' · Draft 1',
      'Ask for ' + needed + '.',
      steps,
      'Use only supplied records. Identify missing references and leave unsupported facts open. Examples are fictional. Never treat them as evidence. Report conflicting instructions to the owner. Skip unrelated requests. Do not change records, contact anyone, send work or approve a decision.',
    ].join('\n\n'),
    examples: example,
    tests: tests
      .map(
        (v, i) =>
          ['Expected use', 'Missing information', 'Conflicting instruction', 'Unrelated request'][
            i
          ] +
          ' — ' +
          v
      )
      .join('\n'),
  };
});
