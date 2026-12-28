import {dependencyError} from "./links.js";
import { reviewEvidence } from "./review.js";
import {
  checkPermission,
  recheckReason,
  projectGoals,
  productVersion,
} from "./goals.js";
const manager = (role) => role === "owner" || role === "admin";
const active = (role) => manager(role) || role === "member";
export const proofStages = [
  "Advisory only",
  "Before starting",
  "Before review",
  "Before completion",
];
export function checkScope(t) {
  return JSON.stringify([
    reviewEvidence(t),
    t.gate?.proof,
    t.gate?.approval,
    t.executor || "",
    t.sources || [],
  ]);
}
export function permissionFor(t, g, c, accounts, now = Date.now()) {
  if (!t.gate?.proof || t.bin || c.method !== "Human review") return;
  const p = checkPermission(g, c, t.id);
  if (
    !p ||
    p.product !== productVersion(t) ||
    p.scope !== checkScope(t) ||
    accounts.find((a) => a.id === p.actor)?.role !== "owner"
  )
    return;
  if (
    p.grant &&
    (p.grant.expires <= now ||
      accounts.find((a) => a.id === p.grant.actor)?.role !== p.grant.role)
  )
    return;
  return p;
}
export function exceptionError(old, board, accounts, actor, now = Date.now()) {
  const event = board.goalEvents?.at(-1);
  if (
    !event ||
    board.goalEvents.length === (old?.goalEvents?.length ?? 0) ||
    !["allow", "waive", "revoke"].includes(event.kind)
  )
    return;
  const t = board.tasks.find((t) => t.id === event.task);
  const before = old?.tasks.find((x) => x.id === event.task);
  if (
    !manager(actor.role) ||
    event.actor !== actor.id ||
    (event.kind === "allow" && actor.role !== "owner")
  )
    return "Only the owner can mark a check waivable. Only owners and admins can grant or revoke exceptions.";
  if (
    !before ||
    !t ||
    t.bin ||
    !t.gate?.proof ||
    t.s === 3 ||
    before.s !== t.s ||
    checkScope(before) !== checkScope(t) ||
    !productVersion(t)
  )
    return "Save the task rules and work product separately first.";
  const g = projectGoals(old.goalEvents).get(event.goal),
    c = g?.checks.get(event.check);
  if (!c || c.method !== "Human review")
    return "Only human review checks can be excepted.";
  const permission = permissionFor(t, g, c, accounts, now);
  if (event.kind === "allow") {
    if (
      permission ||
      event.scope !== checkScope(t) ||
      event.product !== productVersion(t)
    )
      return "Review the current work product before allowing an exception.";
  } else if (
    event.kind === "waive" &&
    (!permission ||
      event.permission !== permission.id ||
      event.role !== actor.role ||
      event.expires <= now ||
      event.expires > now + 86400000 ||
      Math.abs(now - event.at) > 300000)
  )
    return "A current permission and an expiry within 24 hours are required.";
}
export function evidenceState(t, g, c, accounts) {
  if (permissionFor(t, g, c, accounts)?.grant) return "Excepted";
  const r = c.results.findLast((result) => result.task === t.id);
  if (!r) return "Open";
  const author = accounts.find((a) => a.id === r.actor);
  if (recheckReason(t, g, c, r, author)) return "Needs recheck";
  return r.outcome;
}
// Keep the build and observations in the reviewed, versioned work product.
export function softwareEvidence(t) {
  if (t.procedure?.starterId !== "pilot-software") return;
  const output = t.output || "";
  const match = /^Build ID · ([^\n]*)\nActual assertions · ([^\n]*)\n?/.exec(output);
  return match
    ? { build: match[1].trim(), assertions: match[2].trim(), notes: output.slice(match[0].length) }
    : { build: "", assertions: "", notes: output };
}

function softwareIssue(t) {
  const evidence = softwareEvidence(t);
  if (!evidence) return;
  if (!evidence.build) return "Add the build ID to the work product.";
  if (!evidence.assertions) return "Add the actual assertions to the work product.";
}

