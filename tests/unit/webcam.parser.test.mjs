import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPartParser} from '../../remote/webcam.mjs';
test('parses mpjpeg parts split across arbitrary chunks', () => {
  const enc = new TextEncoder();
  const jpg = (n) => Uint8Array.from([0xff, 0xd8, n, 0x0d, 0x0a, 0x0d, 0x0a, 0xff, 0xd9]);
  const parts = [jpg(1), jpg(2), jpg(3)];
  const stream = [];
  for (const p of parts) stream.push(...enc.encode(`--rondoframe\r\nContent-Type: image/jpeg\r\nContent-length: ${p.length}\r\n\r\n`), ...p, ...enc.encode('\r\n'));
  const all = Uint8Array.from(stream);
  for (const size of [1, 3, 7, all.length]) {
    const got = [];
    const push = createPartParser((b) => got.push(b));
    for (let i = 0; i < all.length; i += size) push(all.subarray(i, i + size));
    assert.deepEqual(got.map((b) => [...b]), parts.map((b) => [...b]));
  }
});
