import { eligible } from "./public/assignments.js";
import { visibleTask, prunePins, waitingOn } from "./public/links.js";
import { z } from "zod";

const index = z.int().nonnegative();
export const noticePrefs = {
  notices: z
    .array(
      z.object({
        task: index,
        project: index,
        reason: z.enum([
          "unblocked",
          "mention",
          "review",
          "assignment",
          "handoff",
          "comment",
          "chat",
          "update",
        ]),
        actor: z.uuid(),
      }),
    )
    .optional(),
  mutedTasks: z.array(index).optional(),
  quiet: z.array(z.enum(["mentions", "assignments", "updates"])).optional(),
};

// Derive recipients from the authenticated mutation. An inbox never stores message bodies.
function mentions(text, accounts) {
  const users = new Set();
  for (const match of text.matchAll(
    /(?:^|[^\p{L}\p{N}_@.+-])@([a-z0-9][a-z0-9._-]{1,47})(?![\p{L}\p{N}_.-])/giu,
  )) {
    const token = match[1].toLowerCase();
    users.add(accounts.has(token) ? token : token.replace(/\.+$/, ""));
  }
  return users;
}
function reasonFor(member, change) {
  const { task: t, previous, chat, comments, handles } = change;
  const owner = t.owner === member.slot && eligible(member, "owner");
  const reviewer = t.reviewer === member.slot && eligible(member, "reviewer");
  if (handles.has(member.username)) return ["mentions", "mention"];
  if (!owner && !reviewer && !t.watchers?.includes(member.id)) return;
  if (change.unblocked) return ["updates", "unblocked"];
  if (chat) return ["updates", "chat"];
  if (
    reviewer &&
    t.s === 2 &&
    (previous?.s !== 2 || previous?.reviewer !== member.slot)
  )
    return ["assignments", "review"];
  if (
    (owner && previous?.owner !== member.slot) ||
    (reviewer && previous?.reviewer !== member.slot)
  )
    return ["assignments", "assignment"];
  if (t.handoff && t.handoff !== previous?.handoff)
    return ["assignments", "handoff"];
  return ["updates", comments.length ? "comment" : "update"];
}

export function pruneInbox(profile, board, member) {
  const visible = new Map(
    board.tasks.filter((t) => visibleTask(board, t)).map((t) => [t.id, t]),
  );
  const moved = new Set();
  if (profile.notices) {
    profile.notices = profile.notices.filter((n) => {
      const task = visible.get(n.task);
      if (task?.p !== n.project ||
          (n.reason === "review" && (task.s !== 2 ||
           task.reviewer !== member.slot || !eligible(member, "reviewer")))) {
        moved.add(n.task);
        return false;
      }
      return true;
    });
  }
  profile.alerts = profile.alerts.filter(
    (id) => visible.has(id) && !moved.has(id),
  );
  if (profile.mutedTasks) {
    const existing = new Set(board.tasks.map((t) => t.id));
    profile.mutedTasks = profile.mutedTasks.filter((id) => existing.has(id));
  }
}

export function notifyTasks(sql, actor, board, old, message) {
  const accounts = sql
    .prepare(
      "SELECT id,username,slot,role,prefs FROM users WHERE role<>'removed'",
    )
    .all();
  const names = new Set(accounts.map((a) => a.username));
  const prior = new Map((old?.tasks || []).map((t) => [t.id, t]));
  const current = new Map(board.tasks.map((t) => [t.id, t]));
  const changes = [];
  for (const task of message ? [message.task] : board.tasks) {
    if (!visibleTask(board, task)) continue;
    const previous = prior.get(task.id);
    const unblocked =
      !message &&
      task.s !== 3 &&
      previous &&
      waitingOn(previous, prior, old).length &&
      !waitingOn(task, current, board).length;
    if (
      !message &&
      !unblocked &&
      JSON.stringify(task) === JSON.stringify(previous)
    )
      continue;
    const comments = message
      ? [message.body]
      : task.events
          .slice(previous?.events.length ?? 0)
          .filter((e) => e[3] === "comment")
          .map((e) => e[1]);
    changes.push({
      task,
      previous,
      comments,
      unblocked,
      chat: !!message,
      handles: mentions(comments.join("\n"), names),
    });
  }
  for (const member of accounts) {
    if (member.id === actor.id) continue;
    const profile = JSON.parse(member.prefs);
    if (!message) {
      prunePins(profile, board);
      pruneInbox(profile, board, member);
    }
    for (const change of changes) {
      const t = change.task;
      if (profile.mutedTasks?.includes(t.id)) continue;
      const reason = reasonFor(member, change);
      if (!reason || profile.quiet?.includes(reason[0])) continue;
      profile.alerts = [t.id, ...profile.alerts.filter((id) => id !== t.id)];
      profile.notices = [
        { task: t.id, project: t.p, actor: actor.id, reason: reason[1] },
        ...(profile.notices || []).filter((n) => n.task !== t.id),
      ];
    }
    const prefs = JSON.stringify(profile);
    if (member.prefs !== prefs)
      sql
        .prepare("UPDATE users SET prefs=?,version=version+1 WHERE slot=?")
        .run(prefs, member.slot);
  }
}
