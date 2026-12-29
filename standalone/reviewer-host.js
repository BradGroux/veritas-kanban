import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { digest, check } from './store.js';
import { reviewerProfile } from './review-panel.js';

const entry = z.strictObject({
  profile: reviewerProfile.extend({ qualified: z.boolean() }),
  expires: z.int().positive(),
  keyHash: z.string().regex(/^[a-f0-9]{64}$/),
  evidence: z.string().trim().min(1).max(240),
});
const config = z.strictObject({
  workspace: z.string(),
  version: z.literal(1),
  reviewers: z.array(entry).max(32),
  holds: z.array(z.strictObject({
    provider: z.string().trim().min(1).max(200),
    identity: z.string().trim().min(1).max(200),
  })).max(128).default([]),
});
const request = z.strictObject({
  workspace: z.string(),
  version: z.literal(1),
  task: z.int().nonnegative(),
  round: z.uuid(),
  command: z.enum(['read', 'submit']),
  reply: z.record(z.string(), z.unknown()).optional(),
});
// An operator-managed file outside board data. Invalid, expired or ambiguous entries confer no rights.
export function reviewerHost(path, clock = Date.now) {
  function entries(workspace) {
    if (!path) return [];
    try {
      const file = statSync(path);
      if (!file.isFile() || file.size > 65536) return [];
      const data = config.parse(JSON.parse(readFileSync(path, 'utf8')));
      if (data.workspace !== workspace) return [];
      for (const keys of [
        data.reviewers.map((r) => r.keyHash),
        data.reviewers.map((r) => r.profile.id),
      ]) {
        if (new Set(keys).size !== keys.length) return [];
      }
      // A new key, profile ID or version cannot override an operator hold.
      const providers = new Set(data.holds.map(h => h.provider.toLowerCase()));
      const identities = new Set(data.holds.map(h => h.identity.toLowerCase()));
      return data.reviewers.filter((r) => r.expires > clock()).map(r => {
        const { provider, identity } = r.profile;
        if (!providers.has(provider.toLowerCase()) && !identities.has(identity)) return r;
        return { ...r, profile: { ...r.profile, qualified: false } };
      });
    } catch {
      return [];
    }
  }
  return {
    profiles: (workspace) => entries(workspace).map((r) => r.profile),
    handle(store, key, input) {
      const data = request.parse(input);
      check(
        data.workspace === store.workspace && (data.command === 'submit') === !!data.reply,
        'Check this review request.'
      );
      const grant = entries(store.workspace).find((r) => r.keyHash === digest(key));
      check(grant?.profile.qualified === true, 'Review unavailable.', 403);
      return store.exchangeReview(grant.profile, grant.expires, data);
    },
  };
}
