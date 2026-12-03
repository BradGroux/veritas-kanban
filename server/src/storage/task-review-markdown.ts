import type { ReviewComment, Task } from '@veritas-kanban/shared';
import matter from '../utils/frontmatter.js';
import { z } from 'zod';

export class InvalidReviewCommentsError extends Error {}

function legacyMetadata(data: Record<string, unknown>, index: number) {
  // The historical body writer omitted both fields. Never invent a new time on each read.
  const created = [data.updated, data.created].find((value) => typeof value === 'string');
  return { id: `legacy-review-${index + 1}`, created: created ?? '' };
}

const structuredReviews = z.array(
  z.looseObject({
    id: z.string().optional(),
    created: z.string().optional(),
    file: z.string(),
    line: z.number(),
    content: z.string(),
  })
);

export function readTaskReviewMarkdown(body: string, data: Record<string, unknown>) {
  if ('reviewComments' in data) {
    const result = structuredReviews.safeParse(data.reviewComments);
    if (!result.success) throw new InvalidReviewCommentsError('Invalid reviewComments frontmatter');
    const usedIds = new Set(result.data.map((comment) => comment.id));
    return {
      description: body,
      reviewComments: result.data.map((comment, index) => {
        const fallback = legacyMetadata(data, index);
        let id = comment.id;
        if (id === undefined) {
          id = fallback.id;
          for (let suffix = 2; usedIds.has(id); suffix++) id = `${fallback.id}-${suffix}`;
          usedIds.add(id);
        }
        return {
          ...comment,
          id,
          created: comment.created ?? fallback.created,
        };
      }),
    };
  }

  // Match only the exact trailing block written by the historical serializer.
  // Preserve unrecognized or mixed prose as body text, including its original line endings.
  const header = /(?:^|\r?\n\r?\n)## Review Comments\r?\n\r?\n/g;
  const match = header.exec(body);
  const literal = {
    description: body.includes('## Review Comments') ? body : body.trim(),
    reviewComments: [] as ReviewComment[],
  };
  if (!match || header.exec(body)) return literal;
  const before = body.slice(0, match.index);
  let fence = '';
  for (const line of before.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!marker) continue;
    if (!fence) fence = marker[1];
    else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
  }
  if (fence) return literal;

  const lines = body
    .slice(match.index + match[0].length)
    .replace(/\r?\n$/, '')
    .split(/\r?\n/);
  const reviewComments: ReviewComment[] = [];
  for (const line of lines) {
    const record = /^- \*\*(.+?):(\d+)\*\* - (.*)$/.exec(line);
    if (!record || !Number.isSafeInteger(Number(record[2]))) return literal;
    // Historical files and messages were unescaped. A second separator could belong to either.
    if (/:\d+\*\* - /.test(record[3])) return literal;
    reviewComments.push({
      ...legacyMetadata(data, reviewComments.length),
      file: record[1],
      line: Number(record[2]),
      content: record[3],
    });
  }
  return { description: before, reviewComments };
}

export function writeTaskMarkdown(task: Task): string {
  const { description, ...fields } = task;
  return matter.stringify(description || '', {
    ...fields,
    reviewComments: task.reviewComments ?? [],
  });
}
