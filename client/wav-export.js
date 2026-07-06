// client/wav-export.js
//
// WAV header builder + Float32 interleave  --  pure functions extracted from
// engine.js (_exportWav). The DOM interaction (Blob, createObjectURL,
// a.click()) stays in AmbisonicsNode as a thin wrapper.
//
// Header format: WAVE_FORMAT_EXTENSIBLE with KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
// (the standard GUID for 32-bit float PCM in a WAV container). This is the
// only WAV variant that reliably carries >2 channels and float samples across
// DAWs and audio tools.
//
// Imported by engine.js (ES module). Usable in Node tests.

'use strict';

/**
 * Build the 68-byte WAVE_FORMAT_EXTENSIBLE header (RIFF + fmt + data chunk
 * headers, no PCM data). Returns a new ArrayBuffer.
 *
 * @param {number} numFrames    --  total frames in the recording
 * @param {number} frameSize    --  samples per frame
 * @param {number} numChannels  --  soundfield channels (16 for 3rd-order ambisonics)
 * @param {number} sampleRate   --  Hz (48000)
 * @returns {ArrayBuffer}
 */
export function buildWavHeader(numFrames, frameSize, numChannels, sampleRate) {
  const dataBytes = numFrames * frameSize * numChannels * 4; // 32-bit float
  const buf  = new ArrayBuffer(68);
  const view = new DataView(buf);
  let off = 0;

  const w4 = s => { for (let i = 0; i < 4; i++) view.setUint8(off++, s.charCodeAt(i)); };
  const u16 = v => { view.setUint16(off, v, true); off += 2; };
  const u32 = v => { view.setUint32(off, v, true); off += 4; };

  // RIFF chunk
  w4('RIFF'); u32(60 + dataBytes); w4('WAVE');

  // fmt chunk (WAVE_FORMAT_EXTENSIBLE, cbSize=22)
  w4('fmt '); u32(40);
  u16(0xFFFE);                            // wFormatTag: EXTENSIBLE
  u16(numChannels);                       // nChannels
  u32(sampleRate);                        // nSamplesPerSec
  u32(sampleRate * numChannels * 4);      // nAvgBytesPerSec
  u16(numChannels * 4);                   // nBlockAlign
  u16(32);                                // wBitsPerSample
  u16(22);                                // cbSize (extension)
  u16(32);                                // wValidBitsPerSample
  u32(0);                                 // dwChannelMask (0 = undefined speaker mapping)

  // SubFormat GUID: KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
  // {00000003-0000-0010-8000-00AA00389B71}
  [3,0,0,0, 0,0, 16,0, 128,0, 0,170,0,56,155,113].forEach(b => view.setUint8(off++, b));

  // data chunk header
  w4('data'); u32(dataBytes);

  return buf;
}

/**
 * Interleave planar Float32 frames into a pre-allocated buffer (sample-major
 * order: sample 0 ch 0, sample 0 ch 1, …, sample 1 ch 0, …). Writes starting
 * at `outOffset` (in Float32 elements, not bytes).
 *
 * @param {Float32Array[][]} frames   --  array of frames, each an array of channel Float32Arrays
 * @param {number}          frameSize
 * @param {number}          numChannels
 * @param {Float32Array}    out        --  destination buffer
 * @param {number}          outOffset  --  start index in out (Float32 elements)
 */
export function interleaveFloat32(frames, frameSize, numChannels, out, outOffset = 0) {
  let idx = outOffset;
  for (const chs of frames) {
    for (let s = 0; s < frameSize; s++) {
      for (let c = 0; c < numChannels; c++) {
        out[idx++] = chs[c][s];
      }
    }
  }
}

/**
 * Convenience: build a complete WAV (68-byte header + interleaved PCM) in one
 * ArrayBuffer. Gap frames (null entries in the frames array) are filled with
 * silence (zero Float32Arrays).
 *
 * @param {(Float32Array[]|null)[]} frames   --  may contain nulls for dropped frames
 * @param {number} frameSize
 * @param {number} numChannels
 * @param {number} sampleRate
 * @returns {ArrayBuffer}
 */
export function buildWav(frames, frameSize, numChannels, sampleRate) {
  const dataBytes = frames.length * frameSize * numChannels * 4;
  const header    = buildWavHeader(frames.length, frameSize, numChannels, sampleRate);
  const buf       = new ArrayBuffer(68 + dataBytes);

  // Copy header
  new Uint8Array(buf).set(new Uint8Array(header));

  // Interleave PCM, filling gaps with silence
  const pcm = new Float32Array(buf, 68);
  const filled = frames.map(f => f || Array.from({ length: numChannels }, () => new Float32Array(frameSize)));
  interleaveFloat32(filled, frameSize, numChannels, pcm, 0);

  return buf;
}
