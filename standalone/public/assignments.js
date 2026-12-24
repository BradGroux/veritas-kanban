import { stop } from "./workflow.js";
// Human slots are append-only within the workspace. Watchers use account UUIDs.
export function eligible(account, field) {
  const role = account?.role;
  if (["owner", "admin", "member"].includes(role)) return true;
  if (role === "reviewer")
    return ["reviewer", "reviewBy", "watchers"].includes(field);
  return role === "viewer" && field === "watchers";
}

export function assignmentError(
  old,
  board,
  accounts,
  engines = [],
  actor,
  queue = {},
) {
  const error = profileError(old, board, accounts, actor);
  if (error) return error;
  const previous = new Map(old?.tasks.map((t) => [t.id, t]));
  const people = new Map(accounts.map((a) => [a.id, a]));
  for (const t of board.tasks) {
    const before = previous.get(t.id);
    for (const field of ["owner", "reviewer"]) {
      const slot = t[field];
      if (slot === -1 || before?.[field] === slot) continue;
      if (!Number.isInteger(slot) || !eligible(accounts[slot], field))
        return "Choose an eligible workspace " + field + ".";
    }
    const routed = (checks) =>
      (checks || []).filter((c) => c[2]).map(([label, , key]) => [label, key]);
    const assigned = routed(t.checks);
    if (
      assigned.length &&
      (before?.p !== t.p ||
        JSON.stringify(assigned) !== JSON.stringify(routed(before?.checks)))
    ) {
      const choices = helperChoices(board, t, accounts, engines, queue);
      if (
        stop(t) ||
        assigned.some(
          ([, key]) =>
            !choices.some((c) => c.agent && c.key === key && !c.limits.length),
        )
      )
        return "Choose an available step helper.";
    }
    const watchers = t.watchers ?? [];
    if (!Array.isArray(watchers) || new Set(watchers).size !== watchers.length)
      return "Watchers must be distinct workspace members.";
    for (const id of watchers) {
      if (
        !people.has(id) ||
        (!before?.watchers?.includes(id) &&
          !eligible(people.get(id), "watchers"))
      )
        return "Choose an active workspace member to watch this task.";
    }
    if (
      t.executor != null &&
      (t.executor !== before?.executor || t.p !== before?.p) &&
      (!engines.includes(t.executor) ||
        !adapters.includes(t.executor) ||
        helperChoices(board, t, accounts, engines, queue).find(
          (c) => c.agent && c.key === t.executor,
        )?.limits.length)
    )
      return "Choose an available task agent.";
  }
}

// Only built-in text adapters can be task routes. Saved profiles grant no access.
export const adapters = ["Veritas", "My harness"];
export function helperProfile(board, project, key) {
  return board.helperProfiles?.find(
    (r) => r.project === project && r.key === key,
  );
}

function profileError(old, board, accounts, actor) {
  const before = old?.helperProfiles || [],
    after = board.helperProfiles || [];
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  if (!["owner", "admin"].includes(actor?.role))
    return "Only an owner or admin can edit helper profiles.";
  const seen = new Set();
  for (const r of after) {
    const identity = r.project + ":" + r.key;
    if (
      seen.has(identity) ||
      !board.projects[r.project] ||
      r.types.some((i) => !board.types[i]) ||
      new Set(r.types).size !== r.types.length ||
      (!adapters.includes(r.key) && !accounts.some((a) => a.id === r.key))
    )
      return "Choose a valid project, helper and task types.";
    seen.add(identity);
  }
  if (
    actor.role !== "owner" &&
    JSON.stringify(before.filter((r) => adapters.includes(r.key))) !==
      JSON.stringify(after.filter((r) => adapters.includes(r.key)))
  )
    return "Only the owner can edit agent profiles.";
}
export function helperChoices(board, t, accounts, routes = [], queue = {}) {
  const active = board.tasks.filter(
    (x) => !x.bin && !board.archived?.includes(x.p) && x.id !== t.id,
  );
  const people = accounts.flatMap((a, slot) =>
    eligible(a, "owner")
      ? [{ key: a.id, name: a.name, slot, role: a.role }]
      : [],
  );
  const agents = (routes.includes("Pi") ? [...adapters, "Pi"] : adapters)
    .filter(
      (key) =>
        routes.includes(key) ||
        t.executor === key ||
        helperProfile(board, t.p, key),
    )
    .map((key) => ({ key, name: key, agent: true }));
  return [...people, ...agents]
    .map((candidate) => {
      const { key, agent, slot } = candidate,
        profile = helperProfile(board, t.p, key);
      const work = active.filter(
        (x) =>
          x.s !== 3 &&
          (agent
            ? x.executor === key || x.checks?.some((c) => c[2] === key && !c[1])
            : x.owner === slot),
      );
      const load = work.filter((x) => x.p === t.p).length;
      // An executor selection alone is never evidence that an agent did the work.
      const approved = agent
        ? 0
        : active.filter(
            (x) =>
              x.s === 3 &&
              x.decision === "Approved" &&
              x.events.some(
                ([by, label, , kind, proof]) =>
                  kind === "decision" &&
                  /^Approved(?: ·|$)/.test(label) &&
                  proof &&
                  by !== slot &&
                  proof.owner === slot &&
                  proof.type === t.type &&
                  proof.project === t.p,
              ),
          ).length;
      const declared = profile?.types.includes(t.type) ?? false;
      const limits = [];
      if (profile?.suspended) limits.push("Suspended in this project");
      if (profile?.maxOpen && load >= profile.maxOpen)
        limits.push("At project workload limit");
      if (!agent && t.reviewer === slot) limits.push("Assigned reviewer");
      if (agent) {
        if (!routes.includes(key)) limits.push("Route unavailable");
        if (profile?.budgetHold) limits.push("Budget on hold");
        if (t.block || t.bin || t.s === 3) limits.push("Task is not ready");
        if (queue.full) limits.push("Agent queue full");
        if (queue.busy?.includes(key)) limits.push("Agent busy");
        if (queue.unverified) limits.push("Capacity unknown");
        if (t.procedure?.allowed?.length)
          limits.push("Text only. Review procedure actions manually");
      }
      return {
        ...candidate,
        profile,
        approved,
        declared,
        load,
        total: work.length,
        limits,
        matched: !!(approved || declared) && !limits.length,
      };
    })
    .sort(
      (a, b) =>
        Number(b.matched) - Number(a.matched) ||
        a.total - b.total ||
        b.approved - a.approved,
    );
}
