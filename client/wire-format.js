// client/wire-format.js
//
// Legacy 9-byte header marshal/parse  --  extracted from engine.js so the
// wire format is independently testable and can share test vectors with the
// Go implementation (mcu/internal/proto/proto.go).
//
// Wire layout (little-endian, matching the Go proto.Packet byte-for-byte):
//   byte 0    : isRec(MSB, 0x80) | reserved(3 bits) | chIdx(low 4 bits, 0–15)
//   bytes 1–4 : seqNum  uint32 LE (per-channel monotonic counter)
//   bytes 5–8 : frameTs uint32 LE (frame timestamp in samples @ 48 kHz)
//   bytes 9.. : raw mono Opus payload
//
// Imported by engine.js (ES module). Usable in Node tests via the same
// import path.

'use strict';

export const HEADER_SIZE = 9;
export const ISREC_BIT   = 0x80;
export const CHIDX_MASK  = 0x0F;

/**
 * Write the 9-byte legacy header into `dst` at `offset` and return the number
 * of bytes written (always 9). The caller owns `dst`  --  this is the no-alloc hot
 * path used by _onEncoderOutput, matching AppendTo in Go.
 *
 * @param {DataView} dst      --  caller-owned buffer
 * @param {number}   offset   --  byte offset to write at
 * @param {number}   chIdx    --  channel index 0–15
 * @param {number}   seqNum   --  per-channel monotonic sequence number
 * @param {number}   frameTs  --  frame timestamp in samples
 * @param {boolean}  isRec    --  recording flag
 * @returns {number} bytes written (9)
 */
export function marshalHeaderInto(dst, offset, chIdx, seqNum, frameTs, isRec) {
  dst.setUint8(offset,     (isRec ? ISREC_BIT : 0) | (chIdx & CHIDX_MASK));
  dst.setUint32(offset + 1, seqNum,  true); // LE
  dst.setUint32(offset + 5, frameTs, true); // LE
  return HEADER_SIZE;
}

/**
 * Convenience: allocate a fresh ArrayBuffer, write the header, and append the
 * payload. Returns the complete buffer ready for DataChannel.send().
 *
 * @param {number}  chIdx    --  channel index 0–15
 * @param {number}  seqNum   --  per-channel monotonic sequence number
 * @param {number}  frameTs  --  frame timestamp in samples
 * @param {boolean} isRec    --  recording flag
 * @param {Uint8Array|ArrayBuffer} payload  --  raw Opus bytes
 * @returns {ArrayBuffer}
 */
export function marshalPacket(chIdx, seqNum, frameTs, isRec, payload) {
  const payloadBytes = payload instanceof ArrayBuffer
    ? new Uint8Array(payload)
    : payload;
  const buf  = new ArrayBuffer(HEADER_SIZE + payloadBytes.byteLength);
  const view = new DataView(buf);
  marshalHeaderInto(view, 0, chIdx, seqNum, frameTs, isRec);
  new Uint8Array(buf, HEADER_SIZE).set(payloadBytes);
  return buf;
}

/**
 * Parse the 9-byte legacy header from an ArrayBuffer. Returns the decoded
 * fields; the caller is responsible for slicing the payload from buf[9..].
 *
 * @param {ArrayBuffer|DataView} buf  --  incoming packet
 * @returns {{ chIdx: number, seqNum: number, frameTs: number, isRec: boolean }}
 */
export function parseHeader(buf) {
  const view = buf instanceof DataView ? buf : new DataView(buf);
  const byte0   = view.getUint8(0);
  return {
    chIdx:   byte0 & CHIDX_MASK,
    isRec:   (byte0 & ISREC_BIT) !== 0,
    seqNum:  view.getUint32(1, true),
    frameTs: view.getUint32(5, true),
  };
}
