export const sourceRevision = "155e6b5c7bd7eca14e1c59e93236e5a63b5694b2";
export const checkedOn = "2026-12-20";
export const guidance = [
  {
    file: "SOP-agent-policy-engine.md",
    revision: "5a0acfb1756288bc1d9af41a0a9018435fd293e3",
    title: "Agent policy checks",
    owner: "Security lead",
    days: 30,
    topics: "security exceptions agent use",
    starter: "release",
  },
  {
    file: "SOP-agent-task-workflow.md",
    revision: "e6a2b265df1ffe6329ddec6f2f00c37276a69959",
    title: "Agent task workflow",
    owner: "Project manager",
    days: 90,
    topics: "implementation agent use",
    starter: "delivery",
  },
  {
    file: "SOP-behavioral-drift-detection.md",
    revision: "4b5f118088690c8a3626ec4d66540477029ca59b",
    title: "Changes in agent behavior",
    owner: "Operations lead",
    days: 30,
    topics: "incidents learning",
    starter: null,
  },
  {
    file: "SOP-broadcasts.md",
    revision: "3166f89e97c9067796c3f7c0787c927f6eb075fa",
    title: "Team announcements",
    owner: "Communications lead",
    days: 90,
    topics: "publishing",
    starter: null,
  },
  {
    file: "SOP-codex-integration.md",
    revision: "ceb4f23aca84b5358462d1a2e39319f6eb5e7095",
    title: "Codex integration",
    owner: "Engineering lead",
    days: 30,
    topics: "implementation agent use",
    starter: null,
  },
  {
    file: "SOP-decision-audit-trail.md",
    revision: "73cd9e5ccbb43ed2e2666ceaffc19b4dcbd04996",
    title: "Decision history",
    owner: "Project manager",
    days: 90,
    topics: "exceptions security",
    starter: "release",
  },
  {
    file: "SOP-delegation.md",
    revision: "e91abf1d31ec929fc50d6e4babf78ec21a3ab4b2",
    title: "Delegating work",
    owner: "Project manager",
    days: 90,
    topics: "intake agent use",
    starter: "delivery",
  },
  {
    file: "SOP-deliverables.md",
    revision: "39f2f5b18dd9420f78a4c49fc02e90507cb6af78",
    title: "Task deliverables",
    owner: "Project manager",
    days: 90,
    topics: "design implementation testing",
    starter: "delivery",
  },
  {
    file: "SOP-documentation-freshness.md",
    revision: "0ddc71aaddb938c6b99289fe8746fb45a7aafe3b",
    title: "Documentation updates",
    owner: "Documentation lead",
    days: 30,
    topics: "learning publishing",
    starter: "release",
  },
  {
    file: "SOP-lifecycle-hooks.md",
    revision: "75c48730d9bc58d6109db4f7f830f95e9ed37698",
    title: "Task lifecycle hooks",
    owner: "Engineering lead",
    days: 30,
    topics: "implementation incidents",
    starter: null,
  },
  {
    file: "SOP-multi-agent-orchestration.md",
    revision: "a5397f76df1949ba27aa69b4ab2a5fae704a6b3b",
    title: "Coordinating multiple agents",
    owner: "Project manager",
    days: 30,
    topics: "agent use implementation",
    starter: null,
  },
  {
    file: "SOP-orchestrator-pipelines.md",
    revision: "09f3691263668e483f865c540bc0ae851135d8d7",
    title: "Workflow pipelines",
    owner: "Engineering lead",
    days: 30,
    topics: "implementation testing",
    starter: null,
  },
  {
    file: "SOP-output-evaluation.md",
    revision: "64896bd05ac18c13b711bd6a44e2c25f0fc4ac60",
    title: "Evaluating agent output",
    owner: "Review lead",
    days: 30,
    topics: "testing learning",
    starter: "delivery",
  },
  {
    file: "SOP-prompt-registry.md",
    revision: "2315e88437af5b30f5c1bd5196a94ae44ce6c2ae",
    title: "Prompt templates",
    owner: "Agent lead",
    days: 90,
    topics: "agent use learning",
    starter: null,
  },
  {
    file: "SOP-shared-resources.md",
    revision: "3f8e0dbb84e078246d87fe1e8ecede84e3288358",
    title: "Shared resources",
    owner: "Workspace owner",
    days: 90,
    topics: "security design",
    starter: null,
  },
  {
    file: "SOP-sprint-planning.md",
    revision: "3e5263d28c739b6a53fdf72ce256703db7fff1e9",
    title: "Sprint planning",
    owner: "Project manager",
    days: 90,
    topics: "intake design",
    starter: "intake",
  },
  {
    file: "SOP-squad-chat.md",
    revision: "d02cef25632ca561de7c225a96aa76bb65098a31",
    title: "Squad Chat",
    owner: "Project manager",
    days: 90,
    topics: "agent use exceptions",
    starter: null,
  },
  {
    file: "SOP-system-health-monitoring.md",
    revision: "b2b8f648053b57f572f299e94e4a0bbb74c1280b",
    title: "System health checks",
    owner: "Operations lead",
    days: 30,
    topics: "incidents testing",
    starter: "release",
  },
  {
    file: "SOP-user-feedback.md",
    revision: "3b8fe92867ce47d22ca1b1a965ef54bc5b4f28b0",
    title: "User feedback",
    owner: "Product lead",
    days: 90,
    topics: "intake learning",
    starter: "intake",
  },
];

export const starters = [
  {
    id: "intake",
    version: 1,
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
    version: 1,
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
    version: 1,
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
    references: sources
      .map((r) => r.file + " @ " + r.revision.slice(0, 8))
      .join("\n"),
    change: "From " + starter.name + " v" + version,
    starterId: id,
    starterVersion: version,
  };
}
export function starterWarning(s, today = new Date()) {
  if (!s.starterId) return "";
  const current = starters.find((x) => x.id === s.starterId);
  if (!current || current.version !== s.starterVersion)
    return "Starter version changed. Compare with the catalog before reuse.";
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
