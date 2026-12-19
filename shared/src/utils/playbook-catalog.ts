import type { PlaybookDraft } from '../types/workflow.js';

export const starterPlaybooks = {
  request: {
    name: 'Turn feedback into a fix',
    owner: 'Task owner',
    applicability: 'A customer reports that the save button is hard to find on a phone.',
    startConditions: 'Someone can describe the problem and the result they need.',
    steps: [
      {
        name: 'Describe the problem',
        responsibility: 'Task owner',
        proof: 'A short example and a clear success check, with personal details removed.',
      },
      {
        name: 'Review the proposed design',
        responsibility: 'Reviewer',
        proof: 'A sketch shows where Save will appear on a small screen.',
      },
      {
        name: 'Make the smallest useful change',
        responsibility: 'Person doing the work',
        proof: 'A preview or change link and a note about what changed.',
      },
      {
        name: 'Try the original example again',
        responsibility: 'Reviewer',
        proof: 'A phone user saved the change and saw confirmation.',
      },
    ],
    review: 'Ask the person who reported the problem whether the change helps.',
    escalation: 'Ask the task owner about conflicting requirements.',
  },
  release: {
    name: 'Review a release',
    owner: 'Publisher',
    applicability: 'Prepare an updated guide or a software release for publication.',
    steps: [
      {
        name: 'Check the exact version',
        responsibility: 'Author',
        proof: 'A link to the candidate and a list of changes.',
      },
      {
        name: 'Test the main path and check privacy',
        responsibility: 'Reviewer',
        proof: 'Record what passed and confirm the sample contains no private information.',
      },
      {
        name: 'Decide whether to publish',
        responsibility: 'Publisher',
        proof: 'A recorded decision for this version and a way to restore the previous one.',
      },
      {
        name: 'Confirm delivery',
        responsibility: 'Publisher',
        proof: 'After separate publication, open the public link and record the result.',
      },
    ],
    exceptions:
      'Stop at a failed required check. Record who must review the issue before trying again.',
    review: 'Approval applies only to the reviewed version.',
  },
  incident: {
    name: 'Learn from a service interruption',
    owner: 'Responder',
    applicability: 'A teammate cannot open the board after a change.',
    steps: [
      {
        name: 'Record the impact',
        responsibility: 'Responder',
        proof: 'Start time, affected work and a safe example.',
      },
      {
        name: 'Confirm recovery',
        responsibility: 'Reviewer',
        proof: 'The affected teammate can open the board and see their work again.',
      },
      {
        name: 'Choose one prevention step',
        responsibility: 'Task owner',
        proof: 'One follow-up task with a person responsible and a check for success.',
      },
    ],
    escalation: 'Contact the person responsible for the service if work is still blocked.',
  },
} satisfies Record<string, PlaybookDraft>;

type Starter = keyof typeof starterPlaybooks;
type Guide = { slug: string; title: string; owner: string; cadence: string; starter?: Starter };
const guides: [string, string, string, string, Starter?][] = [
  ['agent-task-workflow', 'Task intake and implementation', 'Task owner', 'Monthly', 'request'],
  ['sprint-planning', 'Planning and estimates', 'Planner', 'Each planning cycle'],
  ['user-feedback', 'Feedback and design review', 'Task owner', 'Monthly', 'request'],
  ['output-evaluation', 'Testing and reviewing AI results', 'Reviewer', 'Monthly', 'request'],
  [
    'agent-policy-engine',
    'Security and agent rules',
    'Workspace owner',
    'Each policy change',
    'release',
  ],
  ['decision-audit-trail', 'Decisions and exceptions', 'Reviewer', 'Monthly', 'release'],
  ['deliverables', 'Deliverables and publishing', 'Publisher', 'Each release', 'release'],
  ['documentation-freshness', 'Documentation review', 'Editor', 'Monthly', 'release'],
  ['system-health-monitoring', 'Service health and incidents', 'Responder', 'Monthly', 'incident'],
  [
    'behavioral-drift-detection',
    'Unexpected behavior and learning',
    'Reviewer',
    'Monthly',
    'incident',
  ],
  ['broadcasts', 'Team announcements', 'Team lead', 'Monthly'],
  ['codex-integration', 'Working with Codex', 'Developer', 'Each integration change'],
  ['delegation', 'Delegating work', 'Task owner', 'Monthly'],
  ['lifecycle-hooks', 'Task events and webhooks', 'Developer', 'Each integration change'],
  ['multi-agent-orchestration', 'Coordinating AI helpers', 'Task owner', 'Monthly'],
  ['orchestrator-pipelines', 'Multi-step automation', 'Developer', 'Each release'],
  ['prompt-registry', 'Reusable prompts', 'Editor', 'Monthly'],
  ['shared-resources', 'Sharing resources', 'Workspace owner', 'Monthly'],
  ['squad-chat', 'Squad Chat and agent messages', 'Team lead', 'Monthly'],
];

export const procedureGuides: Guide[] = guides.map(([slug, title, owner, cadence, starter]) => ({
  slug,
  title,
  owner,
  cadence,
  starter,
}));

export function findProcedures(search: string) {
  const words = search.trim().toLowerCase().split(/\s+/);
  return procedureGuides.filter((guide) => {
    const terms = [
      guide.title,
      guide.slug,
      guide.owner,
      guide.cadence,
      guide.starter ? starterPlaybooks[guide.starter].name : 'reference only',
    ]
      .join(' ')
      .toLowerCase();
    return words.every((word) => terms.includes(word));
  });
}
