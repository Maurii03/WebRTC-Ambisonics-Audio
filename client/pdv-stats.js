// client/pdv-stats.js
//
// Packet Delay Variation ring buffer + percentile  --  extracted from
// engine.js (_recordPdv, _recentPdvPercentile) so the jitter
// statistics are testable without a full RTCPeerConnection.
//
// Imported by engine.js (ES module). Usable in Node tests.

'use strict';

/**
 * Fixed-capacity ring buffer for PDV (packet delay variation) samples.
 * push() writes in O(1); percentile() sorts a snapshot in O(n log n).
 * Used by AmbisonicsNode to size the jitter buffer to the tail of the
 * delay distribution rather than its mean.
 */
export class PdvRing {
  /** @param {number} [capacity=1024]  --  max samples (~10–20s at 50 pkt/s) */
  constructor(capacity = 1024) {
    /** @private */ this._buf = new Float64Array(capacity);
    /** @private */ this._w   = 0;  // write cursor
    /** @private */ this._n   = 0;  // valid sample count (≤ capacity)
    /** @private */ this._cap = capacity;
  }

  /**
   * Record one PDV sample (absolute inter-arrival jitter, ms).
   * @param {number} value
   */
  push(value) {
    this._buf[this._w] = value;
    this._w = (this._w + 1) % this._cap;
    if (this._n < this._cap) this._n++;
  }

  /**
   * High percentile (p in 0..1) of the ring contents, in the same unit as
   * push(). Returns 0 while empty. Used as:
   *   ring.percentile(0.95) → 95th-percentile PDV in ms
   *
   * @param {number} p  --  quantile 0..1
   * @returns {number}
   */
  percentile(p) {
    if (this._n === 0) return 0;
    // Sort a copy  --  ring order is meaningless for a quantile.
    const slice = this._buf.slice(0, this._n);
    slice.sort((a, b) => a - b);
    const idx = Math.min(this._n - 1, Math.max(0, Math.ceil(p * this._n) - 1));
    return slice[idx];
  }

  /** Number of samples currently in the ring. */
  count() {
    return this._n;
  }

  /** Reset the ring to empty. */
  reset() {
    this._w = 0;
    this._n = 0;
  }
}