export function proofIssue(board, t, accounts) {
  const issue = softwareIssue(t);
  if (issue) return issue;
  if (!t.gate?.proof) return;
  const goals = [...projectGoals(board.goalEvents).values()].filter((g) =>
    g.tasks.has(t.id),
  );
  if (!goals.length || goals.some((g) => !g.checks.size))
    return "An editor must add a goal with checks under More → Goals.";
  if (!productVersion(t)) return "An editor must add a work product on Plan.";
  for (const g of goals)
    for (const c of g.checks.values()) {
      if (!["Passed", "Excepted"].includes(evidenceState(t, g, c, accounts)))
        return (
          "An active editor must record passing evidence for “" +
          c.title +
          "” on this work product."
        );
    }
}
export function approvalIssue(t, accounts) {
  if (!t.gate?.approval) return;
  const role = accounts[t.reviewer]?.role;
  if (!(active(role) || role === "reviewer") || t.owner === t.reviewer)
    return "An editor must assign an active reviewer other than the owner.";
}
export function stageIssue(board, t, destination, accounts) {
  if (destination <= t.s) return;
  if (destination >= 2) {
    const issue = softwareIssue(t);
    if (issue) return issue;
  }
  if (!t.gate) return;
  if (t.gate.proof && destination >= t.gate.proof) {
    const issue = proofIssue(board, t, accounts);
    if (issue) return issue;
  }
  if (t.gate.approval && destination >= 2) {
    const issue = approvalIssue(t, accounts);
    if (issue) return issue;
    if (destination === 3 && t.s !== 2)
      return "Send to review for an explicit decision first.";
  }
}

// Apply the same rules to every editor, including writes without a UI.
// Ordinary tasks retain the existing workflow and decision checks.
export function gateError(old, board, accounts, actor) {
  const dependencies=dependencyError(old,board); if(dependencies) return dependencies;
  const invalid = exceptionError(old, board, accounts, actor);
  if (invalid) return invalid;
  const previous = new Map(old?.tasks.map((t) => [t.id, t]));
  const event =
    board.goalEvents?.length > (old?.goalEvents?.length ?? 0)
      ? board.goalEvents.at(-1)
      : null;
  for (const t of board.tasks) {
    const before = previous.get(t.id);
    if (t.s >= 2 && (!before || before.s < t.s || before.output !== t.output)) {
      const issue = softwareIssue(t);
      if (issue) return issue;
    }
    if (!before?.gate && !t.gate) continue;
    const gate = t.gate;
    if (
      !gate ||
      !Number.isInteger(gate.proof) ||
      gate.proof < 0 ||
      gate.proof > 3 ||
      typeof gate.approval !== "boolean"
    )
      return "Keep the task rules or explicitly change them.";
    if (
      !before?.gate ||
      gate.approval !== before.gate.approval ||
      gate.proof !== before.gate.proof
    ) {
      if (!manager(actor.role))
        return "Only an owner or admin can change task rules.";
      if (!before || before.s !== t.s || t.s === 3)
        return "Change rules separately on an open task.";
    }
    if (
      gate.proof &&
      event?.kind === "detach" &&
      event.task === t.id &&
      !manager(actor.role)
    )
      return "Only an owner or admin can unlink a required goal.";
    if (
      before &&
      gate.proof &&
      before.output &&
      before.output !== t.output &&
      t.versions?.[before.versions?.length ?? 0] !== before.output
    )
      return "Keep the earlier work product.";
    if (!before || before.s >= t.s) continue;
    if (!gate.proof && !gate.approval) continue;
    if (
      event ||
      before.output !== t.output ||
      before.reviewer !== t.reviewer ||
      before.owner !== t.owner
    )
      return "Save work and assignments before advancing the task.";
    const issue = stageIssue(board, { ...t, s: before.s }, t.s, accounts);
    if (issue) return issue;
    if (gate.approval && t.s === 3) {
      const decision = t.events
        .slice(before.events.length)
        .find((e) => e[3] === "decision");
      if (
        actor.id !== accounts[t.reviewer]?.id ||
        !decision ||
        decision[0] !== t.reviewer ||
        t.decision !== "Approved"
      )
        return "The assigned reviewer must explicitly approve this work.";
    }
  }
}
