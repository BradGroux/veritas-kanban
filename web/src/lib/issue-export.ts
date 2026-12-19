import {
  type ImportOrigin,
  type IssueRow,
  maxImportBytes,
  maxImportRows,
  issueError,
} from '@veritas-kanban/shared';

// Deliberately limited to comma-delimited UTF-8 with doubled quote escapes.
function csv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n';
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += c;
      continue;
    }
    if (c === ',' || c === '\r' || c === '\n') {
      row.push(cell.trim());
      cell = '';
      closed = false;
      if (row.length > 128) throw new Error('Use at most 128 columns.');
      if (c !== ',') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        if (row.length > 1 || row[0]) rows.push(row);
        row = [];
        if (rows.length > maxImportRows + 1) throw new Error('Choose at most 200 issues.');
      }
    } else if (c === '"' && !cell && !closed) quoted = true;
    else if (closed || c === '"')
      throw new Error('Check CSV quotes near row ' + (rows.length + 1) + '.');
    else cell += c;
  }
  if (quoted) throw new Error('Close the final quoted field.');
  return rows;
}

export interface IssueTable {
  headers: string[];
  id: string;
  title: string;
  map: (id: string, title: string, repo: string) => IssueRow[];
}

function validate(origin: ImportOrigin, row: IssueRow) {
  row.title = row.title.replace(/\s+/g, ' ').trim();
  const error = issueError(origin, row);
  if (!error) return row;
  return {
    row: row.row,
    externalId: row.externalId.slice(0, 120),
    title: row.title.slice(0, 200),
    error,
  };
}

export function parseExport(origin: ImportOrigin, source: string): IssueTable {
  if (new TextEncoder().encode(source).length > maxImportBytes)
    throw new Error('Choose a UTF-8 export up to 256 KiB.');
  const text = source.replace(/^\uFEFF/, '');
  if (origin === 'github') {
    let values: unknown;
    try {
      values = JSON.parse(text);
    } catch {
      throw new Error('Provide a valid JSON array of issues.');
    }
    if (!Array.isArray(values) || !values.length || values.length > maxImportRows)
      throw new Error('Provide a JSON array of 1–200 issues.');
    const items: unknown[] = values;
    return {
      headers: [],
      id: 'number',
      title: 'title',
      map: (_id, _title, repo) =>
        items.map((item, index) => {
          const row = index + 1;
          if (!item || typeof item !== 'object' || Array.isArray(item))
            return { row, externalId: '', title: '', error: 'Expected an issue object.' };
          const issue = item as Record<string, unknown>;
          const repository =
            typeof issue.repository_url === 'string'
              ? issue.repository_url.match(
                  /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/
                )?.[1]
              : undefined;
          const fullName =
            issue.repository &&
            typeof issue.repository === 'object' &&
            'full_name' in issue.repository
              ? issue.repository.full_name
              : undefined;
          return validate(origin, {
            row,
            externalId: typeof issue.number === 'number' ? String(issue.number) : '',
            title: typeof issue.title === 'string' ? issue.title : '',
            repository: repository ?? (typeof fullName === 'string' ? fullName : repo.trim()),
            error:
              'pull_request' in issue
                ? 'Pull requests are not issues.'
                : issue.repository_url && !repository
                  ? 'Invalid repository URL.'
                  : undefined,
          });
        }),
    };
  }
  const [headers, ...rows] = csv(text);
  if (!headers || !rows.length) throw new Error('Include a header and at least one issue.');
  if (
    headers.some((h) => !h) ||
    new Set(headers.map((h) => h.toLowerCase())).size !== headers.length
  )
    throw new Error('Column names must be unique and nonempty.');
  const find = (name: string) => headers.find((h) => h.toLowerCase() === name) ?? '';
  return {
    headers,
    id: find(origin === 'jira' ? 'issue key' : 'id'),
    title: find(origin === 'jira' ? 'summary' : 'title'),
    map: (id, title) => {
      if (!headers.includes(id) || !headers.includes(title) || id === title)
        throw new Error('Choose separate ID and title columns.');
      return rows.map((cells, i) =>
        validate(origin, {
          row: i + 2,
          externalId: cells[headers.indexOf(id)] ?? '',
          title: cells[headers.indexOf(title)] ?? '',
          error: cells.length !== headers.length ? 'Column count differs from header.' : undefined,
        })
      );
    },
  };
}
