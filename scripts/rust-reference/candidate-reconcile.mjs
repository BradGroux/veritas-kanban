// Operator commands, from the checkout:
//   node scripts/rust-reference/candidate-reconcile.mjs inventory
//   node scripts/rust-reference/candidate-reconcile.mjs capture-invitation REV /absolute/vk /private/receipt.json
//   node scripts/rust-reference/candidate-reconcile.mjs capture-board REV /absolute/vk /private/receipt.json
//   node scripts/rust-reference/candidate-reconcile.mjs capture-mac REV /absolute/vk /private/receipt.json /absolute/debug/VeritasMac /absolute/Personal.html
//   node scripts/rust-reference/candidate-reconcile.mjs verify REV /absolute/vk [--mac /absolute/debug/VeritasMac /absolute/Personal.html] /private/receipt.json ...
// Use prebuilt artifacts from the declared candidate revision. Digests bind
// receipts to those exact bytes. They cannot prove the build's source revision.
// Verify exits nonzero until every frozen trace has a matching native projection.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeContract } from './candidate-contract.mjs';
import { candidateChecks } from './candidate-checks.mjs';
import { compareTraces, validateTraces } from './compare.mjs';

const root = new URL('../../', import.meta.url);
const reference = 'docs/v7/rust/reference/';
const macProducer = 'scripts/rust-reference/candidate-mac.mjs';
const captures = new Map([
  ['capture-pi', {
    path: 'scripts/rust-reference/candidate-provider-pi.mjs',
    run: async binary => (await import('./candidate-provider-pi.mjs')).capturePiContracts(binary, process.env.VERITAS_FIXTURE_RUSTC),
  }],
  ['capture-terminal', {
    path: 'scripts/rust-reference/candidate-provider-rex.mjs',
    run: async binary => {
      const rex = await import('./candidate-provider-rex.mjs');
      const row = await rex.captureRexReconnect(binary);
      row.events.push(...(await rex.captureRexQueueScope(binary)).events);
      return [row];
    },
  }],
  ...['reservation', 'workers', 'rex'].map(group => ['capture-' + group, {
    path: 'scripts/rust-reference/candidate-domain.mjs',
    run: async (binary, _, revision) => {
      const rows = (await import('./candidate-domain.mjs')).captureDomain(group, revision);
      if (group === 'rex') {
        const { captureRexStatusScope } = await import('./candidate-provider-rex.mjs');
        const { frames } = await captureRexStatusScope(binary);
        const expected = structuredClone(rows[0].events);
        expected.at(-1).operation = 'disconnect';
        assert.deepEqual(frames, expected);
      }
      return rows;
    },
  }]),
  ['capture-coding', {
    path: 'scripts/rust-reference/candidate-provider-coding.mjs',
    run: async binary => (await import('./candidate-provider-coding.mjs')).captureCoding(binary),
  }],
  ...['recovery', 'dispatcher', 'workflow', 'team', 'webhook', 'cli', 'caller', 'automation']
    .map(group => ['capture-' + group, {
      path: 'scripts/rust-reference/candidate-server.mjs',
      run: async (binary) => (await import('./candidate-server.mjs')).captureServer(binary, [group]),
    }]),
  ['capture-invitation', {
    path: 'scripts/rust-reference/candidate-invitation.mjs',
    run: async (binary) => [await (await import('./candidate-invitation.mjs')).captureInvitation(binary)],
  }],
  ['capture-mac', {
    path: macProducer,
    run: async (binary, artifacts) => (await import('./candidate-mac.mjs')).captureMac(binary, artifacts),
  }],
  ['capture-products', {
    path: 'scripts/rust-reference/candidate-products.mjs',
    run: async (binary) => (await import('./candidate-products.mjs')).captureProducts(binary),
  }],
  ['capture-browser', {
    path: 'scripts/rust-reference/candidate-browser.mjs',
    run: async (binary) => (await import('./candidate-browser.mjs')).captureBrowser(binary),
  }],
  ['capture-board', {
    path: 'scripts/rust-reference/candidate-board.mjs',
    run: async (binary) => (await import('./candidate-board.mjs')).captureBoard(binary),
  }],
]);
const comparator = 'scripts/rust-reference/compare.mjs';
const hash = (raw) => createHash('sha256').update(raw).digest('hex');
const digest = (value) => hash(JSON.stringify(value));
const id = (row) => [row.source, row.surface, row.scenario].join('/');
const readSource = (file) => readFileSync(new URL(file, root));

function identity(revision, binarySha256, mac) {
  assert.ok(/^[a-f0-9]{40}$/.test(revision), 'Choose the full candidate commit SHA');
  assert.ok(/^[a-f0-9]{64}$/.test(binarySha256), 'Choose the candidate executable digest');
  if (mac) {
    assert.ok([mac.debugBinarySha256, mac.personalAssetSha256].every(value => /^[a-f0-9]{64}$/.test(value)),
      'Mac fixture requires executable and HTML digests');
  }
  return { revision, binarySha256, ...(mac && { mac: {
    debugBinarySha256: mac.debugBinarySha256, personalAssetSha256: mac.personalAssetSha256,
  } }) };
}

