import {pilots} from './pilot-procedures.js';
export const sourceRevision = "7156a370e1e7188de521456ee841580fe8d72dd4";
export const checkedOn = "2026-12-29";
export const guidance = [
  {
    file: "SOP-agent-policy-engine.md",
    revision: "a9519387e7b0607a851e18db60523f246f27160f",
    title: "Agent policy checks",
    owner: "Security lead",
    days: 30,
    topics: "security exceptions agent use",
    starter: "release",
  },
  {
    file: "SOP-agent-task-workflow.md",
    revision: "780268b96a8152b9f21b68e0772e78f6f953648d",
    title: "Agent task workflow",
    owner: "Project manager",
    days: 90,
    topics: "implementation agent use",
    starter: "delivery",
  },
  {
    file: "SOP-behavioral-drift-detection.md",
    revision: "71c6f1676f31550fe72145b622a52f319d478c68",
    title: "Review changes in agent behavior",
    owner: "Operations lead",
    days: 30,
    topics: "incidents learning",
    starter: null,
  },
  {
    file: "SOP-broadcasts.md",
    revision: "a001a71d90966ff55fdb129fd1110bfe4d587670",
    title: "Team announcements",
    owner: "Communications lead",
    days: 90,
    topics: "publishing",
    starter: null,
  },
  {
    file: "SOP-codex-integration.md",
    revision: "f85516da782426d3795409840d4af5599ff334a5",
    title: "Use Codex with a task",
    owner: "Engineering lead",
    days: 30,
    topics: "implementation agent use",
    starter: null,
  },
  {
    file: "SOP-decision-audit-trail.md",
    revision: "ecf36e2176326d43db9822c3f8863168d5b3d70c",
    title: "Trace a decision",
    owner: "Project manager",
    days: 90,
    topics: "exceptions security",
    starter: "release",
  },
  {
    file: "SOP-delegation.md",
    revision: "2a25fff90e73a8bcec6127dc1f87e14d33bc78d3",
    title: "Delegate work",
    owner: "Project manager",
    days: 90,
    topics: "intake agent use",
    starter: "delivery",
  },
  {
    file: "SOP-deliverables.md",
    revision: "39f7ad5a4e61307cc825c06d04e5d8606f9784b8",
    title: "Prepare a task deliverable",
    owner: "Project manager",
    days: 90,
    topics: "design implementation testing",
    starter: "delivery",
  },
  {
    file: "SOP-documentation-freshness.md",
    revision: "8477ea97beb627782c3b1dc45aebc47be704d737",
    title: "Keep procedures current",
    owner: "Documentation lead",
    days: 30,
    topics: "learning publishing",
    starter: "release",
  },
  {
    file: "SOP-lifecycle-hooks.md",
    revision: "12c0cc657ff642d0b95582866fd4fadf0cb154e1",
    title: "Review task transitions",
    owner: "Engineering lead",
    days: 30,
    topics: "implementation incidents",
    starter: null,
  },
  {
    file: "SOP-multi-agent-orchestration.md",
    revision: "5449e5ea99b8e3af2453e08ba59686a4fd377122",
    title: "Coordinate agent handoffs",
    owner: "Project manager",
    days: 30,
    topics: "agent use implementation",
    starter: null,
  },
  {
    file: "SOP-orchestrator-pipelines.md",
    revision: "2491f6122a5461d79c96bbe99e7f40656a297057",
    title: "Rebuild a staged workflow",
    owner: "Engineering lead",
    days: 30,
    topics: "implementation testing",
    starter: null,
  },
  {
    file: "SOP-output-evaluation.md",
    revision: "cab797e49d834910eebf1457b2b71faf0388b1ca",
    title: "Evaluate agent output",
    owner: "Review lead",
    days: 30,
    topics: "testing learning",
    starter: "delivery",
  },
  {
    file: "SOP-prompt-registry.md",
    revision: "281266e4e678ec18f5e41b1d411516b8bbb108fd",
    title: "Move prompt templates into skills",
    owner: "Agent lead",
    days: 90,
    topics: "agent use learning",
    starter: null,
  },
  {
    file: "SOP-shared-resources.md",
    revision: "e0a00e97358b5dccb4eb5adfb40cd80dbcb63269",
    title: "Share reference material",
    owner: "Workspace owner",
    days: 90,
    topics: "security design",
    starter: null,
  },
  {
    file: "SOP-sprint-planning.md",
    revision: "2f3a5416f473635f90c5e700af885c6ccaaf6330",
    title: "Plan a backlog review",
    owner: "Project manager",
    days: 90,
    topics: "intake design",
    starter: "intake",
  },
  {
    file: "SOP-squad-chat.md",
    revision: "e36b1e008f59b1145f7e31bbe353468c0e276f80",
    title: "Review agent conversations",
    owner: "Project manager",
    days: 90,
    topics: "agent use exceptions",
    starter: null,
  },
  {
    file: "SOP-system-health-monitoring.md",
    revision: "06956ca93d1bbbbf47cbb24c77cfd7432154b64d",
    title: "Check workspace health",
    owner: "Operations lead",
    days: 30,
    topics: "incidents testing",
    starter: "release",
  },
  {
    file: "SOP-user-feedback.md",
    revision: "aa5361557fd28f2c3044dc6a19d08001802a293f",
    title: "Turn feedback into a task",
    owner: "Product lead",
    days: 90,
    topics: "intake learning",
    starter: "intake",
  },
];

