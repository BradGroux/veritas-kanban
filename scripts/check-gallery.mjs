import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cases, webCases } from '../standalone/test/screens.js';
import { reviewReason } from '../standalone/test/visual-review.js';

const widths = [320, 390, 640, 768, 1040, 1440];
const themes = ['light', 'dark'];
const entryPoints = ['setup', 'login', 'join', 'recover'];
const key = (w, theme, name) => [w, theme, name].join('-');
function matrix(names, sizes) {
  return sizes.flatMap((w) => themes.flatMap((theme) => names.map((name) => key(w, theme, name))));
}
export function checkGallery(read, image) {
  const screens = Object.keys(webCases);
  const comparison = Object.keys(cases);
  assert.equal(comparison.length, 56);
  assert.equal(screens.length, 92);
  const expected = new Set(matrix(comparison, [...widths, 1001, 1280, 1710]));
  const visual = read('visual');
  assert.equal(visual.errors.length, 0);
  const routes = new Map();
  for (const row of visual.report) {
    assert.ok(expected.delete(row.name), 'Unexpected or duplicate ' + row.name);
    const [width, , name] = row.name.split('-');
    assert.equal(row.failed, false, row.name);
    assert.ok(Number.isSafeInteger(row.pixels) && row.pixels >= 0, row.name);
    assert.ok(
      Number.isSafeInteger(row.residualPixels) &&
        row.residualPixels >= 0 &&
        row.residualPixels <= Number(width) * row.height * 0.0005,
      row.name
    );
    assert.equal(row.reviewed, Boolean(reviewReason(name, Number(width))), row.name);
    if (row.reviewed) assert.equal(row.review, reviewReason(name, Number(width)), row.name);
    else assert.equal(row.residualPixels, row.pixels, row.name);
    assert.ok(row.route?.trim(), row.name);
    if (routes.has(name)) assert.equal(routes.get(name), row.route, row.name);
    routes.set(name, row.route);
    image(row.name + '.png');
    if (row.pixels) image(row.name + '-prototype.png');
  }
  assert.deepEqual([...expected], []);
  for (const report of ['accessibility', 'zoom']) {
    const { results, errors } = read(report);
    assert.deepEqual(errors, []);
    const required = new Set(matrix(screens, widths));
    if (report === 'accessibility')
      for (const id of matrix(entryPoints, [320, 1440])) required.add(id);
    for (const row of results) {
      assert.equal(typeof row.dark, 'boolean');
      const id = key(row.width, themes[Number(row.dark)], row.name);
      assert.ok(required.delete(id), report + ' unexpected or duplicate ' + id);
      assert.equal(row.overflow, 0, id);
      if (report === 'accessibility') {
        assert.deepEqual(row.issues, [], id);
        assert.ok(
          row.followUp.every((f) => !f.failed && !f.manual),
          id
        );
      } else {
        assert.equal(row.scale[0], row.width, id);
        assert.equal(row.scale[2], 2, id);
        for (const field of ['clipped', 'focusIssues', 'edgeHighlights', 'overlaps'])
          assert.deepEqual(row[field], [], id);
      }
    }
    assert.deepEqual([...required], []);
  }
  return routes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] || 'standalone/artifacts';
  const routes = checkGallery(
    (name) => JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8')),
    (name) => assert.ok(statSync(join(dir, name)).size > 0, name)
  );
  console.log(
    'Verified',
    routes.size,
    'routes, 1008 comparisons, 1120 accessibility and 1104 zoom checks.'
  );
}
