// client/plc.js
//
// Packet Loss Concealment  --  extracted from engine.js so the hold/decay
// math is independently testable. The stateful bookkeeping (_lastGoodPcm,
// _holdCount, _plcHold boolean) stays in AmbisonicsNode; only the stateless
// computation extracts.
//
// Imported by engine.js (ES module). Usable in Node tests.

'use strict';

/** Maximum frame size (samples) for which PLC-hold is enabled  --  larger frames
 *  are too long to conceal with a repeat. */
export const PLC_MAX_FRAME_SIZE = 960;  // 20 ms @ 48 kHz

/** Maximum consecutive holds per channel before falling back to silence. */
export const PLC_MAX_HOLDS = 4;

/** Per-hold gain multiplier  --  successive holds decay: 0.5, 0.25, 0.0625, … */
export const PLC_DECAY = 0.5;

/**
 * Whether PLC-hold concealment is active for a given frame size.
 * @param {number} frameSize    --  samples per frame
 * @param {number} [maxSize]    --  optional override of PLC_MAX_FRAME_SIZE
 * @returns {boolean}
 */
export function plcEnabled(frameSize, maxSize = PLC_MAX_FRAME_SIZE) {
  return frameSize <= maxSize;
}

/**
 * Compute a PLC-held frame for one channel: repeat the last good PCM frame at a
 * fading gain. Returns a new Float32Array (the caller fills the frame slot), or
 * `null` when the hold limit is exhausted  --  the caller should substitute silence.
 *
 * @param {Float32Array | null} lastGoodPcm  --  the channel's most recent decoded frame
 * @param {number}             holdCount    --  consecutive holds so far (0-based)
 * @param {number}             frameSize    --  samples per frame
 * @param {number}             [maxHolds]   --  optional override of PLC_MAX_HOLDS
 * @param {number}             [decay]      --  optional override of PLC_DECAY
 * @returns {Float32Array | null}
 */
export function plcHoldFrame(lastGoodPcm, holdCount, frameSize, maxHolds = PLC_MAX_HOLDS, decay = PLC_DECAY) {
  if (!lastGoodPcm || lastGoodPcm.length !== frameSize || holdCount >= maxHolds) {
    return null;
  }
  const gain = Math.pow(decay, holdCount + 1);
  const held = new Float32Array(frameSize);
  for (let i = 0; i < frameSize; i++) {
    held[i] = lastGoodPcm[i] * gain;
  }
  return held;
}
