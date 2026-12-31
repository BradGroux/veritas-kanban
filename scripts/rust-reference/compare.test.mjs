import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareCatalog, compareTraces, validateTraces } from './compare.mjs';

function frozen(file) {
  return JSON.parse(readFileSync(new URL('../../docs/v7/rust/reference/' + file, import.meta.url)));
}

test('every retained criterion and scope disposition is addressable', () => {
  const register = frozen('catalog.json');
  compareCatalog(register, structuredClone(register));
  const copy = structuredClone(register);
  const [removed] = copy.rules.splice(copy.rules.findIndex(row => row[2] === 'Rescoped'), 1);
  assert.throws(() => compareCatalog(register, copy), { message: removed[0] + ' missing criterion' });
  const changed = structuredClone(register);
  const gate = changed.entries.find(e => e.source === 'issue:2211');
  gate.blockedBy = [];
  assert.throws(() => compareCatalog(register, changed), /issue:2211\/blockedBy changed/);
  const duplicate = structuredClone(register);
  duplicate.rules.push(duplicate.rules[0]);
  assert.throws(() => compareCatalog(register, duplicate), /duplicate/);
});

test('a changed status, missing scenario and reordered events identify the offending source', () => {
  const register = frozen('catalog.json');
  const traces = frozen('traces.json');
  validateTraces(traces, register);
  compareTraces(traces, structuredClone(traces));
  const index = traces.findIndex(row => row.surface === 'websocket' && row.events.length >= 2);
  assert.ok(index >= 0);
  const altered = structuredClone(traces);
  const row = altered[index];
  const id = [row.source, row.surface, row.scenario].join('/');
  const identifies = e => e.message.startsWith(id + '/event:0');
  [row.events[0], row.events[1]] = [row.events[1], row.events[0]];
  assert.throws(() => compareTraces(traces, altered), identifies);
  row.events = structuredClone(traces[index].events);
  row.events[0].status = 599;
  assert.throws(() => compareTraces(traces, altered), { message: id + '/event:0/status changed' });
  altered.splice(index, 1);
  assert.throws(() => compareTraces(traces, altered), { message: id + ' missing trace' });
});

test('reject private material and invalid evidence before saving a trace', () => {
  const source = 'issue:1908';
  const catalog = { entries: [{ source }] };
  const trace = events => validateTraces([{ source, surface: 'http', scenario: 'edit', events }], catalog);
  assert.throws(() => trace([{ status: 200, token: 'fictional' }]), /unsafe evidence/);
  assert.throws(() => trace([{ status: 200, file: '/Users/fictional' }]), /unsafe evidence/);
  assert.throws(() => trace([{ status: 200, result: undefined }]), /JSON round trip/);
  assert.throws(() => trace([{}]), /missing status/);
});
