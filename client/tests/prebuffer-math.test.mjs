// client/tests/prebuffer-math.test.mjs
//
// Unit tests for computeAssemblyTimeout and adaptPrebuffer  --  pure Node.
//
// Usage:  node client/tests/prebuffer-math.test.mjs

import { computeAssemblyTimeout, adaptPrebuffer } from '../prebuffer-math.js';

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

console.log('prebuffer-math unit tests\n');

// ── computeAssemblyTimeout ───────────────────────────────────────

const FLOOR  = 4;
const RATE   = 48000;

{
  // 960-sample frame @ 48 kHz = 20 ms. dynPrebuffer = 0 → 0 ms prebuf.
  const t = computeAssemblyTimeout(20, 0, RATE, FLOOR);
  assert(t === FLOOR, 'empty prebuffer hits floor');
}

{
  // 960-sample frame @ 48 kHz = 20 ms. dynPrebuffer = 960 (1 frame).
  // prebufMs = 960*1000/48000 = 20ms. 20*0.75 = 15ms. base = 20+15 = 35ms.
  // Math.min(35, 15) = 15ms. Math.max(4, 15) = 15ms.
  const t = computeAssemblyTimeout(20, 960, RATE, FLOOR);
  assertNear(t, 15, 0.1, '1-frame prebuffer → 15ms timeout');
}

{
  // Large prebuffer: dynPrebuffer = 9600 (10 frames = 200ms).
  // prebufMs = 9600*1000/48000 = 200ms. 200*0.75 = 150ms. base = 20+15=35ms.
  // Math.min(35, 150) = 35ms. Answer: 35ms (capped at base).
  const t = computeAssemblyTimeout(20, 9600, RATE, FLOOR);
  assertNear(t, 35, 0.1, 'large prebuffer capped at base');
}

{
  // Small frame (2.5ms), 0 prebuffer → floored.
  const t = computeAssemblyTimeout(2.5, 0, RATE, FLOOR);
  assert(t === FLOOR, 'tiny frame still floored');
}

// ── adaptPrebuffer ───────────────────────────────────────────────

const FS = 960;
const THRESH = 2;
const MAX = 10 * FS;
const MIN = 2 * FS;

{
  // Underrun count at threshold → grow by 1 frame.
  const r = adaptPrebuffer(4*FS, THRESH, FS, THRESH, MAX, MIN);
  assertNear(r.target, 5*FS, 1, 'underruns → grow by 1 frame');
  assert(r.reanchor === true, 'growth triggers reanchor');
}

{
  // Underrun count exceeds threshold → still grows by 1 frame, caps at max.
  const r = adaptPrebuffer(10*FS, 5, FS, THRESH, MAX, MIN);
  assertNear(r.target, MAX, 1, 'growth capped at max');
  assert(r.reanchor === true, 'capped growth still reanchors');
}

{
  // Zero underruns, above min → decay by 0.5 frame.
  const r = adaptPrebuffer(4*FS, 0, FS, THRESH, MAX, MIN);
  assertNear(r.target, 4*FS - Math.ceil(FS/2), 1, 'zero underruns → decay');
  assert(r.reanchor === false, 'decay does not reanchor');
}

{
  // Zero underruns, at min → hold steady.
  const r = adaptPrebuffer(MIN, 0, FS, THRESH, MAX, MIN);
  assertNear(r.target, MIN, 1, 'at min → hold steady');
  assert(r.reanchor === false, 'steady does not reanchor');
}

{
  // 1 underrun (below threshold) → hold steady.
  const r = adaptPrebuffer(4*FS, 1, FS, THRESH, MAX, MIN);
  assertNear(r.target, 4*FS, 1, 'below threshold → hold');
  assert(r.reanchor === false, 'hold does not reanchor');
}

summary();
