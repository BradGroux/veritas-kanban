// Files outside npm test's *.test.js glob. All execution here is kept separate
// from the differential runner. Commands are shown from standalone/.
export const tools = {
  'accessibility.js': ['candidate-branded', 'node test/accessibility.js', 'Chrome and axe-core; run once against the integrated browser build'],
  'brief-preview.mjs': ['reference-unit', 'node test/brief-preview.mjs --check', 'Reference planning fixture'],
  'capacity.js': ['capacity', 'node test/capacity.js', 'RS20 host and qualified load budget; --fixture-check is only a smoke check'],
  'connection-capacity.js': ['capacity', 'node test/connection-capacity.js RATE', 'Reference storage; run separately at RATE 1, 10 and 100'],
  'container.sh': ['package', 'sh test/container.sh', 'Node reference image, isolated Docker context, Compose v2 and jq'],
  'installed-64.js': ['installed-archive', 'node --test test/installed-64.js', 'Actual 6.4.0 Mac application or VERITAS_TEST_64_IMAGE digest; TEST_WEBKIT is optional'],
  'library-acceptance.js': ['candidate-branded', 'node test/library-acceptance.js', 'Chrome and Playwright WebKit at 320 and 1440px; LIBRARY_BROWSER=Chrome or WebKit selects one engine'],
  'live-chat-coding.js': ['live-provider', 'VERITAS_LIVE_CHAT_CODING=1 node test/live-chat-coding.js', 'Explicit operator approval and supported local coding client with authorized provider account'],
  'native-capacity.js': ['capacity', 'VERITAS_TEST_NATIVE=/absolute/path/to/vk node test/native-capacity.js', 'RS20 native executable and matched load budget'],
  'pi-offline.js': ['installed-provider', 'TEST_PI=/absolute/path/to/pi node --test test/pi-offline.js', 'Trusted matching installed Pi; no real login'],
  'pilot.js': ['evidence-tool', 'node test/pilot.js WALKTHROUGH_DIR', 'Matching walkthrough transcripts'],
  'planning-capacity.js': ['capacity', 'node test/planning-capacity.js', 'RS20; set VERITAS_TEST_NATIVE for the candidate only where supported'],
  'planning-trial.mjs': ['operator-evidence', 'node test/planning-trial.mjs --verify-guide', 'Protected trial instructions and matching scenario selection'],
  'qualification.js': ['evidence-tool', 'node test/qualification.js OUT RECORD...', 'Candidate observations in private files'],
  'queue-upgrade.mjs': ['reference-upgrade', 'node test/queue-upgrade.mjs', 'Historical reference checkout and dedicated data'],
  'recovery-capacity.js': ['capacity', 'node test/recovery-capacity.js', '60,000 reference receipts and separate recovery storage'],
  'rehearse-64.js': ['reference-upgrade', 'node test/rehearse-64.js', '6.4.0 tag and fictional SQLite fixture'],
  'rex-live.mjs': ['installed-provider', 'TEST_REX=/absolute/path/to/rex node test/rex-live.mjs', 'Trusted installed Rex, disposable local viewer and explicit operator review'],
  'skill-trial.js': ['operator-evidence', 'node test/skill-trial.js compare NEW_REPORT LEFT_JSON RIGHT_JSON', 'Approved offline skill trial branches and fixtures'],
  'upgrade-rehearsal.mjs': ['reference-upgrade', 'node test/upgrade-rehearsal.mjs', 'Build 11 revision b451d302 and isolated browser, reference storage'],
  'visual-record.js': ['evidence-tool', 'node test/visual-record.js CAPTURE_DIR', 'Prepared candidate screenshots'],
  'visual.js': ['candidate-branded', 'node test/visual.js', 'Chrome and the exact candidate browser assets'],
  'zoom.js': ['candidate-branded', 'node test/zoom.js', 'Chrome and the exact candidate browser assets'],
};

export const helpers = new Set([
  'browser-fixture.js', 'first-failure.js', 'google-chat-transport.js', 'local-caller.js',
  'offline-host.py', 'offline_tasks.py', 'owner-actions.js', 'pi-apple.swift', 'review-writers.js',
  'rex-browser.js', 'round-client.js', 'screens.js', 'support.js', 'trial-stop.js',
  'visual-clock.cjs', 'visual-delta.js', 'visual-records.json', 'visual-review.js',
]);
