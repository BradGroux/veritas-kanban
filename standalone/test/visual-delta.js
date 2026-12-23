import { crc32, deflateSync, inflateSync } from 'node:zlib';

// Compare the two renderings in small tiles. Only tiles where they differ
// contribute to the baseline. Count a changed tile at its FULL area, even
// for a single antialiased pixel. This is stricter than the raw pixel limit.
const tileSize = (width) => (width <= 768 ? 4 : 8);
export function delta(web, ref) {
  if (web.width !== ref.width) throw Error('Screenshot widths differ');
  const width = web.width,
    height = Math.max(web.height, ref.height);
  const edge = tileSize(width);
  const cols = Math.ceil(width / edge);
  const bytes = Buffer.alloc(cols * Math.ceil(height / edge) * 4);
  const pair = Buffer.alloc(edge * edge * 8);
  for (let top = 0; top < height; top += edge) {
    for (let left = 0; left < width; left += edge) {
      let n = 0,
        changed = false;
      for (let y = top; y < Math.min(height, top + edge); y++) {
        for (let x = left; x < Math.min(width, left + edge); x++) {
          const i = 4 * (y * width + x);
          const a = y < web.height ? web.data.readUInt32LE(i) : 0;
          const b = y < ref.height ? ref.data.readUInt32LE(i) : 0;
          if (a !== b) changed = true;
          pair.writeUInt32LE(a, n);
          pair.writeUInt32LE(b, n + 4);
          n += 8;
        }
      }
      if (changed)
        bytes.writeUInt32LE(
          crc32(pair.subarray(0, n)) || 1,
          4 * ((top / edge) * cols + left / edge)
        );
    }
  }
  return bytes;
}

export function encode(web, ref) {
  return [
    web.width,
    web.height,
    ref.height,
    deflateSync(delta(web, ref), { level: 9 }).toString('base64'),
  ];
}
export function residual(web, ref, record) {
  const [width, wh, rh, compressed] = record;
  if (web.width !== width || web.height !== wh || ref.height !== rh) return Infinity;
  const edge = tileSize(width);
  const current = delta(web, ref);
  const expected = inflateSync(Buffer.from(compressed, 'base64'), {
    maxOutputLength: current.length,
  });
  if (current.length !== expected.length) throw Error('Truncated visual delta');
  let pixels = 0;
  for (let i = 0; i < current.length; i += 4)
    if (current.readUInt32LE(i) !== expected.readUInt32LE(i)) pixels += edge * edge;
  return pixels;
}
