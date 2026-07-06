// client/tests/pdv-stats.test.mjs
//
// Unit tests for the PdvRing  --  pure Node, no browser.
//
// Usage:  node client/tests/pdv-stats.test.mjs

import { PdvRing } from '../pdv-stats.js';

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

console.log('pdv-stats unit tests\n');

// ── Empty ring ───────────────────────────────────────────────────

{
  const r = new PdvRing(100);
  assert(r.count() === 0, 'empty ring count = 0');
  assert(r.percentile(0.5) === 0, 'empty ring percentile = 0');
  assert(r.percentile(0.95) === 0, 'empty ring p95 = 0');
}

// ── Single value ─────────────────────────────────────────────────

{
  const r = new PdvRing(100);
  r.push(5.5);
  assert(r.count() === 1, 'single push count = 1');
  assertNear(r.percentile(0.5), 5.5, 0.001, 'single value percentile(0.5) = value');
  assertNear(r.percentile(0.95), 5.5, 0.001, 'single value p95 = value');
}

// ── Multiple values, known percentile ────────────────────────────

{
  const r = new PdvRing(100);
  // Push 1..100
  for (let i = 1; i <= 100; i++) r.push(i);
  assert(r.count() === 100, '100 pushes count = 100');
  assertNear(r.percentile(0.5), 50, 1, 'p50 of 1..100 ≈ 50');
  assertNear(r.percentile(0.95), 95, 1, 'p95 of 1..100 ≈ 95');
  assertNear(r.percentile(0.99), 99, 1, 'p99 of 1..100 ≈ 99');
}

// ── Wrap-around ──────────────────────────────────────────────────

{
  const r = new PdvRing(10);
  for (let i = 1; i <= 15; i++) r.push(i);
  // Ring holds last 10: 6,7,8,9,10,11,12,13,14,15
  assert(r.count() === 10, 'wrap-around count caps at capacity');
  // p50 of sorted [6..15] → 10 or 11
  assertNear(r.percentile(0.5), 10.5, 0.5, 'wrap-around p50');
  assertNear(r.percentile(0.0), 6, 1, 'wrap-around min');
  assertNear(r.percentile(1.0), 15, 1, 'wrap-around max');
}

// ── Reset ────────────────────────────────────────────────────────

{
  const r = new PdvRing(10);
  r.push(1); r.push(2); r.push(3);
  assert(r.count() === 3, 'before reset');
  r.reset();
  assert(r.count() === 0, 'after reset count = 0');
  assert(r.percentile(0.5) === 0, 'after reset percentile = 0');
  r.push(42);
  assert(r.percentile(0.5) === 42, 're-push after reset works');
}

// ── Default capacity ─────────────────────────────────────────────

{
  const r = new PdvRing();
  assert(r.count() === 0, 'default capacity ring starts empty');
}

summary();
