import { UiModal } from '@/components/ui/UiOverlay';
export type DrillDownType = 'tasks' | 'errors' | 'tokens' | 'duration' | null;

interface DrillDownPanelProps {
  type: DrillDownType;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

export function DrillDownPanel({ type, title, onClose, children }: DrillDownPanelProps) {
  return (
    <UiModal opened={type !== null} onClose={onClose} title={title}>
      {children}
    </UiModal>
  );
}
