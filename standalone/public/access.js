import { eligible } from "./assignments.js";
import { proofIssue, approvalIssue } from "./gates.js";
import { stop } from "./workflow.js";

export function workspaceActionAllowed(role, action) {
  if (["invite", "revoke", "issueToken", "revokeToken"].includes(action))
    return role === "owner" || role === "admin";
  return role === "owner" && ["role", "remove", "resetMember"].includes(action);
}
export function assignedReviewer(t, slot, accounts) {
  const actor = accounts[slot];
  if (!eligible(actor, "reviewer")) return false;
  if (t.reviewer === slot) return true;
  // An individual board can still record a self-review without a team.
  return t.reviewer === -1 && actor.role === "owner" &&
    !accounts.some(a => a.role !== "removed" && a !== actor);
}
export function requiresDecision(t) {
  return t.s === 2 || t.reviewer >= 0 || !!t.gate?.approval;
}

export const actions = {
  complete: "Complete a task",
  approve: "Approve a review",
  invite: "Invite a member",
  role: "Change a member’s role",
  issueToken: "Issue an agent token",
  summary: "Read totals with an agent token",
};
export function policyFor(board, slot, action, t) {
  const actor = slot === "agent" ? { role: "agent" } : board.accounts[slot];
  const source =
    action === "summary" || actor?.role === "agent"
      ? "Agent token scope"
      : "Workspace roles";
  const result = (decision, reason, rule = source) => ({
    decision,
    reason,
    source: rule,
  });
  const allow = (reason, rule) => result("Allowed", reason, rule);
  const deny = (reason, rule) => result("Denied", reason, rule);
  if (!actor || actor.role === "removed")
    return deny("This account has no workspace access.");
  if (action === "summary")
    return actor.role === "agent"
      ? allow("A valid token can read aggregate board counts.")
      : deny("The totals endpoint requires an active agent token.");
  if (actor.role === "agent")
    return deny("Agents find, create and comment on tasks. Only people review, approve and complete work.");
  if (["invite", "role", "issueToken"].includes(action)) {
    const rule =
      action === "role"
        ? "Only the owner can change another member’s role."
        : "Owners and admins can perform this action.";
    return workspaceActionAllowed(actor.role, action)
      ? allow(rule)
      : deny(rule);
  }
  if (
    !["complete", "approve"].includes(action) ||
    !t ||
    t.bin ||
    board.archived?.includes(t.p)
  )
    return deny("Choose an active task.");
  if (t.s === 3) return deny("This task is already complete.", "Task status");
  const deciding = action === "approve";
  if (
    actor.role === "viewer" ||
    (actor.role === "reviewer" && (!deciding || slot !== t.reviewer))
  )
    return deny("This role cannot finish the task with this action.");
  if (deciding) {
    if (t.s !== 2)
      return deny("Send this task to review first.", "Task status");
    if (!assignedReviewer(t, slot, board.accounts))
      return deny(
        "Only the assigned reviewer can decide.",
        "Reviewer assignment",
      );
  }
  if (stop(t))
    return deny("Resume the workflow before completion.", "Workflow");
  if (
    t.block ||
    t.checks.some((c) => !c[1]) ||
    t.requirements?.some((r) => r.version === null)
  )
    return deny(
      "Resolve blockers, finish checks and deliver all expected work.",
      "Completion requirements",
    );
  const issue =
    proofIssue(board, t, board.accounts) || approvalIssue(t, board.accounts);
  if (issue) return deny(issue, "Task rules");
  if (!deciding && requiresDecision(t))
    return result(
      "Review required",
      t.s === 2
        ? "Record a decision on the current work."
        : "Send this task to review first.",
      t.gate?.approval ? "Independent approval" : "Reviewer assignment",
    );
  return allow(
    deciding
      ? "Approve the current revision of this work."
      : "No further approval is required.",
    deciding ? "Reviewer assignment" : "Completion requirements",
  );
}
export function reviewerLabel(board, t) {
  const a = board.accounts[t.reviewer];
  if (t.reviewer === -1 && !t.gate?.approval)
    return t.s !== 2 ? "None assigned" : assignedReviewer(t, 0, board.accounts)
      ? "Workspace owner" : "Assign an eligible reviewer";
  if (!eligible(a, "reviewer") || (t.gate?.approval && t.owner === t.reviewer))
    return "Assign an eligible reviewer";
  return a.name + " · @" + a.username;
}
