// Manual procedures share the task's checklist, review decision and activity.
const kinds = ["step-failed", "step-retried", "work-cancelled", "work-resumed"];
export function stop(t) {
  if (!t?.procedure) return null;
  const kind = t.events?.findLast((e) => kinds.includes(e[3]))?.[3];
  return kind === "step-failed"
    ? "Failed"
    : kind === "work-cancelled"
      ? "Cancelled"
      : null;
}
export function transitions(t) {
  if (!t?.procedure || t.bin || t.s === 3) return [];
  const halted = stop(t);
  if (halted) return [halted === "Failed" ? "step-retried" : "work-resumed"];
  if (t.block) return [];
  return t.s === 1 && t.checks.some((c) => !c[1])
    ? ["step-failed", "work-cancelled"]
    : ["work-cancelled"];
}
export function transition(t, kind, reason, actor, date) {
  if (!transitions(t).includes(kind)) return false;
  const first = t.checks.findIndex((c) => !c[1]);
  const label =
    first < 0 ? "Review" : "Step " + (first + 1) + " · " + t.checks[first][0];
  const note = reason?.trim();
  if (["step-failed", "work-cancelled"].includes(kind) && !note) return false;
  switch (kind) {
    case "step-failed":
      t.block = "Step failed · " + note;
      break;
    case "work-cancelled":
      t.block = "Workflow cancelled · " + note;
      break;
    default:
      t.block = "";
  }
  const text =
    t.block || (kind === "work-resumed" ? "Workflow resumed" : "Step retried");
  t.events.push([actor, text + " — " + label, date, kind]);
  return true;
}
export function workflowError(before, t, slot) {
  const previous = before?.events || [];
  const added = t.events?.slice(previous.length) || [];
  const controls = added.filter((e) => kinds.includes(e[3]));
  if (!(before?.procedure || controls.length)) return;
  if (
    previous.some(
      (e, i) =>
        kinds.includes(e[3]) &&
        JSON.stringify(t.events?.[i]) !== JSON.stringify(e),
    )
  )
    return "Keep workflow history intact.";
  if (!controls.length && !stop(before)) return;
  if (
    !before?.procedure ||
    t.s !== before.s ||
    JSON.stringify(t.checks) !== JSON.stringify(before.checks)
  )
    return "Resume the workflow before changing its steps or status.";
  if (!controls.length)
    return t.block !== before.block
      ? "Resume the workflow to clear the blocker."
      : undefined;
  const [actor, text, date, kind] = controls[0];
  const reason = String(t.block || "")
    .split(" · ")
    .slice(1)
    .join(" · ");
  const expected = { ...before, events: [...previous] };
  const valid =
    added.length === 1 &&
    actor === slot &&
    !t.bin &&
    transitions(before).includes(kind);
  if (valid) {
    if (
      transition(expected, kind, reason, actor, date) &&
      expected.block === t.block &&
      expected.events.at(-1)[1] === text
    )
      return;
  }
  return "This workflow changed. Check its current step.";
}
export function progress(t) {
  const first = t.checks.findIndex((c) => !c[1]);
  const halted = stop(t);
  const steps = t.checks.map(([title, checked], i) => ({
    title,
    status: checked
      ? "Completed"
      : halted === "Cancelled"
        ? "Cancelled"
        : i !== first
          ? "Waiting"
          : halted || (t.s === 1 && !t.block && !t.bin ? "Running" : "Waiting"),
  }));
  const gate =
    t.s === 3
      ? t.decision === "Approved"
        ? "Approved"
        : "Closed without review"
      : halted === "Cancelled"
        ? "Cancelled"
        : t.s === 2
          ? "Waiting"
          : t.decision === "Changes requested"
            ? "Changes requested"
            : "Pending";
  const original = t.procedure.steps.filter(
    (line) => !t.procedure.agent || !/^\s|^IF\b/i.test(line),
  );
  return {
    steps,
    gate,
    halted,
    custom:
      steps.length !== original.length ||
      steps.some((s, i) => s.title !== original[i].trim()),
  };
}
