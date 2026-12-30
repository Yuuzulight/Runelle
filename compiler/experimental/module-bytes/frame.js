'use strict';

// Owned Version-1 Bytes Snapshot Frame (264 bytes):
//   [0..4)   u32 LE version = 1
//   [4..8)   i32 LE length  (-1 = missing input, 0..256 = byte count)
//   [8..264) u8  data[256]  (trailing padding bytes after max(0, length) must be 0)
const { types } = require('node:util');
const { Fault } = require('../../../runelle/check');
const { snapshotInput, MAX_BYTES } = require('../../../runelle/pure');

const VERSION = 1;
const HEADER = 8;
const FRAME_BYTES = HEADER + MAX_BYTES; // 264
const typedProto = Object.getPrototypeOf(Uint8Array.prototype);
const slot = (name, view) => Object.getOwnPropertyDescriptor(typedProto, name).get.call(view);
const invalid = () => { throw new Fault('InvalidBytesFrame'); };

function encodeFrame(input) {
  const frame = new Uint8Array(FRAME_BYTES);
  const h = new DataView(frame.buffer);
  h.setUint32(0, VERSION, true);
  if (input === undefined) {
    h.setInt32(4, -1, true);
    return frame;
  }
  const snapshot = snapshotInput(true, input);
  h.setInt32(4, snapshot.length, true);
  frame.set(snapshot, HEADER);
  return frame;
}

// Validate and copy a caller-supplied 264-byte frame into freshly owned storage.
// Rejects non-Uint8Array, SharedArrayBuffer, detached buffers, wrong lengths,
// unsupported version, out-of-range length, and nonzero trailing padding.
function validateFrame(frame) {
  if (!types.isUint8Array(frame)) invalid();
  let buffer, byteLength;
  try {
    buffer = slot('buffer', frame);
    byteLength = slot('length', frame);
  } catch {
    invalid();
  }
  if (types.isSharedArrayBuffer(buffer) || byteLength !== FRAME_BYTES) invalid();
  const storage = new Uint8Array(FRAME_BYTES);
  try { storage.set(frame); } catch { invalid(); }
  const h = new DataView(storage.buffer);
  if (h.getUint32(0, true) !== VERSION) invalid();
  const length = h.getInt32(4, true);
  if (length < -1 || length > MAX_BYTES) invalid();
  const padStart = HEADER + Math.max(0, length);
  for (let i = padStart; i < FRAME_BYTES; i++) {
    if (storage[i] !== 0) invalid();
  }
  return { storage, length, present: length >= 0 };
}

function openFrame(frame) {
  const { storage, length, present } = validateFrame(frame);
  return Object.freeze({
    length,
    present,
    // Return a fresh copy so external callers can never mutate owner storage.
    bytes() {
      const copy = new Uint8Array(FRAME_BYTES);
      copy.set(storage);
      return copy;
    },
    slice() {
      if (!present) throw new Fault('MissingInput');
      return storage.slice(HEADER, HEADER + length);
    },
    // Returns undefined when length === -1, otherwise a fresh Uint8Array copy.
    inputOrUndefined() {
      return present ? storage.slice(HEADER, HEADER + length) : undefined;
    },
  });
}

module.exports = { VERSION, HEADER, FRAME_BYTES, MAX_BYTES, encodeFrame, validateFrame, openFrame };
