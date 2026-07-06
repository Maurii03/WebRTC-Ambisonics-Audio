/**
 * @fileoverview worklet-receiver.js
 * Plays back 16ch PCM frames posted by the main thread via a timestamp-based
 * ring buffer. Starts playback after a configurable prefill (default 100ms).
 * Outputs silence on underrun (packet loss or late arrival).
 */

'use strict';

const CHANNELS    = 16;
const BUF_SECONDS = 2; // ring buffer capacity, must exceed max network jitter

// Equal-power crossfade length used when shedding accumulated latency. A hard
// read-pointer jump clicks; blending the old stream into the jumped-ahead stream
// over this window masks the discontinuity. A multiple of the 128-sample render
// quantum so a drain always ends on a block boundary. ~10.7 ms @ 48 kHz.
const SPLICE_SAMPLES = 512;
const HALF_PI        = Math.PI / 2;

/**
 * Custom AudioWorklet processor that acts as a Jitter Buffer for playback.
 * @extends AudioWorkletProcessor
 */
class ReceiverProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    // Ring buffer for interleaved samples
    const bufLen     = Math.ceil(sampleRate * BUF_SECONDS);
    this._buf        = new Float32Array(bufLen * CHANNELS); // pre-zeroed
    this._bufLen     = bufLen;

    this._writeTs    = 0;     // Highest sample timestamp written + 1
    this._readTs     = 0;     // Next sample timestamp to read for playback
    this._initTs     = -1;    // Timestamp of the first frame received

    this._started    = false; // True once prebuffer threshold is met
    this._frameSize  = 960;   // Default, updated by config messages

    this._prebuffer  = Math.ceil(0.1 * sampleRate);
    this._isUnderrunning = false;

    // Crossfade-drain state. To shed accumulated latency the read pointer is not
    // snapped forward (that clicks)  --  instead an equal-power crossfade blends the
    // current ("old") stream into the jumped-ahead ("new") stream over
    // SPLICE_SAMPLES. Same envelope and offsets on all 16 channels, so ambisonic
    // inter-channel phase coherence is preserved.
    this._spliceRemaining = 0; // samples left in an in-progress crossfade (0 = none)
    this._spliceNewTs     = 0; // read cursor of the jumped-ahead stream during a crossfade

    // Handle incoming messages from the main thread
    this.port.onmessage = ({ data }) => {
      if (data.type === 'frame')  { this._writeFrame(data); return; }

      // Re-anchor: drop the current buffer and treat the next frame as fresh origin
      if (data.type === 'reanchor') {
        this._started = false;
        this._initTs  = -1;
        this._writeTs = 0;
        this._readTs  = 0;
        this._isUnderrunning = false;
        this._spliceRemaining = 0;
        this._buf.fill(0);
        return;
      }

      // Convergence drain: the main thread (which measures jitter) commands the
      // ring to shed accumulated latency down to `depth` samples of occupancy.
      // The lever is the same equal-power crossfade used by the latency cap, so it
      // is click-free and phase-coherent across all 16 channels. Acted on only when
      // playing, not already draining, and with enough excess to cover one full
      // crossfade window (otherwise the buffer is already at/near the target).
      if (data.type === 'drain') {
        if (this._started && this._spliceRemaining === 0) {
          const landingTs = this._writeTs - data.depth;
          if (landingTs - this._readTs >= SPLICE_SAMPLES) {
            this._spliceNewTs     = landingTs;
            this._spliceRemaining = SPLICE_SAMPLES;
          }
        }
        return;
      }

      if (data.type === 'config') {
        let needsReset = false;

        // A frame-size change requires a playback reset to avoid timestamp discontinuities
        if (data.frameSize != null && data.frameSize !== this._frameSize) {
          this._frameSize = data.frameSize;
          needsReset = true;
        }

        // Prebuffer depth is authoritative from the main thread.
        if (data.prebuffer != null) {
          this._prebuffer = data.prebuffer;
        }

        // Reset playback state on a frame-size change
        if (needsReset) {
          this._started = false;
          this._initTs  = -1;
          this._writeTs = 0;
          this._readTs  = 0;
          this._spliceRemaining = 0;
          this._buf.fill(0);
        }
      }
    };
  }

  /**
   * Writes a complete 16-channel frame into the circular ring buffer.
   * Data is placed based on its absolute timestamp, guaranteeing perfect 
   * phase alignment even if the main thread dispatches frames slightly out-of-order.
   * @param {Object} payload 
   * @param {number} payload.timestamp - The absolute starting sample of this frame.
   * @param {Float32Array[]} payload.channels - 16 planar mono arrays.
   */
  _writeFrame({ timestamp, channels }) {
    const frameSize = channels[0].length;

    // Anchor the ring buffer origin to the first frame's timestamp
    if (this._initTs < 0) {
      this._initTs  = timestamp;
      this._readTs  = timestamp;
      this._writeTs = timestamp;
    }

    // Write each sample at its absolute interleaved ring-buffer position
    for (let s = 0; s < frameSize; s++) {
      const pos = ((timestamp + s) % this._bufLen) * CHANNELS;
      for (let c = 0; c < CHANNELS; c++) {
        this._buf[pos + c] = channels[c][s];
      }
    }

    // Advance write timestamp
    const newWriteTs = timestamp + frameSize;
    if (newWriteTs > this._writeTs) this._writeTs = newWriteTs;

    // Latency cap. Reads advance only at the audio clock, so latency the buffer
    // accumulates (a startup burst, or growth while underrunning) would otherwise
    // sit here until the 2 s ring wraps  --  adding delay that never drains. When
    // occupancy runs well above the target we shed the excess down to a safe depth
    // (not the bare minimum, to avoid drain→underrun→drain thrashing). Generous
    // trigger so it catches RUNAWAY accumulation without fighting normal bursty
    // delivery. maxDepth < bufLen, so this also caps the ring.
    //
    // The excess is removed with an equal-power CROSSFADE (see process()), not a
    // hard read-pointer jump: same landing depth, but the discontinuity is masked
    // so there is no audible click. The crossfade runs identically on all 16
    // channels, preserving ambisonic inter-channel phase coherence. Before
    // playback has started (no audio out yet) a hard jump is silent, so take it.
    const maxDepth = this._prebuffer + 6 * this._frameSize;
    if (this._spliceRemaining === 0 && this._writeTs - this._readTs > maxDepth) {
      const landingTs = this._writeTs - (this._prebuffer + 2 * this._frameSize);
      if (this._started && landingTs - this._readTs >= SPLICE_SAMPLES) {
        this._spliceNewTs     = landingTs;        // crossfade-drain into the new cursor
        this._spliceRemaining = SPLICE_SAMPLES;
      } else {
        this._readTs = landingTs;                 // not playing yet, or excess < one crossfade: silent jump
      }
    }

    // Begin playback only once the prebuffer threshold is reached
    if (!this._started && (this._writeTs - this._readTs) >= this._prebuffer) {
      this._started = true;
    }

    const buffers   = new Array(CHANNELS);
    const transfers = new Array(CHANNELS);
    for (let c = 0; c < CHANNELS; c++) {
      buffers[c]   = channels[c].buffer;
      transfers[c] = channels[c].buffer;
    }
    this.port.postMessage({ type: 'recycle', buffers }, transfers);

  }

  /**
   * The core playback loop. Called by the WebAudio engine every 128 samples.
   * @param {Float32Array[][]} inputs - Unused (this is an endpoint node).
   * @param {Float32Array[][]} outputs - Hardware output destination buffers.
   * @returns {boolean} True to keep the processor alive.
   */
  process(inputs, outputs) {
    const out       = outputs[0];
    const blockSize = out[0].length; // Strictly 128 samples per render quantum

    if (!this._started) return true; // still pre-buffering

    // Crossfade drain in progress: blend the old read cursor into the jumped-ahead
    // ("new") cursor over SPLICE_SAMPLES with an equal-power envelope, masking the
    // latency-shedding discontinuity. Identical envelope and offsets on every
    // channel → ambisonic phase coherence preserved; no click, unlike a hard jump.
    // (Slots are not zeroed here  --  both regions fall behind the read pointer once
    // the splice collapses and are overwritten before the 2 s ring wraps.)
    if (this._spliceRemaining > 0) {
      if (this._writeTs - this._spliceNewTs < blockSize) {
        return true; // new-side samples not buffered yet  --  emit silence and hold (rare)
      }
      const done = SPLICE_SAMPLES - this._spliceRemaining; // splice samples already played
      for (let s = 0; s < blockSize; s++) {
        const phase  = (done + s) / SPLICE_SAMPLES;
        const gOut   = Math.cos(phase * HALF_PI);
        const gIn    = Math.sin(phase * HALF_PI);
        const oldPos = ((this._readTs     + s) % this._bufLen) * CHANNELS;
        const newPos = ((this._spliceNewTs + s) % this._bufLen) * CHANNELS;
        for (let c = 0; c < CHANNELS; c++) {
          if (c < out.length) {
            out[c][s] = this._buf[oldPos + c] * gOut + this._buf[newPos + c] * gIn;
          }
        }
      }
      this._readTs          += blockSize;
      this._spliceNewTs     += blockSize;
      this._spliceRemaining -= blockSize;
      if (this._spliceRemaining <= 0) {
        this._readTs          = this._spliceNewTs; // collapse onto the new stream
        this._spliceRemaining = 0;
      }
    } else {
      const available = this._writeTs - this._readTs;

      // Underrun protection
      if (available < blockSize) {
        // Hold read position, emit silence, wait for more data
        if (!this._isUnderrunning) {
          this._isUnderrunning = true;
          this.port.postMessage({ type: 'underrun' });
        }
        return true;
      }

      // Underrun resolved
      this._isUnderrunning = false;

      // Playback
      for (let s = 0; s < blockSize; s++) {
        const pos = ((this._readTs + s) % this._bufLen) * CHANNELS;

        // Copy interleaved data to output and zero out the ring buffer position
        for (let c = 0; c < CHANNELS; c++) {
          // If the frame containing this sample has arrived, copy it to output
          if (c < out.length) {
            out[c][s] = this._buf[pos + c];
          }
          // Clear the buffer slot
          this._buf[pos + c] = 0;
        }
      }

      // Advance the read pointer by 128 samples
      this._readTs += blockSize;
    }

    // Report ring occupancy ~2×/s (telemetry to locate buffering latency).
    if ((this._depthTick = (this._depthTick || 0) + 1) >= 180) {
      this._depthTick = 0;
      this.port.postMessage({ type: 'depth', samples: this._writeTs - this._readTs });
    }
    return true;
  }
}

registerProcessor('receiver-processor', ReceiverProcessor);