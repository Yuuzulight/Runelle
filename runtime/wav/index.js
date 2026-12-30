'use strict';

const { types } = require('node:util');

const MAX_SAMPLES = 1024;
const HEADER = 44;
const MAX_BYTES = HEADER + 2 * MAX_SAMPLES;
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const lengthOf = Object.getOwnPropertyDescriptor(typedArray, 'length').get;
const bufferOf = Object.getOwnPropertyDescriptor(typedArray, 'buffer').get;

class WavFault extends Error {
  constructor(code) {
    super(code);
    this.name = 'WavFault';
    this.code = code;
  }
}

function encodeWav(samples) {
  if (types.isProxy(samples) || !Array.isArray(samples)) throw new WavFault('SampleType');
  const count = samples.length;
  if (!count || count > MAX_SAMPLES) throw new WavFault('SampleLimit');
  const out = Buffer.alloc(HEADER + count * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(out.length - 8, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(8000, 24);
  out.writeUInt32LE(16000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    const value = Object.getOwnPropertyDescriptor(samples, i)?.value;
    if (!Number.isInteger(value) || value < -32768 || value > 32767) {
      throw new WavFault('InvalidSample');
    }
    out.writeInt16LE(value, HEADER + 2 * i);
  }
  return out;
}

function decodeWav(bytes) {
  if (!types.isUint8Array(bytes) || types.isSharedArrayBuffer(bufferOf.call(bytes))) {
    throw new WavFault('InputType');
  }
  const size = lengthOf.call(bytes);
  if (size > MAX_BYTES) throw new WavFault('ByteLimit');
  if (size < HEADER) throw new WavFault('TruncatedHeader');
  // Copy only the supplied view, ignoring shadowed length, iterator and buffer.
  const data = Buffer.alloc(size);
  data.set(bytes);
  if (data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WAVE') {
    throw new WavFault('InvalidWave');
  }
  if (data.readUInt32LE(4) !== size - 8) throw new WavFault('RiffSize');
  if (data.toString('latin1', 12, 16) !== 'fmt ' || data.readUInt32LE(16) !== 16 ||
      data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== 1 ||
      data.readUInt32LE(24) !== 8000 || data.readUInt32LE(28) !== 16000 ||
      data.readUInt16LE(32) !== 2 || data.readUInt16LE(34) !== 16 ||
      data.toString('latin1', 36, 40) !== 'data') {
    throw new WavFault('UnsupportedFormat');
  }
  const payload = size - HEADER;
  if (!payload || payload % 2 || data.readUInt32LE(40) !== payload) throw new WavFault('DataSize');
  const samples = [];
  for (let i = HEADER; i < size; i += 2) samples.push(data.readInt16LE(i));
  return Object.freeze(samples);
}

module.exports = { encodeWav, decodeWav, WavFault, MAX_SAMPLES, MAX_BYTES };
