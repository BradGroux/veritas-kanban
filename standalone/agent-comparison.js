import { isDeepStrictEqual as same } from 'node:util';
import { compareAgents } from './public/agent-cases.js';
export { compareAgents };
// Only the host supplies access. Reports alone never qualify a provider.
export function chooseAgent(input, selection, currentProfiles) {
  const selected = compareAgents(input).find((r) => same(r.profile, selection));
  if (
    !selected?.complete ||
    selected.kind !== 'observed' ||
    !currentProfiles().some((p) => same(p, selection))
  )
    throw Error('Choose a current eligible configuration with complete observations.');
  return selected.profile;
}
