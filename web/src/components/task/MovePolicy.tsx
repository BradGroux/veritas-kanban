import type { MovePolicyPreview } from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';

const outcomes = {
  denied: 'Move denied · task write access required',
  review: 'Review required before moving',
  blocked: 'Move blocked by required checks',
  allowed: 'Move permission and configured checks passed',
};
export function MovePolicy({
  policy,
  from,
  to,
}: {
  policy: MovePolicyPreview;
  from: string;
  to: string;
}) {
  const { hasPermission } = useIdentity();
  return (
    <section aria-label="Move policy" className="space-y-1 rounded-md border border-border p-3">
      <strong>{outcomes[policy.move]}</strong>
      <p>
        {policy.source} · {policy.role} · {policy.workspace}
      </p>
      <p>
        This task · {from} → {to}
      </p>
      <p>Eligible reviewer · {policy.reviewer ?? 'None assigned or available'}</p>
      <p>
        {policy.canReview ? 'You can review this work.' : 'This session cannot approve this work.'}
      </p>
      {hasPermission('settings:read') && hasPermission('policy:read') && (
        <button
          type="button"
          className="underline"
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent('veritas:open-settings', { detail: { section: 'enforcement' } })
            )
          }
        >
          Open enforcement settings
        </button>
      )}
    </section>
  );
}
