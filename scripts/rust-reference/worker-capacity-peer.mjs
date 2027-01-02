// Comparable stdio process for the standalone built-in checklist adapter.
import { readFileSync } from 'node:fs';
import { localWorker } from '../../standalone/worker-adapter.js';

const { command, attempt, input } = JSON.parse(readFileSync(0, 'utf8'));
if (command !== 'execute') throw Error('Expected a checklist execution packet.');
const result = await localWorker.execute({ attempt, input }, new AbortController().signal);
process.stdout.write(JSON.stringify(result) + '\n');
