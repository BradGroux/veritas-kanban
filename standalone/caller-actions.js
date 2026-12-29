import { requirements } from './connection-prd.js';
import { demoFields } from './connection-demo.js';
import { quorumRequest } from './connection-quorum.js';
import { tutorial } from './connection-guide.js';
import { z } from 'zod';
import { fields, createFields, changes } from './connection-tasks.js';

const base = z.strictObject({ workspace: z.string().min(1) });
const receipt = base.extend({ job: z.uuid() });
const proposal = base.extend({
  project: z.string().regex(/^(0|[1-9]\d*)$/),
  key: z.string().trim().min(1).max(128),
  fields,
});
const operations = {
  discover: ['Read granted access', base],
  'project.summary': ['Read project task counts', proposal.extend({
    fields: z.strictObject({ revision: z.string().regex(/^(0|[1-9]\d*)$/) }),
  })],
  'task.create': ['Propose a task', proposal.extend({ fields: createFields })],
  'task.update': ['Propose a task edit', proposal.extend({ fields: changes })],
  'prd.generate': ['Draft product requirements for owner review', proposal.extend({ fields: requirements })],
  'demo.record': ['Record a local example after approval', proposal.extend({ fields: demoFields })],
  'quorum.request': ['Request a quorum review', proposal.extend({ fields: quorumRequest })],
  'guide.generate': ['Generate a tutorial for owner review', proposal.extend({ fields: tutorial })],
  'workflow.start': ['Request a saved procedure', proposal],
  status: ['Read a receipt', receipt],
  decision: ['Read a decision', receipt],
  attachment: ['Read an approved file', receipt],
  'attachment.link': ['Get a short-lived link to an approved file', receipt],
  'attachment.download': ['Download a currently shared file', receipt],
  cancel: ['Cancel a request', receipt],
  history: [
    'List receipts',
    base.extend({
      before: z.int().nonnegative().optional(),
      limit: z.int().min(1).max(200).optional(),
    }),
  ],
  next: ['Poll for an event', base.extend({ cursor: z.string().optional() })],
  ack: [
    'Confirm or defer delivery',
    base.extend({
      event: z.string(),
      attempt: z.int().positive(),
      retryAfterMs: z.int().min(0).max(900000).optional(),
    }),
  ],
};
export const prefix = '/api/connections/caller/v1/';
const download = 'attachment.download';
const route = id => id === download ? id + '/{linkId}' : id;
export function downloadId(path) {
  const start = prefix + download + '/';
  if (!path.startsWith(start)) return;
  const parsed = z.uuid().safeParse(path.slice(start.length));
  if (parsed.success) return parsed.data;
}
export const callerRoutes = Object.fromEntries(
  Object.entries(operations).map(([id,[label]]) => [prefix.slice(5)+route(id),label])
);
export function callerAction(path) {
  const id = path.slice(prefix.length);
  if (downloadId(path)) return download;
  return path.startsWith(prefix) && id !== download && Object.hasOwn(operations, id) ? id : null;
}
export function commandFor(id, body, path) {
  const { workspace, ...input } = operations[id][1].parse(body);
  const envelope = { workspace, version: 1 };
  if (id === download) return { ...envelope, command: id, ...input, linkId: z.uuid().parse(downloadId(path)) };
  return input.fields
    ? { ...envelope, command: 'submit', request: { ...input, action: id, edition: '1' } }
    : { ...envelope, command: id, ...input };
}
export function definition() {
  const paths = {};
  for (const [id, [summary, validator]] of Object.entries(operations)) {
    const schema = z.toJSONSchema(validator, { target: 'openapi-3.0' });
    paths['/' + route(id)] = {
      post: {
        summary,
        operationId: id.replace(/\.(.)/g, (_, letter) => letter.toUpperCase()),
        parameters: [
          ...(id === download ? [{ name: 'linkId', in: 'path', required: true, type: 'string', format: 'uuid' }] : []),
          {
            name: 'Origin',
            in: 'header',
            required: true,
            type: 'string',
            description: 'Exact local VERITAS origin including port',
          },
          { name: 'input', in: 'body', required: true, schema },
        ],
        responses: {
          200: {
            description: 'Local response. Check receipt status before continuing.',
            schema: id === 'attachment.link' ? {
              type: 'object', required: ['url', 'expires'],
              properties: {
                url: { type: 'string', description: 'Local POST path. Send the same receipt, workspace and caller headers.' },
                expires: { type: 'integer', format: 'int64', description: 'Unix time in milliseconds' },
              },
            } : { type: 'object' },
          },
          default: {
            description: 'Request failed',
            schema: { type: 'object', properties: { error: { type: 'string' } } },
          },
        },
      },
    };
  }
  return {
    swagger: '2.0',
    info: { title: 'VERITAS local requests', version: '1.0.0' },
    host: '127.0.0.1:7030',
    basePath: prefix.slice(0, -1),
    schemes: ['http'],
    consumes: ['application/json'],
    produces: ['application/json'],
    securityDefinitions: { Caller: { type: 'apiKey', in: 'header', name: 'X-Veritas-Caller' } },
    security: [{ Caller: [] }],
    paths,
  };
}
