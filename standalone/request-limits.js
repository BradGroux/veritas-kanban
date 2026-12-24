import { check } from "./store.js";

// A single installation shares one budget. Client-supplied forwarding
// headers never establish identity or create additional allowance.
export function requestLimits(clock = Date.now) {
  const windows = new Map();
  function limit(key, maximum) {
    const now = clock();
    for (const [name, entry] of windows)
      if (entry.until <= now) windows.delete(name);
    const window = windows.get(key) ?? { until: now + 60000, count: 0 };
    windows.set(key, window);
    check(++window.count <= maximum, "Too many attempts. Try again in a minute.", 429);
  }
  function authentication(username) {
    limit("auth", 50);
    limit("user:" + String(username).toLowerCase(), 12);
  }
  return { limit, authentication };
}
