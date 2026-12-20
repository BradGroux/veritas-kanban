import { useKeyboard } from '@/hooks/useKeyboard';
import { useIdentity } from '@/hooks/useIdentity';
import { Button } from '@mantine/core';
import { ArrowUpRight } from 'lucide-react';
import { UiModal } from '@/components/ui/UiOverlay';
import { useView } from '@/contexts/ViewContext';
import { VeritasBrand } from './VeritasBrand';

const creatorLinks = [
  ['Digital Meld', 'https://digitalmeld.io/'],
  ['X', 'https://x.com/BradGroux'],
  ['GitHub', 'https://github.com/BradGroux'],
  ['YouTube', 'https://www.youtube.com/@BradGroux'],
  ['LinkedIn', 'https://www.linkedin.com/in/bradgroux'],
  ['Buy me a coffee', 'https://buymeacoffee.com/bradgroux'],
] as const;

export type BrandPage = 'about' | 'guide';

export function BrandDialog({
  page,
  onChange,
}: {
  page: BrandPage;
  onChange: (next: BrandPage | null) => void;
}) {
  const { openCreateDialog } = useKeyboard();
  const { hasPermission } = useIdentity();
  const { setView } = useView();
  const guide = page === 'guide';
  const visit = (view: 'board' | 'templates') => {
    onChange(null);
    setView(view);
  };
  return (
    <UiModal
      opened
      onClose={() => onChange(null)}
      variant="form"
      title={guide ? 'Getting started' : 'About VERITAS'}
    >
      <div className="space-y-6 text-sm">
        {guide ? (
          <button
            type="button"
            aria-label="About VERITAS from Digital Meld"
            onClick={() => onChange('about')}
          >
            <VeritasBrand />
          </button>
        ) : (
          <VeritasBrand />
        )}
        <div>
          <p className="max-w-[35ch] text-[clamp(22px,3cqi,30px)] font-semibold leading-snug tracking-tight">
            <strong className="text-primary">V</strong>erifiable{' '}
            <strong className="text-primary">E</strong>xecution,{' '}
            <strong className="text-primary">R</strong>easoning,{' '}
            <strong className="text-primary">I</strong>ntelligence,{' '}
            <strong className="text-primary">T</strong>ask{' '}
            <strong className="text-primary">A</strong>utomation &amp;{' '}
            <strong className="text-primary">S</strong>trategy
          </p>
          <p className="mt-1 text-muted-foreground">
            <i>Veritas in actis.</i> Truth in action.
          </p>
        </div>
        {guide ? (
          <div className="space-y-3">
            <p>Start with your local board. You can work offline and add an AI helper later.</p>
            <ol className="list-decimal space-y-2 pl-5">
              <li>Choose New Task and give it a title, like “Review the event invitation”.</li>
              <li>Open the task to add details or change its status.</li>
              <li>Move it to Done when you’ve checked the result.</li>
            </ol>
            <div className="flex flex-wrap gap-2">
              {hasPermission('task:write') && (
                <Button
                  onClick={() => {
                    visit('board');
                    openCreateDialog();
                  }}
                >
                  Start from a template
                </Button>
              )}
              <Button variant="light" onClick={() => visit('board')}>
                Open Board
              </Button>
              <Button variant="light" onClick={() => visit('templates')}>
                Browse templates
              </Button>
            </div>
          </div>
        ) : (
          <>
            <p>
              Plan work, share tasks and check results with your team and AI helpers. Your personal
              board works offline.
            </p>
            <Button onClick={() => onChange('guide')}>Getting started</Button>
          </>
        )}
        <div className="border-t border-border pt-3">
          <p className="font-medium">Created by Brad Groux</p>
          {!guide && (
            <div className="mt-1 flex flex-wrap gap-x-4">
              {creatorLinks.map(([label, url]) => (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-10 items-center gap-1 font-semibold text-primary underline decoration-current underline-offset-4 hover:text-primary focus-visible:outline-2"
                >
                  {label}
                  <ArrowUpRight aria-hidden className="size-3.5" />
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    </UiModal>
  );
}
