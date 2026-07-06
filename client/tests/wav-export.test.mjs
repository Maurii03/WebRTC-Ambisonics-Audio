// client/tests/wav-export.test.mjs
//
// Unit tests for WAV header + interleave  --  pure Node, no browser.
//
// Usage:  node client/tests/wav-export.test.mjs

import { buildWavHeader, interleaveFloat32, buildWav } from '../wav-export.js';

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

console.log('wav-export unit tests\n');

// ── buildWavHeader ──────────────────────────────────────────────

{
  const hdr = buildWavHeader(100, 960, 16, 48000);
  assert(hdr.byteLength === 68, 'header is 68 bytes');

  const view = new DataView(hdr);
  // RIFF magic
  assert(String.fromCharCode(view.getUint8(0))  === 'R', 'RIFF byte 0 = R');
  assert(String.fromCharCode(view.getUint8(1))  === 'I', 'RIFF byte 1 = I');
  assert(String.fromCharCode(view.getUint8(2))  === 'F', 'RIFF byte 2 = F');
  assert(String.fromCharCode(view.getUint8(3))  === 'F', 'RIFF byte 3 = F');

  // RIFF size = 60 + dataBytes; dataBytes = 100*960*16*4 = 6_144_000; total = 6_144_060
  const riffSize = view.getUint32(4, true);
  assert(riffSize === 60 + 100*960*16*4, 'RIFF size = 60 + dataBytes');

  // WAVE
  assert(String.fromCharCode(view.getUint8(8))  === 'W', 'WAVE byte 8 = W');
  assert(String.fromCharCode(view.getUint8(9))  === 'A', 'WAVE byte 9 = A');
  assert(String.fromCharCode(view.getUint8(10)) === 'V', 'WAVE byte 10 = V');
  assert(String.fromCharCode(view.getUint8(11)) === 'E', 'WAVE byte 11 = E');

  // fmt magic
  assert(String.fromCharCode(view.getUint8(12)) === 'f', 'fmt byte 12 = f');
  assert(String.fromCharCode(view.getUint8(13)) === 'm', 'fmt byte 13 = m');
  assert(String.fromCharCode(view.getUint8(14)) === 't', 'fmt byte 14 = t');
  assert(String.fromCharCode(view.getUint8(15)) === ' ', 'fmt byte 15 = space');

  // fmt size = 40
  assert(view.getUint32(16, true) === 40, 'fmt chunk size = 40');

  // wFormatTag = 0xFFFE (EXTENSIBLE)
  assert(view.getUint16(20, true) === 0xFFFE, 'wFormatTag = EXTENSIBLE');

  // nChannels = 16
  assert(view.getUint16(22, true) === 16, 'nChannels = 16');

  // nSamplesPerSec = 48000
  assert(view.getUint32(24, true) === 48000, 'nSamplesPerSec = 48000');

  // nBlockAlign = channels * 4 = 64
  assert(view.getUint16(32, true) === 64, 'nBlockAlign = 64');

  // wBitsPerSample = 32
  assert(view.getUint16(34, true) === 32, 'wBitsPerSample = 32');

  // cbSize = 22
  assert(view.getUint16(36, true) === 22, 'cbSize = 22');

  // wValidBitsPerSample = 32
  assert(view.getUint16(38, true) === 32, 'wValidBitsPerSample = 32');

  // dwChannelMask = 0
  assert(view.getUint32(40, true) === 0, 'dwChannelMask = 0');

  // SubFormat GUID first 4 bytes: 03 00 00 00
  assert(view.getUint8(44) === 3, 'SubFormat GUID[0] = 3');

  // data chunk magic at byte 60
  assert(String.fromCharCode(view.getUint8(60)) === 'd', 'data byte 60 = d');
  assert(String.fromCharCode(view.getUint8(61)) === 'a', 'data byte 61 = a');
  assert(String.fromCharCode(view.getUint8(62)) === 't', 'data byte 62 = t');
  assert(String.fromCharCode(view.getUint8(63)) === 'a', 'data byte 63 = a');

  // data size
  const dataSize = view.getUint32(64, true);
  assert(dataSize === 100*960*16*4, 'data chunk size = numFrames*frameSize*channels*4');
}

// ── interleaveFloat32 ───────────────────────────────────────────

{
  const frames = [
    [new Float32Array([1, 2]), new Float32Array([3, 4])],  // frame 0: ch0=[1,2], ch1=[3,4]
    [new Float32Array([5, 6]), new Float32Array([7, 8])],  // frame 1: ch0=[5,6], ch1=[7,8]
  ];
  const out = new Float32Array(8); // 2 frames × 2 samples × 2 channels
  interleaveFloat32(frames, 2, 2, out, 0);

  // Sample-major order: s0c0, s0c1, s1c0, s1c1, s0c0(frame1), s0c1(frame1), ...
  assertNear(out[0], 1, 0.001, 'frame0 s0 c0 = 1');
  assertNear(out[1], 3, 0.001, 'frame0 s0 c1 = 3');
  assertNear(out[2], 2, 0.001, 'frame0 s1 c0 = 2');
  assertNear(out[3], 4, 0.001, 'frame0 s1 c1 = 4');
  assertNear(out[4], 5, 0.001, 'frame1 s0 c0 = 5');
  assertNear(out[5], 7, 0.001, 'frame1 s0 c1 = 7');
  assertNear(out[6], 6, 0.001, 'frame1 s1 c0 = 6');
  assertNear(out[7], 8, 0.001, 'frame1 s1 c1 = 8');
}

// ── interleaveFloat32 with offset ───────────────────────────────

{
  const frames = [[new Float32Array([9]), new Float32Array([10])]];
  const out = new Float32Array(4); // [_, _, 9, 10]
  interleaveFloat32(frames, 1, 2, out, 2);
  assertNear(out[2], 9,  0.001, 'offset: out[2] = 9');
  assertNear(out[3], 10, 0.001, 'offset: out[3] = 10');
}

// ── buildWav ────────────────────────────────────────────────────

{
  const frames = [
    [new Float32Array([0.5, -0.5]), new Float32Array([0.25, -0.25])],
  ];
  const buf = buildWav(frames, 2, 2, 48000);
  // 68 header + 1*2*2*4 = 16 data = 84 bytes
  assert(buf.byteLength === 84, 'buildWav total size = 68 + 16 = 84');

  const view = new DataView(buf);
  // RIFF size
  assert(view.getUint32(4, true) === 60 + 16, 'RIFF size correct');

  // PCM values
  const pcm = new Float32Array(buf, 68);
  assertNear(pcm[0], 0.5,  0.001, 'pcm[0] = 0.5');
  assertNear(pcm[1], 0.25, 0.001, 'pcm[1] = 0.25');
  assertNear(pcm[2], -0.5, 0.001, 'pcm[2] = -0.5');
  assertNear(pcm[3], -0.25,0.001, 'pcm[3] = -0.25');
}

// ── buildWav with null frames (gaps filled with silence) ───────

{
  const goodFrame = [new Float32Array([1.0]), new Float32Array([2.0])];
  const frames = [null, goodFrame]; // first frame dropped
  const buf = buildWav(frames, 1, 2, 48000);

  const pcm = new Float32Array(buf, 68);
  assertNear(pcm[0], 0.0, 0.001, 'gap frame s0 c0 = 0 (silence)');
  assertNear(pcm[1], 0.0, 0.001, 'gap frame s0 c1 = 0 (silence)');
  assertNear(pcm[2], 1.0, 0.001, 'good frame s0 c0 = 1.0');
  assertNear(pcm[3], 2.0, 0.001, 'good frame s0 c1 = 2.0');
}

summary();