function scenarioMap(rows, label) {
  const map = new Map();
  for (const row of rows) {
    const name = id(row);
    assert.ok(!map.has(name), 'Duplicate ' + label + ': ' + name);
    map.set(name, row);
  }
  return map;
}

export function candidatePlan(catalogBytes, traceBytes, checks = candidateChecks, read = readSource) {
  const catalog = JSON.parse(catalogBytes);
  const frozen = JSON.parse(traceBytes);
  validateTraces(frozen, catalog);
  const known = scenarioMap(frozen, 'frozen scenario');
  for (const key of Object.keys(checks)) assert.ok(known.has(key), 'Unexpected mapping: ' + key);

  const files = new Map();
  function source(path) {
    assert.ok(/^(?:[\w.-]+\/)*[\w.-]+$/.test(path) && !path.split('/').some((p) => p === '..' || p === '.'),
      'Invalid candidate source path');
    if (!files.has(path)) files.set(path, { path, sha256: hash(read(path)) });
    return files.get(path);
  }
  const scenarios = frozen.map((trace) => {
    const key = id(trace);
    const mapping = checks[key];
    const { expected, reason } = nativeContract(trace);
    assert.ok(mapping, key + ' missing candidate mapping');
    assert.ok(Array.isArray(mapping.checks) && mapping.checks.length > 0, key + ' missing explanatory check');
    assert.ok(Boolean(mapping.producer) !== Boolean(mapping.remaining), key + ' requires a projector or a concrete gap');
    assert.ok(!mapping.producer || !mapping.prerequisiteOnly, key + ' has inconsistent runner scope');
    return {
      id: key, source: trace.source, surface: trace.surface, scenario: trace.scenario,
      events: trace.events.length, nativeEvents: expected.events.length,
      frozenTraceSha256: digest(trace), nativeTraceSha256: digest(expected),
      ...(reason ? { nativeDifference: reason } : {}),
      coverage: mapping.producer ? 'projector' : mapping.prerequisiteOnly ? 'prerequisite-only' : 'related-checks',
      checks: mapping.checks.map(([file, claim]) => {
        assert.ok(typeof claim === 'string' && claim.trim(), key + ' missing check claim');
        return { ...source(file), claim };
      }),
      ...(mapping.producer ? { producer: source(mapping.producer) } : { remaining: mapping.remaining }),
    };
  });
  const plan = {
    version: 1, referenceRevision: catalog.revision,
    catalogSha256: hash(catalogBytes), tracesSha256: hash(traceBytes),
    comparator: source(comparator),
    contract: source('scripts/rust-reference/candidate-contract.mjs'),
    mappings: source('scripts/rust-reference/candidate-checks.mjs'),
    verifier: source('scripts/rust-reference/candidate-reconcile.mjs'),
    workspaceFixture: source('scripts/rust-reference/identity-support.mjs'),
    macMetadata: source('mac/Info.plist'),
    liveFixture: source('scripts/rust-reference/live-support.mjs'),
    scenarios,
  };
  return { ...plan, planSha256: digest(plan) };
}

export function candidateReceipt(plan, candidate, producerPath, traces) {
  const producer = plan.scenarios.find((scenario) => scenario.producer?.path === producerPath)?.producer;
  assert.ok(producer, 'Unregistered candidate projector');
  return {
    version: 1, engine: 'native', planSha256: plan.planSha256,
    candidate: identity(candidate.revision, candidate.binarySha256, candidate.mac), producer, traces,
  };
}

