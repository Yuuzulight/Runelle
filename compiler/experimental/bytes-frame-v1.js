'use strict';

// Private diagnostic snapshot storage contract. No native execution,
// pointer argument, public memory ABI, or ordinary compiler entry point.
const { types } = require('node:util');
const { Fault } = require('../../runelle/check');
const { snapshotInput, MAX_BYTES } = require('../../runelle/pure');
const { lower, model, verify } = require('./bytes-ir-v1');
const VERSION = 1;
const HEADER = 8;
const FRAME_BYTES = HEADER + MAX_BYTES;
const typedProto = Object.getPrototypeOf(Uint8Array.prototype);
const slot = (name,view) => Object.getOwnPropertyDescriptor(typedProto,name).get.call(view);
const invalid = () => { throw new Fault('InvalidBytesFrame'); };

function encodeFrame(input) {
  const frame = new Uint8Array(FRAME_BYTES);
  const h = new DataView(frame.buffer);
  h.setUint32(0,VERSION,true);
  if (input === undefined) {
    h.setInt32(4,-1,true);
    return frame;
  }
  const snapshot = snapshotInput(true,input);
  h.setInt32(4,snapshot.length,true);
  frame.set(snapshot,HEADER);
  return frame;
}

// The receiver owns one fixed storage copy before inspecting any header.
// Never reads an external pointer, overridden length, or user iterator.
function openFrame(frame) {
  if (!types.isUint8Array(frame) ||
      types.isSharedArrayBuffer(slot('buffer',frame)) ||
      slot('length',frame) !== FRAME_BYTES) invalid();
  const storage = new Uint8Array(FRAME_BYTES);
  try { storage.set(frame); } catch { invalid(); }
  const h = new DataView(storage.buffer);
  if (h.getUint32(0,true) !== VERSION) invalid();
  const length = h.getInt32(4,true);
  if (length < -1 || length > MAX_BYTES) invalid();
  const present = length >= 0;
  for (let i=HEADER+Math.max(0,length);i<FRAME_BYTES;i++)
    if (storage[i] !== 0) invalid();
  // No access to the owner storage escapes. model() snapshots a fresh
  // view again per invocation and independently re-verifies the IR.
  return Object.freeze({
    execute(wire) {
      return model(wire,present ? storage.subarray(HEADER,HEADER+length) : undefined);
    }
  });
}

// Source/IR validation precedes public input inspection, just as the
// interpreter does. Malformed frames are protocol errors, not language faults.
function executeFrame(source,frame) {
  const wire = lower(source);
  return openFrame(frame).execute(wire);
}
function prepare(source,input) {
  const wire = lower(source);
  const owner = openFrame(encodeFrame(input));
  return Object.freeze({ execute: () => owner.execute(wire) });
}
function executeWire(wire,frame) {
  verify(wire);
  return openFrame(frame).execute(wire);
}
module.exports = { encodeFrame,openFrame,executeFrame,executeWire,prepare,FRAME_BYTES };
