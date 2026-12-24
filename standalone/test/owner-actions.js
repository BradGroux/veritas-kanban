// Browser operations reserved for the owner on a local installation.
export const localOnly = [
  "defaultAgent", "git", "tailscale", "pi/check", "agent", "agent/launch",
  "agent/cancel", "agent/handoff", "agent/status", "agent/capacity", "agent/attempts",
  "agent/monitor",
].map(path => [path, {}]);
for (const action of ["read", "configure", "approve", "reject", "pause", "resume"])
  localOnly.push(["agent/controls", { action }]);