export function reviewCandidate(plan, catalogBytes, traceBytes, candidate, receipts) {
  const { planSha256, ...binding } = plan;
  assert.ok(planSha256 === digest(binding), 'Candidate plan digest changed');
  assert.equal(plan.catalogSha256, hash(catalogBytes), 'Frozen catalog changed');
  assert.equal(plan.tracesSha256, hash(traceBytes), 'Frozen traces changed');
  const catalog = JSON.parse(catalogBytes);
  const frozen = scenarioMap(JSON.parse(traceBytes), 'frozen scenario');
  const identityExpected = identity(candidate.revision, candidate.binarySha256, candidate.mac);
  const registered = new Map();
  for (const scenario of plan.scenarios) {
    const key = id(scenario);
    assert.ok(frozen.has(key) && scenario.id === key, 'Unexpected candidate plan entry');
    assert.ok(!registered.has(key), key + ' duplicate candidate plan entry');
    assert.ok(scenario.frozenTraceSha256 === digest(frozen.get(key)), key + ' changed frozen trace');
    const { expected, reason } = nativeContract(frozen.get(key));
    assert.equal(scenario.nativeTraceSha256, digest(expected), key + ' changed native expectations');
    assert.equal(scenario.nativeDifference, reason, key + ' changed native difference');
    registered.set(key, scenario);
  }
  for (const key of frozen.keys()) assert.ok(registered.has(key), key + ' missing from candidate plan');
  const observed = new Set();
  for (const receipt of receipts) {
    assert.ok(receipt?.version === 1 && receipt.engine === 'native', 'A native candidate trace receipt is required');
    assert.ok(receipt.planSha256 === plan.planSha256, 'Stale candidate trace plan');
    assert.ok(receipt.candidate?.revision === identityExpected.revision &&
      receipt.candidate?.binarySha256 === identityExpected.binarySha256, 'Receipt belongs to a different candidate');
    if (receipt.producer?.path === macProducer) {
      assert.ok(identityExpected.mac && receipt.candidate.mac?.debugBinarySha256 === identityExpected.mac.debugBinarySha256 &&
        receipt.candidate.mac?.personalAssetSha256 === identityExpected.mac.personalAssetSha256,
        'Receipt belongs to a different Mac fixture');
    } else {
      assert.ok(!receipt.candidate.mac, 'Unexpected Mac fixture identity');
    }
    assert.ok(Array.isArray(receipt.traces) && receipt.traces.length, 'Receipt has no observed candidate traces');
    for (const trace of receipt.traces) {
      const key = id(trace);
      const scenario = registered.get(key);
      assert.ok(scenario, 'Unexpected candidate scenario');
      assert.ok(!observed.has(key), key + ' duplicate candidate evidence');
      assert.ok(scenario.producer && receipt.producer?.path === scenario.producer.path &&
        receipt.producer?.sha256 === scenario.producer.sha256, key + ' missing registered candidate projector');
      validateTraces([trace], catalog);
      compareTraces([nativeContract(frozen.get(key)).expected], [trace]);
      observed.add(key);
    }
  }

  const results = plan.scenarios.map((scenario) => ({
    ...scenario,
    result: observed.has(scenario.id)
      ? (scenario.nativeDifference ? 'native-contract' : 'matched')
      : (scenario.producer ? 'missing-receipt' : 'missing-projector'),
  }));
  return {
    version: 1, planSha256: plan.planSha256, candidate: identityExpected,
    expected: results.length, matched: results.filter(row => row.result === 'matched').length,
    nativeContracts: results.filter(row => row.result === 'native-contract').length,
    complete: observed.size === results.length,
    scenarios: results,
  };
}

async function main(args) {
  const [action, revision, binary, ...inputs] = args;
  const catalog = readSource(reference + 'catalog.json');
  const traces = readSource(reference + 'traces.json');
  const plan = candidatePlan(catalog, traces);
  if (action === 'check-bundle') {
    const bundle = JSON.parse(readFileSync(0, 'utf8'));
    assert.equal(bundle.candidate.revision, revision);
    assert.equal(bundle.candidate.binarySha256, binary);
    assert.equal(bundle.candidate.mac.debugBinarySha256, inputs[0]);
    assert.equal(bundle.candidate.mac.personalAssetSha256, inputs[1]);
    const evidence = reviewCandidate(plan, catalog, traces, bundle.candidate, bundle.receipts);
    assert.ok(evidence.complete);
    return;
  }
  if (action === 'inventory' && args.length === 1) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  const capture = captures.get(action);
  assert.ok((capture || ['verify', 'bundle'].includes(action)) && binary && isAbsolute(binary), 'Choose a capture or verify action and an absolute executable path');
  let mac, receiptPaths = inputs;
  if (action === 'capture-mac' || (['verify', 'bundle'].includes(action) && inputs[0] === '--mac')) {
    const { macArtifacts } = await import('./candidate-mac.mjs');
    mac = await macArtifacts(inputs[1], inputs[2]);
    receiptPaths = inputs.slice(3);
  }
  const candidate = identity(revision, hash(readFileSync(binary)), mac?.digests);
  if (capture) {
    assert.ok(inputs.length === (mac ? 3 : 1) && isAbsolute(inputs[0]), 'Choose a new absolute receipt path');
    const receipt = candidateReceipt(plan, candidate, capture.path, await capture.run(binary, mac, revision));
    assert.ok(hash(readFileSync(binary)) === candidate.binarySha256, 'Candidate executable changed during capture');
    reviewCandidate(plan, catalog, traces, candidate, [receipt]);
    writeFileSync(inputs[0], JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return;
  }
  const receipts = receiptPaths.map((path) => JSON.parse(readFileSync(path)));
  const result = reviewCandidate(plan, catalog, traces, candidate, receipts);
  if (action === 'bundle') {
    assert.ok(result.complete);
    console.log(JSON.stringify({ candidate, receipts }));
    return;
  }
  console.log(JSON.stringify(result, null, 2));
  if (!result.complete) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    // Never echo raw receipt bodies, paths, or assertion value diffs.
    const diagnostic = error.message.match(/^issue:\d+\/[\w-]+\/[\w-]+(?:\/event:\d+(?:\/status)?)?(?: changed| event count changed| missing status| unsafe evidence field| duplicate candidate evidence| missing registered candidate projector)$/)?.[0];
    console.error(diagnostic ?? 'Candidate trace evidence could not be read or compared. Check the plan, executable and receipt bindings.');
    process.exitCode = 1;
  }
}
