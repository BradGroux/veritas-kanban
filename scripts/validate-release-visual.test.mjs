import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { encode, residual } from '../standalone/test/visual-delta.js';
import { reasons, reviewReason } from '../standalone/test/visual-review.js';
import { cases } from '../standalone/test/screens.js';

test('every changed screen has exactly one map per release viewport and appearance', () => {
  const maps = JSON.parse(
    readFileSync(new URL('../standalone/test/visual-records.json', import.meta.url))
  );
  assert.equal(Object.keys(cases).length, 56);
  assert.equal(Object.keys(reasons).length, 36);
  assert.equal(Object.keys(maps).length, 848);
  for (const key of Object.keys(cases)) {
    for (const width of [320, 390, 640, 768, 1001, 1040, 1280, 1440, 1710]) {
      if (!reviewReason(key, width)) continue;
      for (const mode of ['light', 'dark']) {
        const id = [width, mode, key].join('-');
        const [w, h, rh, zip] = maps[id];
        assert.equal(w, width);
        const edge = w <= 768 ? 4 : 8;
        const size = 4 * Math.ceil(w / edge) * Math.ceil(Math.max(h, rh) / edge);
        const decoded = inflateSync(Buffer.from(zip, 'base64'), { maxOutputLength: size });
        assert.equal(decoded.length, size);
        assert.ok(decoded.some(Boolean));
        delete maps[id];
      }
    }
  }
  assert.deepEqual(maps, {});
});

test('changing a reviewed feature, reverting it or breaking an unchanged region fails', () => {
  for (const width of [320, 1001]) {
    const frame = () => ({ width, height: 100, data: Buffer.alloc(width * 100 * 4, 255) });
    const ref = frame(),
      web = frame();
    web.data.fill(40, 0, width * 4);
    const record = encode(web, ref);
    assert.equal(residual(web, ref, record), 0);
    const limit = width * 100 * 0.0005;
    assert.ok(residual(ref, ref, record) > limit);
    web.data.fill(90, 0, width * 4);
    assert.ok(residual(web, ref, record) > limit);
    web.data.fill(40, 0, width * 4);
    web.data.fill(40, 99 * width * 4);
    assert.ok(residual(web, ref, record) > limit);
    assert.equal(residual({ ...web, height: 99 }, ref, record), Infinity);
    assert.throws(() => residual(web, ref, [width, 100, 100, 'bad']));
  }
});
