// Run from any directory. System file and directory selectors remain available.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

for (const [folder, extension, forbidden] of [
  ['../Sources/', '.swift', /\b(?:NSAlert|NSPanel|runModal|confirmationDialog)\b|\.(?:alert|sheet|popover|popUp)\s*[({]/],
  ['../../standalone/public/', '.js', /\b(?:showModal|confirm|prompt|alert)\s*\(/],
]) {
  const root = new URL(folder, import.meta.url);
  for (const file of readdirSync(root, { recursive: true })) {
    if (!file.endsWith(extension)) continue;
    const source = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(source, forbidden, 'Use a workspace page or inspector in ' + file);
  }
}
console.log('No application-owned modal prompt calls found.');
