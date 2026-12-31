// RS15 implementation/evidence map. This checks scope and fixture identity only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { criteria, selections, commands } from './assisted-work-scenarios.mjs';
import { inventory } from './client-cases.mjs';

const workstreams = readFileSync(new URL('../../docs/v7/workstream-criteria.json', import.meta.url));
const release = JSON.parse(readFileSync(new URL('../../docs/v7/rust/release/register.json', import.meta.url)));
const sha256 = input => createHash('sha256').update(input).digest('hex');
assert.equal(sha256(workstreams), release.files['workstream-criteria.json'], 'Frozen workstream bytes changed');

const [provided] = process.argv.slice(2);
assert.ok(process.argv.length <= 3, 'Usage: node scripts/rust-reference/assisted-work.mjs [EXACT_RS08_INVENTORY]');
const tests = provided ? JSON.parse(readFileSync(resolve(provided))) : inventory();
if (provided) {
  const { inventoryId, ...content } = tests;
  assert.equal(sha256(JSON.stringify(content)), inventoryId, 'RS08 inventory fingerprint mismatch');
  for (const [file, fingerprint] of Object.entries(tests.sourceDigests)) {
    const source = readFileSync(new URL(`../../standalone/test/${file}`, import.meta.url));
    assert.equal(sha256(source), fingerprint, `Rebuild the RS08 inventory after changing ${file}`);
  }
}
const frozen = JSON.parse(workstreams);
const guides = frozen.find(row => row.issue === 2449);
const phase = frozen.find(row => row.issue === 2465);
const children = [...guides.children, ...phase.children.filter(row => row.issue >= 2488 && row.issue <= 2496)];
assert.equal(guides.children.length, 14);
assert.equal(children.length, 23);

function criterionId(text) {
  const code = /^\*\*([A-Z]\d{2}-[A-Z0-9])\*\* /.exec(text)?.[1];
  assert.ok(code, `Unknown frozen criterion format: ${text}`);
  return code;
}
const requirements = [
  ...guides.checklist.map((text, i) => ({ issue: 2449, id: `PRD-${i + 1}`, text })),
  ...children.flatMap(row => row.criteria.map(text => ({ issue: row.issue, id: criterionId(text), text }))),
  ...release.rust['2622'].map((text, i) => ({ issue: 2622, id: `RS15.${i + 1}`, text })),
];
assert.equal(requirements.length, 77);
assert.equal(new Set(requirements.map(item => item.id)).size, requirements.length);
assert.deepEqual(Object.keys(criteria).sort(), requirements.map(item => item.id).sort());

const selectionsByName = new Map();
for (const [key, [file, ...selectors]] of Object.entries(selections)) {
  const matches = new Set();
  for (const prefix of selectors) {
    const rows = tests.cases.filter(row =>
      row.file === `standalone/test/${file}.test.js` && (prefix === '*' || row.name.startsWith(prefix)));
    assert.ok(rows.length, `Missing fixture for ${key}: ${file} ${prefix}`);
    for (const row of rows) matches.add(row.id);
  }
  selectionsByName.set(key, [...matches]);
}

const fixtures = {};
const coverage = requirements.map(({ issue, id, text }) => {
  const [aliases, verification] = criteria[id];
  const cases = new Set();
  const checks = new Set();
  for (const alias of aliases.split(' ')) {
    if (Object.hasOwn(commands, alias)) {
      checks.add(alias);
      continue;
    }
    assert.ok(selectionsByName.has(alias), `Unknown fixture group: ${alias}`);
    for (const test of selectionsByName.get(alias)) cases.add(test);
  }
  for (const caseId of cases) {
    const row = tests.cases.find(entry => entry.id === caseId);
    assert.ok(row && !row.skip && !row.todo, `Unavailable fixture cannot satisfy ${id}: ${caseId}`);
    const native = row.nativeEnv === null ? null : {
      argv: ['node', 'scripts/rust-reference/client-cases-run.mjs', '--native', 'ABSOLUTE_VK',
        '--case', row.id, '--output', 'NEW_PRIVATE_RESULT',
        ...(row.profile === 'webkit' ? ['--webkit', 'ABSOLUTE_WEBKIT'] : [])],
      cwd: 'repository root',
    };
    fixtures[caseId] = {
      classification: row.kind,
      prereqs: row.prerequisites,
      reference: { argv: row.argv, env: row.referenceEnv, cwd: 'standalone' },
      native,
    };
  }
  return { issue, id, text, verification, fixtures: [...cases].sort(), checks: [...checks].sort(), result: 'pending' };
});
const usedCommands = new Set(coverage.flatMap(row => row.checks));
assert.deepEqual([...usedCommands].sort(), Object.keys(commands).sort());

console.log(JSON.stringify({
  releaseBaseline: release.referenceRevision,
  rs08Inventory: tests.inventoryId,
  scope: { criteria: requirements.length, pCases: 27, guideMediaCases: 47, rs15Cases: 3, uniqueFixtureCases: Object.keys(fixtures).length },
  status: 'pending integrated candidate observations',
  criteria: coverage,
  fixtures,
  companions: commands,
  unverifiedCoverage: [
    { criteria: ['PRD-3', 'M02-A', 'M02-B', 'M02-C', 'M03-C', 'M04-A', 'M04-B', 'M05-A', 'P06-2', 'P06-3'],
      gap: 'Compare every retained Studio fixture against the configurable native player on the candidate. The local launch and interruption checks cover only the named journeys.' },
    { criteria: ['P04-3'], gap: 'External report delivery is manual. Automatic delivery is outside the qualified local route.' },
    { criteria: ['P08-1', 'P08-2', 'P08-3'], gap: 'Browser controls and permission denial do not qualify live native audio or speech hardware.' },
    { criteria: ['Q01-C'], gap: 'Obtain exact signed direct and Store Mac builds and accessible media evidence before closing the original case.' },
    { criteria: ['P01-3', 'P02-3', 'P06-3', 'RS15.3'],
      gap: 'Run the integrated corruption, refresh, disconnect, revoked-role and restore cases. Each partial fixture supplies only its observed boundary.' },
  ],
}, null, 2));
