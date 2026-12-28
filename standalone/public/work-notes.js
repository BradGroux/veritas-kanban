import { visibleTask } from './links.js';
import { productVersion } from './goals.js';
import { assignedReviewer } from './access.js';
import { eligible } from './assignments.js';

export function sections(t) {
  return (t.output || '')
    .split(/\r?\n\s*\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}
export function locate(t, anchor) {
  const rows = sections(t);
  if (anchor.hash) return;
  if (productVersion(t) === anchor.edition && rows[anchor.index] === anchor.original)
    return anchor.index;
  if (rows.filter((line) => line === anchor.original).length === 1)
    return rows.indexOf(anchor.original);
}
export const images = (t) => (t.sources || []).filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name));
export async function imageKey(bytes) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bytes));
  return Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('');
}
const text = (s, n = 2000) => typeof s === 'string' && s.length <= n && s.trim();
const nonnegative = (n) => Number.isSafeInteger(n) && n >= 0;
const id = (s) => typeof s === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const fields = {
  comment: ['index', 'original'],
  mark: ['index', 'original', 'hash', 'x', 'y'],
  reply: ['replacement'],
  resolve: [],
  reopen: [],
  decision: ['alternatives', 'evidence', 'tradeoff', 'reconsider'],
};
export function validNote(n) {
  if (
    !n ||
    !Object.hasOwn(fields, n.kind) ||
    !id(n.id) ||
    !id(n.actor) ||
    !text(n.body) ||
    ![n.at, n.edition, n.task].every(nonnegative) ||
    !Object.keys(n).every((k) =>
      [
        'id',
        'actor',
        'at',
        'edition',
        'task',
        'kind',
        'body',
        'previous',
        ...fields[n.kind],
      ].includes(k)
    )
  )
    return false;
  if (n.kind === 'comment' || n.kind === 'mark') {
    if (n.previous !== null || !nonnegative(n.index) || !text(n.original, 4000)) return false;
    if (
      n.kind === 'mark' &&
      (![n.x, n.y].every((v) => nonnegative(v) && v <= 100) ||
        typeof n.hash !== 'string' ||
        !/^[0-9a-f]{64}$/.test(n.hash))
    )
      return false;
  } else if (n.kind === 'decision') {
    if ((n.previous !== null && !id(n.previous)) || !fields.decision.every((k) => text(n[k])))
      return false;
  } else if (!id(n.previous) || (n.kind === 'reply' && !text(n.replacement, 4000))) return false;
  return true;
}
export function threads(rows, task) {
  const groups = [],
    byId = new Map();
  for (const n of rows ?? []) {
    if (n.task !== task) continue;
    const chain = n.previous ? byId.get(n.previous) : [];
    if (!chain || chain.at(-1)?.id !== (n.previous ?? undefined)) continue;
    if (!chain.length) groups.push(chain);
    chain.push(n);
    byId.set(n.id, chain);
  }
  return groups;
}
export function noteError(old, board, accounts, actor, digest) {
  const prior = old?.workNotes ?? [],
    rows = board.workNotes ?? [];
  if (
    !Array.isArray(rows) ||
    rows.length > 5000 ||
    rows.length < prior.length ||
    rows.length > prior.length + 1 ||
    prior.some((v, i) => JSON.stringify(v) !== JSON.stringify(rows[i]))
  )
    return 'Keep the earlier notes unchanged.';
  if (rows.length === prior.length) return;
  const n = rows.at(-1);
  if (!validNote(n) || n.actor !== actor || prior.some((v) => v.id === n.id))
    return 'Check the note and its author.';
  const slot = accounts.findIndex((a) => a.id === actor);
  const t = old?.tasks.find((t) => t.id === n.task);
  const after = board.tasks.find((t) => t.id === n.task);
  if (
    !visibleTask(old, t) ||
    !visibleTask(board, after) ||
    t.bin ||
    after.bin ||
    n.edition !== productVersion(t) ||
    JSON.stringify(t) !== JSON.stringify(after)
  )
    return 'Open the latest task before saving a note.';
  const reviewer = assignedReviewer(t, slot, accounts),
    editor = eligible(accounts[slot], 'owner');
  if (!editor && !reviewer) return 'Ask the assigned reviewer or an editor.';
  const last = prior.find((row) => row.id === n.previous);
  if (
    n.previous &&
    (!last || last.task !== n.task || prior.some((row) => row.previous === n.previous))
  )
    return 'Review the newer response first.';
  if (n.kind === 'decision') {
    if (
      (last && last.kind !== 'decision') ||
      (!reviewer && slot !== t.owner && accounts[slot]?.role !== 'owner')
    )
      return 'Ask the owner or assigned reviewer to record this decision.';
  } else if (n.kind === 'comment') {
    if (sections(t)[n.index] !== n.original) return 'Select a current section.';
  } else if (n.kind === 'mark') {
    const file = images(t)[n.index];
    if (!file || file.name !== n.original || digest(file.bytes) !== n.hash)
      return 'Select the current image.';
  } else if (n.kind === 'reply') {
    if (
      !editor ||
      !['comment', 'mark', 'reply', 'reopen'].includes(last.kind) ||
      (!sections(t).includes(n.replacement) && !images(t).some((f) => f.name === n.replacement))
    )
      return 'Choose the replacement on the current edition.';
  } else if (!reviewer || (n.kind === 'resolve' ? last.kind !== 'reply' : last.kind !== 'resolve'))
    return 'The assigned reviewer must check the latest response.';
}
