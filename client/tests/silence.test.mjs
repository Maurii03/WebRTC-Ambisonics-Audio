// client/tests/silence.test.mjs
//
// Unit tests for silence detection  --  pure Node.
//
// Usage:  node client/tests/silence.test.mjs

import { SILENCE_EPS, allChannelsSilent } from '../silence.js';

let passed = 0, failed = 0;
function assert(cond, label) { if (cond) passed++; else { failed++; console.error(`  FAIL: ${label}`); } }
function summary() {
  console.log(`\n${passed + failed} tests  |  ${passed} passed  |  ${failed} failed`);
  if (failed) process.exitCode = 1;
}

console.log('silence unit tests\n');

// ── Silent frame ────────────────────────────────────────────────

{
  const ch = [new Float32Array(960).fill(0)];
  assert(allChannelsSilent(ch) === true, 'all-zeros → silent');
}

// ── Non-silent frame ────────────────────────────────────────────

{
  const ch = [new Float32Array(960).fill(0)];
  ch[0][0] = 0.5;
  assert(allChannelsSilent(ch) === false, 'one loud sample → not silent');
}

// ── At threshold ────────────────────────────────────────────────

{
  const ch = [new Float32Array([SILENCE_EPS])];
  assert(allChannelsSilent(ch) === true, 'at exact epsilon → silent (≤)');
}

// ── Just above threshold ────────────────────────────────────────

{
  const ch = [new Float32Array([SILENCE_EPS + 0.0001])];
  assert(allChannelsSilent(ch) === false, 'above epsilon → not silent');
}

// ── Negative values ─────────────────────────────────────────────

{
  const ch = [new Float32Array([-0.5])];
  assert(allChannelsSilent(ch) === false, 'negative value → not silent');
}

// ── Null channel ────────────────────────────────────────────────

{
  const ch = [null, new Float32Array(10).fill(0)];
  assert(allChannelsSilent(ch) === true, 'null channel treated as silent');
}

// ── Multiple channels, silent in one ────────────────────────────

{
  const ch = [
    new Float32Array(10).fill(0),
    new Float32Array(10).fill(0),
  ];
  ch[1][5] = 0.001;
  assert(allChannelsSilent(ch) === false, 'loud in ch1 → not silent');
}

// ── Custom threshold ────────────────────────────────────────────

{
  const ch = [new Float32Array([0.01])];
  assert(allChannelsSilent(ch, 0.1) === true, '0.01 < custom eps 0.1 → silent');
  assert(allChannelsSilent(ch, 0.001) === false, '0.01 > custom eps 0.001 → not silent');
}

// ── Empty channels array ────────────────────────────────────────

{
  assert(allChannelsSilent([]) === true, 'empty array → silent');
}

summary();
