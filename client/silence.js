// client/silence.js
//
// Silence detection for ambisonic frames  --  extracted from engine.js
// (_allChannelsSilent). Pure function, no dependencies.
//
// Imported by engine.js (ES module). Usable in Node tests.

'use strict';

/** Threshold below which a sample is considered silent. */
export const SILENCE_EPS = 1e-4;

/**
 * Check whether every sample across all channels is below the silence threshold.
 * A null channel is treated as silent (skipped).
 *
 * @param {(Float32Array|null)[]} channels   --  16 planar channels of a frame
 * @param {number} [eps=SILENCE_EPS]         --  silence threshold
 * @returns {boolean}
 */
export function allChannelsSilent(channels, eps = SILENCE_EPS) {
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    if (!ch) continue;
    for (let i = 0; i < ch.length; i++) {
      if (Math.abs(ch[i]) > eps) return false;
    }
  }
  return true;
}
