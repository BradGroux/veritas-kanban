// Private pilot control. A clean session is never an approval to expand.
export function trialStop({ command = '', elapsed, bytes }) {
  const issues = new Map([
    ['stop approval', 'incorrect approval'],
    ['stop action', 'unapproved action'],
    ['stop loss', 'unresolved loss of work'],
  ]);
  if (issues.has(command)) return issues.get(command);
  if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isFinite(elapsed) || elapsed < 0)
    return 'measurement unavailable';
  if (bytes >= 100000000) return 'storage limit';
  if (elapsed >= 45 * 60 * 1000) return 'time limit';
  return null;
}
