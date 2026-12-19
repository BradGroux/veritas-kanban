import { cn } from '@/lib/utils';

export const VERITAS_BRAND_NAME = 'VERITAS from Digital Meld';

interface VeritasBrandProps {
  iconOnly?: boolean;
  decorative?: boolean;
  wordmarkClassName?: string;
}

export function VeritasBrand({
  iconOnly = false,
  decorative = false,
  wordmarkClassName,
}: VeritasBrandProps) {
  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : VERITAS_BRAND_NAME}
      aria-hidden={decorative || undefined}
      className="inline-flex shrink-0 items-center gap-2.5"
    >
      <img
        src="/icons/pwa-icon-192.png"
        alt=""
        width={36}
        height={36}
        className="size-9 shrink-0 rounded-lg border border-border object-cover"
      />
      {!iconOnly && (
        <span aria-hidden="true" className={cn('grid whitespace-nowrap', wordmarkClassName)}>
          <span className="flex justify-between gap-x-px text-[17px] leading-tight font-extrabold text-foreground">
            {Array.from('VERITAS', (letter, index) => (
              <span key={index}>{letter}</span>
            ))}
          </span>
          <span className="flex justify-between gap-x-1 text-[11px] leading-tight font-medium text-muted-foreground">
            <span>From </span>
            <span>Digital Meld</span>
          </span>
        </span>
      )}
    </span>
  );
}
