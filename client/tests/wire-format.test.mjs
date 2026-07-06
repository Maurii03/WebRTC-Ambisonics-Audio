// client/tests/wire-format.test.mjs
//
// Unit tests for the legacy 9-byte header marshal/parse  --  pure Node, no browser.
//
// Usage:  node client/tests/wire-format.test.mjs

import { HEADER_SIZE, ISREC_BIT, CHIDX_MASK, marshalHeaderInto, marshalPacket, parseHeader } from '../wire-format.js';

let passed = 0, failed = 0;
function assert(cond, label) { if (cond) passed++; else { failed++; console.error(`  FAIL: ${label}`); } }
function assertDeepEqual(a, b, label) {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (ok) passed++; else { failed++; console.error(`  FAIL: ${label}\n    got:      ${JSON.stringify(a)}\n    expected: ${JSON.stringify(b)}`); }
}
function summary() {
  console.log(`\n${passed + failed} tests  |  ${passed} passed  |  ${failed} failed`);
  if (failed) process.exitCode = 1;
}

console.log('wire-format unit tests\n');

// ── Constants ────────────────────────────────────────────────────

assert(HEADER_SIZE === 9, 'HEADER_SIZE = 9');
assert(ISREC_BIT   === 0x80, 'ISREC_BIT = 0x80');
assert(CHIDX_MASK  === 0x0F, 'CHIDX_MASK = 0x0F');

// ── marshalHeaderInto ────────────────────────────────────────────

{
  const buf = new ArrayBuffer(HEADER_SIZE);
  const view = new DataView(buf);
  marshalHeaderInto(view, 0, 3, 42, 1000, false);
  assert(view.getUint8(0) === 3, 'marshalHeaderInto chIdx=3 in byte 0');
  assert(view.getUint32(1, true) === 42, 'marshalHeaderInto seqNum=42 LE');
  assert(view.getUint32(5, true) === 1000, 'marshalHeaderInto frameTs=1000 LE');
  assert((view.getUint8(0) & ISREC_BIT) === 0, 'marshalHeaderInto isRec=false clears 0x80');
}

{
  const buf = new ArrayBuffer(HEADER_SIZE);
  const view = new DataView(buf);
  marshalHeaderInto(view, 0, 15, 0xFFFFFFFF, 0, true);
  assert(view.getUint8(0) === (ISREC_BIT | 15), 'marshalHeaderInto chIdx=15 + isRec sets 0x8F');
  assert(view.getUint32(1, true) === 0xFFFFFFFF, 'marshalHeaderInto max seqNum wraps');
  assert(view.getUint32(5, true) === 0, 'marshalHeaderInto frameTs=0');
}

{
  const offset = marshalHeaderInto(new DataView(new ArrayBuffer(HEADER_SIZE + 10)), 5, 0, 1, 2, false);
  assert(offset === HEADER_SIZE, 'marshalHeaderInto returns HEADER_SIZE');
}

// ── marshalPacket + parseHeader round trip ───────────────────────

{
  const payload = new Uint8Array([0xAA, 0xBB, 0xCC]);
  const buf = marshalPacket(7, 12345, 67890, true, payload);

  assert(buf.byteLength === HEADER_SIZE + 3, 'marshalPacket total size = header + payload');

  const parsed = parseHeader(buf);
  assert(parsed.chIdx   === 7,     'round-trip chIdx=7');
  assert(parsed.isRec   === true,  'round-trip isRec=true');
  assert(parsed.seqNum  === 12345, 'round-trip seqNum=12345');
  assert(parsed.frameTs === 67890, 'round-trip frameTs=67890');

  // Payload follows the header
  const payloadOut = new Uint8Array(buf, HEADER_SIZE);
  assert(payloadOut[0] === 0xAA && payloadOut[1] === 0xBB && payloadOut[2] === 0xCC,
    'payload preserved through marshalPacket');
}

// ── parseHeader edge cases ──────────────────────────────────────

{
  const buf = new ArrayBuffer(HEADER_SIZE);
  const view = new DataView(buf);
  view.setUint8(0, 0x80); // isRec set, chIdx=0
  const p = parseHeader(buf);
  assert(p.isRec === true, 'parseHeader isRec=true when 0x80 set');
  assert(p.chIdx === 0, 'parseHeader chIdx=0');
}

{
  const buf = new ArrayBuffer(HEADER_SIZE);
  const view = new DataView(buf);
  view.setUint8(0, 0x87); // isRec set, chIdx=7, reserved bits 0x07
  const p = parseHeader(buf);
  assert(p.isRec === true, 'parseHeader isRec with reserved bits');
  assert(p.chIdx === 7, 'parseHeader chIdx mask ignores reserved bits');
}

{
  const buf = new ArrayBuffer(HEADER_SIZE);
  const view = new DataView(buf);
  view.setUint8(0, 0x0F); // chIdx=15 only, no isRec, no reserved
  const p = parseHeader(buf);
  assert(p.chIdx === 15, 'parseHeader chIdx=15 max');
  assert(p.isRec === false, 'parseHeader isRec=false');
}

// ── Cross-language byte compatibility with Go proto_test.go ──────

// Go TestByteLayout (proto_test.go):
//   byte 0 = isRec(0x80) | 3 = 0x83
//   bytes 1-4 = 1 (0x01 0x00 0x00 0x00 LE)
//   bytes 5-8 = 1000 (0xE8 0x03 0x00 0x00 LE)
{
  const buf = new ArrayBuffer(HEADER_SIZE);
  const view = new DataView(buf);
  view.setUint8(0, 0x83);
  view.setUint32(1, 1, true);
  view.setUint32(5, 1000, true);

  const p = parseHeader(buf);
  assert(p.chIdx   === 3,    'Go-compat: chIdx=3');
  assert(p.isRec   === true, 'Go-compat: isRec=true');
  assert(p.seqNum  === 1,    'Go-compat: seqNum=1');
  assert(p.frameTs === 1000, 'Go-compat: frameTs=1000');
}

summary();
