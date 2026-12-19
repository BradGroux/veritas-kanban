export type ProofState =
  'verified' | 'failed' | 'missing' | 'stale' | 'pending' | 'cancelled' | 'recorded' | 'incomplete';
export interface ProofItem {
  kind:
    | 'check'
    | 'result'
    | 'artifact'
    | 'attachment'
    | 'commit'
    | 'pull-request'
    | 'review'
    | 'approval';
  title: string;
  actor: string;
  source: string;
  at?: string;
  attemptId: string | null;
  state: ProofState;
  checkId?: string;
  download?: { productId: string; version: number } | { attachmentId: string };
  commit?: string;
  links?: string[];
  note?: string;
  review?: { revision: number; alternatives?: string; supersedes?: number };
}
export interface ResultHistory {
  taskId: string;
  revision: number;
  objective: string;
  attempts: {
    id: string;
    agent: string;
    provider?: string;
    started?: string;
    status: string;
    current: boolean;
  }[];
  files: 'available' | 'restricted' | 'unavailable';
  items: ProofItem[];
}
