import { it, expect } from 'vitest';
import { parseExport } from '@/lib/issue-export';

it('maps Jira headers and alternate columns with escaped quotes, newlines and Unicode', () => {
  const table = parseExport(
    'jira',
    '\uFEFFIssue key,Summary,Other\r\nBR-4,"Say ""yes"",\nmañana",hello\r\n,No key,extra\r\nshort'
  );
  expect(table.map(table.id, table.title, '')).toMatchObject([
    { externalId: 'BR-4', title: 'Say "yes", mañana' },
    { error: expect.any(String) },
    { error: expect.any(String) },
  ]);
  expect(table.map('Issue key', 'Other', '')[0]?.title).toBe('hello');
  expect(() => table.map('Other', 'Other', '')).toThrow();
});
it('maps Linear UTF-8 headers and rejects missing values', () => {
  const table = parseExport(
    'linear',
    '\uFEFFID,Title,Labels,Status\nBR-4,文書,private,Done\n,Title,,\nBR-6,,,'
  );
  const rows = table.map(table.id, table.title, '');
  expect(rows[0]).toMatchObject({ title: '文書', externalId: 'BR-4' });
  expect(JSON.stringify(rows)).not.toContain('private');
  expect(rows.slice(1).every((r) => r.error)).toBe(true);
});
it('checks repository scope and excludes pull requests and malformed records', () => {
  const items = [
    { number: 7, title: 'one', repository_url: 'https://api.github.com/repos/org/a' },
    { number: 7, title: 'two' },
    { number: 8, title: 'PR', pull_request: {} },
    null,
    { number: -1, title: 'bad' },
  ];
  const rows = parseExport('github', JSON.stringify(items)).map('', '', 'org/b');
  expect(rows.map((row) => row.repository)).toEqual([
    'org/a',
    'org/b',
    undefined,
    undefined,
    undefined,
  ]);
  expect(rows.slice(2).every((r) => r.error)).toBe(true);
  expect(
    parseExport('github', '[{"number":1,"title":"hi"}]').map('', '', '')[0]?.error
  ).toBeTruthy();
});
it('bounds input and fails malformed files before submission', () => {
  expect(() => parseExport('jira', 'ID,Title\n1,"open')).toThrow();
  expect(() => parseExport('github', '{}')).toThrow();
  expect(() => parseExport('linear', 'ID,Title\n' + '1,row\n'.repeat(201))).toThrow();
  expect(() => parseExport('linear', '文'.repeat(90000))).toThrow();
});
