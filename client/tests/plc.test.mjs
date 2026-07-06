// client/tests/plc.test.mjs
//
// Unit tests for PLC-hold concealment  --  pure Node, no browser.
//
// Usage:  node client/tests/plc.test.mjs

import { PLC_MAX_FRAME_SIZE, PLC_MAX_HOLDS, PLC_DECAY, plcEnabled, plcHoldFrame } from '../plc.js';

let passed = 0, failed = 0;
function assert(cond, label) { if (cond) passed++; else { failed++; console.error(`  FAIL: ${label}`); } }
function assertNear(a, b, tol, label) {
  const ok = Math.abs(a - b) <= tol;
  if (ok) passed++; else { failed++; console.error(`  FAIL: ${label}  (${a} vs ${b}, tol=${tol})`); }
}
function summary() {
  console.log(`\n${passed + failed} tests  |  ${passed} passed  |  ${failed} failed`);
  if (failed) process.exitCode = 1;
}

console.log('plc unit tests\n');

// ── Constants ────────────────────────────────────────────────────

assert(PLC_MAX_FRAME_SIZE === 960, 'PLC_MAX_FRAME_SIZE = 960');
assert(PLC_MAX_HOLDS      === 4,   'PLC_MAX_HOLDS = 4');
assert(PLC_DECAY          === 0.5, 'PLC_DECAY = 0.5');

// ── plcEnabled ───────────────────────────────────────────────────

assert(plcEnabled(120)  === true,  'plcEnabled(120) = true');
assert(plcEnabled(240)  === true,  'plcEnabled(240) = true');
assert(plcEnabled(480)  === true,  'plcEnabled(480) = true');
assert(plcEnabled(960)  === true,  'plcEnabled(960) = true (at max)');
assert(plcEnabled(1920) === false, 'plcEnabled(1920) = false');
assert(plcEnabled(2880) === false, 'plcEnabled(2880) = false');
assert(plcEnabled(960, 1920) === true, 'plcEnabled custom max: 960 ≤ 1920');

// ── plcHoldFrame: first hold (holdCount=0, gain=0.5) ────────────

{
  const fs = 960;
  const lastGood = new Float32Array(fs);
  lastGood.fill(1.0);

  const held = plcHoldFrame(lastGood, 0, fs);
  assert(held !== null, 'holdCount=0 returns non-null');
  assertNear(held[0], 0.5, 0.001, 'first hold gain = 0.5');
  assertNear(held[fs - 1], 0.5, 0.001, 'last sample also 0.5');
  assert(held !== lastGood, 'returned frame is a new Float32Array (not mutated)');
}

// ── plcHoldFrame: second hold (holdCount=1, gain=0.25) ──────────

{
  const fs = 960;
  const lastGood = new Float32Array(fs);
  lastGood.fill(1.0);

  const held = plcHoldFrame(lastGood, 1, fs);
  assert(held !== null, 'holdCount=1 returns non-null');
  assertNear(held[0], 0.25, 0.001, 'second hold gain = 0.25');
}

// ── plcHoldFrame: fourth hold (holdCount=3, gain=0.0625) ────────

{
  const lastGood = new Float32Array(960);
  lastGood.fill(1.0);

  const held = plcHoldFrame(lastGood, 3, 960);
  assert(held !== null, 'holdCount=3 returns non-null');
  assertNear(held[0], 0.0625, 0.001, 'fourth hold gain = 0.0625');
}

// ── plcHoldFrame: exhausted (holdCount=4, returns null) ─────────

{
  const lastGood = new Float32Array(960);
  lastGood.fill(1.0);

  const held = plcHoldFrame(lastGood, 4, 960);
  assert(held === null, 'holdCount=4 returns null (max holds exhausted)');
}

// ── plcHoldFrame: beyond max (holdCount=10) ─────────────────────

{
  const held = plcHoldFrame(new Float32Array(960).fill(1), 10, 960);
  assert(held === null, 'holdCount=10 returns null');
}

// ── plcHoldFrame: null lastGoodPcm ───────────────────────────────

{
  const held = plcHoldFrame(null, 0, 960);
  assert(held === null, 'null lastGoodPcm returns null');
}

// ── plcHoldFrame: wrong frameSize ───────────────────────────────

{
  const lastGood = new Float32Array(960);
  lastGood.fill(1.0);

  const held = plcHoldFrame(lastGood, 0, 480); // mismatch
  assert(held === null, 'frameSize mismatch returns null');
}

// ── plcHoldFrame: non-unit values ────────────────────────────────

{
  const lg = new Float32Array([2.0, -3.0, 0.5]);
  const held = plcHoldFrame(lg, 0, 3);
  assert(held !== null, 'non-unit values produce non-null');
  assertNear(held[0], 1.0, 0.001,  '2.0 × 0.5 = 1.0');
  assertNear(held[1], -1.5, 0.001, '-3.0 × 0.5 = -1.5');
  assertNear(held[2], 0.25, 0.001, '0.5 × 0.5 = 0.25');
}

// ── plcHoldFrame: custom maxHolds and decay ─────────────────────

{
  const lg = new Float32Array(4).fill(1);
  // maxHolds=2, decay=0.8 → holdCount=1 → gain = 0.8^2 = 0.64
  const held = plcHoldFrame(lg, 1, 4, 2, 0.8);
  assert(held !== null, 'custom maxHolds/decay works');
  assertNear(held[0], 0.64, 0.001, 'custom gain = 0.8^(1+1) = 0.64');

  // holdCount=2 should now exceed maxHolds=2
  const exhausted = plcHoldFrame(lg, 2, 4, 2, 0.8);
  assert(exhausted === null, 'custom maxHolds exhausted at holdCount=2');
}

summary();
