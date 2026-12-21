// A position only has meaning inside its workspace and journal generation.
export function positionAfter(cursor, prefix, last) {
  if (!cursor.startsWith(prefix))
    throw Object.assign(
      Error("Expired change cursor. Read the workspace again."),
      { status: 410 },
    );
  const raw = cursor.slice(prefix.length);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(+raw))
    throw Object.assign(Error("Invalid change cursor."), { status: 400 });
  if (+raw > last)
    throw Object.assign(Error("Change cursor no longer available."), {
      status: 410,
    });
  return +raw;
}

export function changePage(workspace, prefix, position, rows, limit) {
  const events = rows
    .slice(0, limit)
    .map(({ seq, revision, task, actor, at, created, delta }) => ({
      seq,
      revision,
      task,
      actor,
      at,
      kind: created ? "created" : "updated",
      fields: Object.keys(
        typeof delta === "string" ? JSON.parse(delta) : delta,
      ),
    }));
  return {
    workspace,
    events,
    more: rows.length > limit,
    cursor: prefix + (events.at(-1)?.seq ?? position),
  };
}
