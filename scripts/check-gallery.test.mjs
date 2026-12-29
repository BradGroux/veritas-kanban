import test from 'node:test';
import assert from 'node:assert/strict';
import { cases, webCases } from '../standalone/test/screens.js';
import { reviewReason } from '../standalone/test/visual-review.js';
import { checkGallery } from './check-gallery.mjs';

function reports() {
  const visual = { report: [], errors: [] };
  const accessibility = { results: [], errors: [] };
  const zoom = { results: [], errors: [] };
  for (const width of [320, 390, 640, 768, 1001, 1040, 1280, 1440, 1710]) {
    for (const dark of [false, true]) {
      for (const name of Object.keys(cases))
        visual.report.push({
          name: [width, dark ? 'dark' : 'light', name].join('-'),
          failed: false,
          pixels: 0,
          residualPixels: 0,
          height: 940,
          route: name,
          reviewed: !!reviewReason(name, Number(width)),
          review: reviewReason(name, Number(width)),
        });
      if ([1001, 1280, 1710].includes(width)) continue;
      const gates = [320, 1440].includes(width) ? ['setup', 'login', 'join', 'recover'] : [];
      for (const name of [...Object.keys(webCases), ...gates]) {
        const base = { width, dark, name, overflow: 0 };
        accessibility.results.push({ ...base, issues: [], followUp: [] });
        if (!gates.includes(name))
          zoom.results.push({
            ...base,
            scale: [width, 480, 2, 1],
            clipped: [],
            focusIssues: [],
            edgeHighlights: [],
            overlaps: [],
          });
      }
    }
  }
  return { visual, accessibility, zoom };
}

test('gallery requires each screen, width and theme once in every report', () => {
  const data = reports();
  const run = () =>
    checkGallery(
      (name) => data[name],
      () => {}
    );
  assert.equal(run().size, 56);
  for (const rows of [data.visual.report, data.accessibility.results, data.zoom.results]) {
    const last = rows.pop();
    assert.throws(run);
    rows.push(rows[0]);
    assert.throws(run);
    rows[rows.length - 1] = last;
  }
  data.zoom.results[0].focusIssues.push('lost');
  assert.throws(run);
  data.zoom.results[0].focusIssues.pop();
  data.zoom.results[0].overlaps.push("covered");
  assert.throws(run);
  data.zoom.results[0].overlaps.pop();
  data.accessibility.results[0].followUp.push({ manual: true });
  assert.throws(run);
  data.accessibility.results[0].followUp.pop();
  data.visual.report[0].residualPixels = 10000;
  assert.throws(run);
});
