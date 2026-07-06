// client/head-sensor-math.mjs
//
// Pure quaternion / rotation-matrix functions shared by the MCU page and the
// head-sensor test suite. Extracted from client/app-mcu.js so the math can
// be unit-tested without a browser, DOM, WebAudio, or Omnitone.
//
// Imported by app-mcu.js and usable by Node test runners via ESM imports.

'use strict';

/**
 * Unit-quaternion (w,x,y,z) → row-major 3×3 rotation matrix (Float32Array[9]).
 * Standard active-rotation form. Defensively normalises the input; a zero
 * quaternion produces the identity matrix rather than NaN.
 */
function quatToMatrix3(w, x, y, z) {
  const n = Math.hypot(w, x, y, z) || 1;
  w /= n; x /= n; y /= n; z /= n;
  const m = new Float32Array(9);
  m[0] = 1 - 2 * (y * y + z * z); m[1] = 2 * (x * y - w * z);     m[2] = 2 * (x * z + w * y);
  m[3] = 2 * (x * y + w * z);     m[4] = 1 - 2 * (x * x + z * z); m[5] = 2 * (y * z - w * x);
  m[6] = 2 * (x * z - w * y);     m[7] = 2 * (y * z + w * x);     m[8] = 1 - 2 * (x * x + y * y);
  return m;
}

/**
 * Hamilton product of two unit quaternions:  a ⊗ b.
 */
function quatMul(a, b) {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

/**
 * Quaternion conjugate  --  same real part, negated imaginary parts.
 */
function quatConj(q) {
  return { w: q.w, x: -q.x, y: -q.y, z: -q.z };
}

export { quatToMatrix3, quatMul, quatConj };
