// Offline tool. Writes a proposal to stdout only. Review the original pair
// and the independent replay before committing a changed record.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { encode } from './visual-delta.js';
import { reviewReason } from './visual-review.js';
const folder = process.argv[2];
const read = (file) => readFileSync(join(folder, file));
const { report } = JSON.parse(read('visual.json'));
const records = {};
for (const { name, pixels } of report) {
  const [width, , key] = name.split('-');
  if (!reviewReason(key, Number(width))) continue;
  if (!pixels || records[name]) throw Error('Unexpected pair ' + name);
  const load = (suffix) => PNG.sync.read(read(name + suffix + '.png'));
  records[name] = encode(load(''), load('-prototype'));
}
console.log(JSON.stringify(records, null, 1));
