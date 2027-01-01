import { briefFields } from './connection-brief.js';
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
  testReceipt: ['Check a paused workflow or task count connection', base],
  discover: ['Read granted access', base],
  'project.summary': ['Read project task counts', proposal.extend({
    fields: z.strictObject({ revision: z.string().regex(/^(0|[1-9]\d*)$/) }),
  })],
  'task.create': ['Propose a task', proposal.extend({ fields: createFields })],
  'task.update': ['Propose a task edit', proposal.extend({ fields: changes })],
  'prd.generate': ['Draft product requirements for owner review', proposal.extend({ fields: requirements })],
  'brief.review': ['Check a brief after owner approval', proposal.extend({ fields: briefFields })],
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
// Give flow editors named outputs. A receipt represents the request, not an agent run.
function responseSchemas() {
  const text = { type: 'string' };
  const number = { type: 'integer', format: 'int64' };
  const list = { type: 'array', items: text };
  const object = (properties, required = Object.keys(properties)) =>
    ({ type: 'object', required, properties, additionalProperties: false });
  const cursor = text;
  const receiptRef = { $ref: '#/definitions/Receipt' };
  const fileRef = { $ref: '#/definitions/SharedFile' };
  const definitions = {
    Receipt: object({
      seq: number, id: { ...text, format: 'uuid' }, requestKey: text, edition: text,
      status: { ...text, enum: ['pending approval', 'queued', 'running', 'succeeded', 'failed', 'uncertain', 'cancelled'] },
      created: number, deadline: { ...number, 'x-nullable': true }, cents: number,
      result: { ...text, 'x-nullable': true, description: 'Task reference, brief check summary or approved project counts when available' },
    }),
    SharedFile: object({
      attachment: object({ name: text, bytes: { ...text, format: 'byte', description: 'Base64 file contents' } }),
    }),
  };
  const outputs = {
    testReceipt: object({
      version: { ...number, enum: [1] },
      testReceipt: { ...text, pattern: '^[0-9a-f]{10}$' },
      status: { ...text, enum: ['paused'] },
    }),
    discover: object({
      version: number, grantId: text, expires: number, project: text, revision: number,
      caller: list, subscriber: list, worker: list, reviewer: list, fields: list,
      executor: text, approval: { type: 'boolean' }, pairing: text, cursor,
      workflow: object({ name: text, version: number }),
      source: object({ type: text, map: { type: 'object', additionalProperties: text } }),
    }, ['version', 'grantId', 'expires', 'project', 'caller', 'subscriber', 'worker', 'reviewer', 'fields']),
    decision: object({
      decision: {
        ...object({ choice: { ...text, enum: ['approve', 'reject', 'return'] }, at: number, reason: text }),
        'x-nullable': true,
      },
    }),
    history: object({ receipts: { type: 'array', items: receiptRef } }),
    attachment: fileRef,
    'attachment.download': fileRef,
    'attachment.link': object({
      url: { ...text, description: 'Relative POST path. Use only the final segment as linkId for attachmentDownload.' },
      expires: { ...number, description: 'Unix time in milliseconds' },
    }),
    next: object({
      cursor, body: text, signature: text, more: { type: 'boolean' }, retryAfterMs: number, status: text,
    }, ['cursor']),
    ack: object({ cursor, status: text }),
  };
  return { definitions, outputs, receiptRef };
}
export function definition() {
  const { definitions, outputs, receiptRef } = responseSchemas();
  const paths = {};
  for (const [id, [summary, validator]] of Object.entries(operations)) {
    const schema = z.toJSONSchema(validator, { target: 'openapi-3.0' });
    if (id === 'task.update')
      schema.properties.fields.description = 'Include a title, a description (desc) or both.';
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
            description: outputs[id] ? summary : 'Check receipt status before continuing.',
            ...(validator.shape.fields ? {
              headers: { Link: {
                type: 'string',
                description: 'Monitor this receipt. POST workspace and the receipt id as job with the same caller headers.',
              } },
            } : {}),
            schema: outputs[id] ?? receiptRef,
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
    definitions,
    paths,
  };
}
