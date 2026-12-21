// The server verifies the evidence shown in the browser against the persisted task.
export function reviewEvidence(t) {
  return {
    title: t.title,
    description: t.desc ?? "",
    output: t.output ?? "",
    ...(t.requirements?.length
      ? { requirements: structuredClone(t.requirements) }
      : {}),
    ...(t.commits?.length ? { commits: structuredClone(t.commits) } : {}),
    checks: structuredClone(t.checks),
    procedure: t.procedure?.name ?? "",
    version: t.procedure ? (t.procedure.version ?? 1) : 0,
    owner: t.owner,
    reviewer: t.reviewer,
    project: t.p,
    type: t.type,
    blocker: t.block ?? "",
  };
}
