export type ImportOrigin = 'jira' | 'linear' | 'github';
export type ImportedIssue = {
  origin: ImportOrigin;
  externalId: string;
  repository?: string;
  project: string;
  batch: string;
  actor: string;
};
export interface IssueRow {
  row: number;
  externalId: string;
  title: string;
  repository?: string;
  error?: string;
}
export type ImportLine = IssueRow & {
  result: 'ready' | 'invalid' | 'duplicate' | 'created' | 'failed';
  taskId?: string;
};
export interface ImportReport {
  batch: string;
  project: string;
  origin: ImportOrigin;
  rows: ImportLine[];
}
export const maxImportBytes = 256 * 1024;
export const maxImportRows = 200;
export function issueKey(
  item: Pick<ImportedIssue, 'origin' | 'externalId' | 'project' | 'repository'>
) {
  return JSON.stringify([
    'local',
    item.project,
    item.origin,
    item.repository?.toLowerCase() ?? '',
    item.externalId,
  ]);
}
export function issueError(origin: ImportOrigin, row: IssueRow) {
  if (row.error) return row.error;
  if (!row.externalId || row.externalId.length > 120 || /\p{Cc}/u.test(row.externalId))
    return 'Enter a valid external ID.';
  if (!row.title || row.title.length > 200 || /\p{Cc}/u.test(row.title))
    return 'Use a title of 1–200 characters.';
  if (origin === 'github') {
    if (!/^[1-9]\d*$/.test(row.externalId) || !Number.isSafeInteger(Number(row.externalId)))
      return 'Expected a positive issue number.';
    if (
      !row.repository ||
      !/^[-a-zA-Z0-9_.]+\/[-a-zA-Z0-9_.]+$/.test(row.repository) ||
      row.repository.length > 200
    )
      return 'Provide owner/repository.';
  } else if (row.repository) return 'Repository applies only to GitHub.';
  return undefined;
}