export const starters = [
  {
    id: "intake",
    version: 2,
    name: "Turn feedback into a task",
    type: "Planning",
    purpose: "Give one person a clear problem to investigate.",
    example:
      "A workshop organizer sees a blank page after submitting the sign-up form.",
    trigger: "A team member reports a problem.",
    scope: "One report. Leave out contact details and secrets.",
    steps: [
      "Coordinator — describe what happened and the expected result.",
      "Project manager — check for an existing task and name an owner.",
      "Owner — agree on a way to verify the fix with the reporter.",
    ],
    proof: "A reproducible example and an agreed check.",
    approver: "Project manager",
    success:
      "The owner can repeat the problem and explain what would count as fixed.",
    escalation: "Ask the project manager to resolve unclear ownership.",
    exceptions: "Route urgent incidents to the on-call lead.",
  },
  {
    id: "delivery",
    version: 2,
    name: "Review a change",
    type: "Design",
    purpose: "Check the result against the request before accepting it.",
    example:
      "A keyboard user can reach the Save button, submit once and return to the board.",
    trigger: "A change is ready to test.",
    scope: "One design or implementation change and its acceptance checks.",
    steps: [
      "Designer — describe the intended behavior and an edge case.",
      "Implementer — attach the change and instructions to reproduce it.",
      "Tester — run the checks and record the actual result.",
      "Reviewer — compare the evidence with the request and record a decision.",
    ],
    proof: "A link to the change and a result for each check.",
    approver: "Independent reviewer",
    success:
      "A reviewer can reproduce the result and accept it or request a specific correction.",
    escalation: "Ask the project manager for an independent reviewer.",
    exceptions:
      "Return incomplete work to the owner. Review any agent output manually.",
  },
  {
    id: "release",
    version: 2,
    name: "Prepare a release decision",
    type: "Engineering",
    purpose:
      "Collect the evidence needed to publish safely or hold the release.",
    example:
      "The staging smoke test passes, but rollback has no owner. Hold the release.",
    trigger: "A tested version is proposed for publication.",
    scope: "Readiness review only. Publishing requires separate authorization.",
    steps: [
      "Release lead — identify the proposed version and rollback owner.",
      "Security lead — check access changes and record unresolved risks privately.",
      "Operator — verify the health checks and rollback procedure.",
      "Approver — record whether to proceed or hold, with reasons.",
    ],
    proof: "Version, test results, rollback owner and decision record.",
    approver: "Release approver",
    success:
      "The team can trace the decision and knows who responds to an incident.",
    escalation: "Escalate a failed health check to the on-call lead.",
    exceptions: "Hold the release if approval or rollback evidence is missing.",
  },
];

// Keep saved starter indices stable. Pilot drafts have no published source URL.
export const choices = [...starters, ...pilots];
export function referenceStatus(
  source,
  today = new Date(),
  revision = source.revision,
) {
  if (!revision) return "Missing reference";
  if (revision !== source.revision) return "Reference changed";
  const until = new Date(checkedOn + "T00:00:00Z");
  until.setUTCDate(until.getUTCDate() + source.days);
  return today >= until ? "Review due" : "";
}
export function starterDraft(starter, types) {
  const { id, version, type, example, ...fields } = starter;
  const sources = guidance.filter((r) => r.starter === id);
  return {
    ...fields,
    steps: [...fields.steps],
    owner: -1,
    kind: Math.max(0, types.indexOf(type)),
    tools: [],
    roles: fields.steps.map((s) => s.split(" — ")[0]).join(", "),
    inputs: "Example · " + example,
    references: starter.references || sources
      .map((r) => r.file + " @ " + r.revision.slice(0, 8))
      .join("\n"),
    change: "From " + starter.name + " v" + version,
    starterId: id,
    starterVersion: version,
  };
}
export function starterWarning(s, today = new Date()) {
  if (!s.starterId) return "";
  const current = choices.find((x) => x.id === s.starterId);
  if (!current || current.version !== s.starterVersion)
    return "Starter version changed. Compare with the catalog before reuse.";
  if (current.references && !current.references.split("\n").every(line=>s.references?.split("\n").includes(line))) return "Review the skill references before reuse.";
  if (
    guidance.some(
      (r) =>
        r.starter === s.starterId &&
        (!s.references?.includes(r.file + " @ " + r.revision.slice(0, 8)) ||
          referenceStatus(r, today)),
    )
  )
    return "Review the source references before reuse.";
  return "";
}
