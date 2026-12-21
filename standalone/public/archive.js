// The writer owns the deadline. Older, undated entries stay recoverable.
const day = 86400000;
export function deadline(task) {
  return task.archivedAt + 30 * day;
}

export function remaining(task, now = Date.now()) {
  return task.archivedAt == null ? Infinity : deadline(task) - now;
}

export function recoveryLabel(task) {
  const ms = remaining(task);
  if (ms === Infinity) return "No recorded deadline";
  if (ms <= 0) return "Recovery expired";
  if (ms < day) return "Less than a day left";
  const days = Math.ceil(ms / day);
  return days + (days === 1 ? " day left" : " days left");
}

export function validateArchive(previous, board, now) {
  const prior = new Map(previous?.tasks?.map((t) => [t.id, t]));
  for (const t of board.tasks) {
    const old = prior.get(t.id);
    if (previous && !old && board.archived?.includes(t.p))
      return "Choose an active destination project.";
    if (old?.bin === "archive") {
      if (t.bin === "archive") {
        if (old.p !== t.p) return "Restore the task before moving it.";
        delete t.archivedAt;
        if (old.archivedAt != null) t.archivedAt = old.archivedAt;
      } else {
        if (remaining(old, now) <= 0) return "The recovery window has expired.";
        if (
          t.bin !== "" ||
          !board.projects[t.p] ||
          board.archived?.includes(t.p) ||
          previous.archived?.includes(t.p)
        )
          return "Choose an active destination project.";
      }
      if (
        (old.sources || []).some(
          (file, i) =>
            file.name !== t.sources?.[i]?.name ||
            file.bytes !== t.sources[i].bytes,
        )
      )
        return "Keep archived attachments intact.";
    } else if (t.bin === "archive") {
      if (old && t.p !== old.p) return "Archive in the original project.";
      t.archivedAt = now;
    }
    if (t.bin !== "archive") delete t.archivedAt;
  }
}
