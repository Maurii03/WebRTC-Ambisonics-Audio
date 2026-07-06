// client/prebuffer-math.js
//
// Jitter-buffer prefill target calculation  --  extracted from engine.js
// (_updateAssemblyTimeout) so the dynamic prebuffer math is independently
// testable. The adaptation loop (setInterval + worklet messaging) stays in
// AmbisonicsNode; only the stateless math extracts.
//
// Imported by engine.js (ES module). Usable in Node tests.

'use strict';

/**
 * Compute the frame-assembly timeout (ms)  --  how long the jitter buffer waits
 * for all 16 channels of a frame to arrive before giving up. Derived from the
 * frame duration and the dynamic prebuffer depth (in samples).
 *
 * @param {number} frameDurationMs  --  frame size in ms (e.g. 20 for 960-sample)
 * @param {number} dynPrebuffer    --  current prebuffer depth in samples
 * @param {number} sampleRate      --  48000
 * @param {number} floorMs         --  absolute minimum timeout (guards against tiny-buffer stalls)
 * @returns {number} timeout in ms
 */
export function computeAssemblyTimeout(frameDurationMs, dynPrebuffer, sampleRate, floorMs) {
  const base    = frameDurationMs + 15;
  const prebufMs = dynPrebuffer * 1000 / sampleRate;
  return Math.max(floorMs, Math.min(base, prebufMs * 0.75));
}

/**
 * Adaptation step: given the current prebuffer target and the number of
 * underruns counted since the last adaptation tick, compute the next prebuffer
 * target (in samples). Returns the new target and whether a re-anchor is needed
 * (the worklet must pause and re-fill to the deeper threshold).
 *
 * Growth:  underrunCount ≥ threshold → increase by 1 frame, cap at max.
 * Decay:   underrunCount == 0 AND current > min → decrease by 0.5 frame, floor at min.
 *
 * @param {number} currentTarget  --  current prebuffer depth in samples
 * @param {number} underrunCount  --  underruns counted this interval
 * @param {number} frameSize      --  samples per frame (e.g. 960)
 * @param {number} threshold      --  underrun count that triggers growth
 * @param {number} maxSamples     --  absolute upper bound
 * @param {number} minSamples     --  absolute lower bound
 * @returns {{ target: number, reanchor: boolean }}
 */
export function adaptPrebuffer(currentTarget, underrunCount, frameSize, threshold, maxSamples, minSamples) {
  if (underrunCount >= threshold) {
    const next = currentTarget + frameSize;
    return { target: Math.min(next, maxSamples), reanchor: true };
  }
  if (underrunCount === 0 && currentTarget > minSamples) {
    const next = currentTarget - Math.ceil(frameSize / 2);
    return { target: Math.max(next, minSamples), reanchor: false };
  }
  return { target: currentTarget, reanchor: false };
}
