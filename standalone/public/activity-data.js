// Only identifiers and changed field names leave the journal.
export const pageSize = 25;
export function activityPage(rows) {
  return {
    more: rows.length > pageSize,
    rows: rows
      .slice(0, pageSize)
      .map(({ seq, actor, origin, at, task, created, delta }) => ({
        seq,
        actor,
        origin: origin ?? "account",
        at,
        task,
        created: Boolean(created),
        fields: Object.keys(
          typeof delta === "string" ? JSON.parse(delta) : delta,
        ),
      })),
  };
}
export function personalActivity(
  journal,
  board,
  { actor, before, project = -1 },
) {
  const visible = new Set(
    (board?.tasks || [])
      .filter(
        (t) =>
          (project === -1 || t.p === project) &&
          t.bin !== "archive" &&
          !board.archived?.includes(t.p),
      )
      .map((t) => t.id),
  );
  const rows = [];
  for (const row of journal) {
    if (!visible.has(row.task)) continue;
    const origin = row.origin ?? "account";
    if (
      actor &&
      (["agent", "system"].includes(origin) ? origin : row.actor) !== actor
    )
      continue;
    if (
      before &&
      (row.at > before.at || (row.at === before.at && row.seq >= before.seq))
    )
      continue;
    rows.push(row);
  }
  return activityPage(rows.sort((a, b) => b.at - a.at || b.seq - a.seq));
}
