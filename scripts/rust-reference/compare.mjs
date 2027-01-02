import { isDeepStrictEqual } from 'node:util';

function keyed(rows, key, label) {
  const result = new Map();
  for (const row of rows) {
    const name = key(row);
    if (!name || result.has(name)) throw Error(`${name || label} duplicate or absent ID`);
    result.set(name, row);
  }
  return result;
}

function compareRows(expected, actual, key, label, compare) {
  const original = keyed(expected, key, label);
  const candidate = keyed(actual, key, label);
  for (const [id, row] of original) {
    if (!candidate.has(id)) throw Error(`${id} missing ${label}`);
    compare(id, row, candidate.get(id));
  }
  for (const id of candidate.keys()) {
    if (!original.has(id)) throw Error(`${id} unexpected ${label}`);
  }
}

function exact(id, a, b) {
  if (!isDeepStrictEqual(a, b)) throw Error(`${id} changed`);
}

export function compareCatalog(expected, actual) {
  exact('reference revision', expected.revision, actual.revision);
  exact('workstream routes', expected.routes, actual.routes);
  compareRows(expected.rules, actual.rules, row => row[0], 'criterion', exact);
  compareRows(expected.entries, actual.entries, row => row.source, 'source', (id, a, b) => {
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)]))
      exact(`${id}/${field}`, a[field], b[field]);
  });
}

const traceID = row => `${row.source}/${row.surface}/${row.scenario}`;

// The capture adapters select public fields at the observation boundary.
// Never scrub arbitrary values during comparison or print private responses.
export function validateTraces(traces, catalog) {
  const sources = new Set(catalog.entries.map(r => r.source));
  const rows = keyed(traces, traceID, 'trace');
  if (!rows.size) throw Error('No traces captured');
  for (const [id, row] of rows) {
    if (!sources.has(row.source) || !row.surface || !row.scenario ||
        !Array.isArray(row.events) || !row.events.length) throw Error(`${id} invalid trace`);
    for (const [index, event] of row.events.entries()) {
      if (!(Number.isInteger(event.status) || (typeof event.status === 'string' && event.status)))
        throw Error(`${id}/event:${index} missing status`);
    }
    const json = JSON.stringify(row);
    if (/(?:\/Users\/|\/private\/var\/|\/tmp\/|Bearer [^\s"]+|"(?:password|authorization|cookie|token|secret|recoveryKey|sessionKey|apiKey)"\s*:)/i.test(json))
      throw Error(`${id} unsafe evidence field`);
    exact(`${id} JSON round trip`, row, JSON.parse(json));
  }
}

export function compareTraces(expected, actual) {
  compareRows(expected, actual, traceID, 'trace', (id, a, b) => {
    exact(`${id} event count`, a.events.length, b.events.length);
    for (const [index, event] of a.events.entries()) {
      const at = `${id}/event:${index}`;
      exact(at + '/status', event.status, b.events[index].status);
      exact(at, event, b.events[index]);
    }
    exact(id, a, b);
  });
}
