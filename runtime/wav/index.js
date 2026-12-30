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

/** @typedef {'8000-mono'|'44100-mono'|'44100-stereo'|'48000-mono'|'48000-stereo'} Pcm16Profile */
/**
 * @param {Pcm16Profile} profile
 * @param {8000|44100|48000} sampleRate
 * @param {1|2} channels
 * @param {1024|8192} maxFrames
 */
function format(profile, sampleRate, channels, maxFrames) {
  const alignment = 2 * channels;
  return Object.freeze({ profile, sampleRate, channels, maxFrames, alignment,
    byteRate: sampleRate * alignment, maxBytes: HEADER + maxFrames * alignment });
}

// Only trusted constants enter rate and allocation arithmetic.
const legacy = format('8000-mono', 8000, 1, MAX_SAMPLES);
const formats = Object.freeze([
  legacy,
  format('44100-mono', 44100, 1, 8192),
  format('44100-stereo', 44100, 2, 8192),
  format('48000-mono', 48000, 1, 8192),
  format('48000-stereo', 48000, 2, 8192),
]);
const maxFile = Math.max(...formats.map(f => f.maxBytes));

function encodeWav(samples) {
  return encodePcm16Wav(legacy.profile, samples);
}

/** @param {Pcm16Profile} profile @param {readonly number[]} samples */
function encodePcm16Wav(profile, samples) {
  const f = formats.find(item => item.profile === profile);
  if (!f) throw new WavFault('UnsupportedFormat');
  if (types.isProxy(samples) || !Array.isArray(samples)) throw new WavFault('SampleType');
  const count = samples.length;
  if (!count || count > f.channels * f.maxFrames) throw new WavFault('SampleLimit');
  if (count % f.channels) throw new WavFault('DataSize');
  const out = Buffer.alloc(HEADER + count * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(out.length - 8, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(f.channels, 22);
  out.writeUInt32LE(f.sampleRate, 24);
  out.writeUInt32LE(f.byteRate, 28);
  out.writeUInt16LE(f.alignment, 32);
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
  return decode(bytes, true).samples;
}

/** @param {Uint8Array} bytes */
function decodePcm16Wav(bytes) {
  return decode(bytes, false);
}

function decode(bytes, legacyOnly) {
  if (!types.isUint8Array(bytes) || types.isSharedArrayBuffer(bufferOf.call(bytes))) {
    throw new WavFault('InputType');
  }
  const size = lengthOf.call(bytes);
  if (size > (legacyOnly ? MAX_BYTES : maxFile)) throw new WavFault('ByteLimit');
  if (size < HEADER) throw new WavFault('TruncatedHeader');
  // Copy only the supplied view, ignoring shadowed length, iterator and buffer.
  const data = Buffer.alloc(size);
  data.set(bytes);
  if (data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WAVE') {
    throw new WavFault('InvalidWave');
  }
  if (data.readUInt32LE(4) !== size - 8) throw new WavFault('RiffSize');
  const channels = data.readUInt16LE(22);
  const sampleRate = data.readUInt32LE(24);
  const f = formats.find(item => item.channels === channels && item.sampleRate === sampleRate);
  if (!f || (legacyOnly && f !== legacy) ||
      data.toString('latin1', 12, 16) !== 'fmt ' || data.readUInt32LE(16) !== 16 ||
      data.readUInt16LE(20) !== 1 || data.readUInt32LE(28) !== f.byteRate ||
      data.readUInt16LE(32) !== f.alignment || data.readUInt16LE(34) !== 16 ||
      data.toString('latin1', 36, 40) !== 'data') {
    throw new WavFault('UnsupportedFormat');
  }
  if (size > f.maxBytes) throw new WavFault('ByteLimit');
  const payload = size - HEADER;
  if (!payload || payload % f.alignment || data.readUInt32LE(40) !== payload) throw new WavFault('DataSize');
  const samples = [];
  for (let i = HEADER; i < size; i += 2) samples.push(data.readInt16LE(i));
  return Object.freeze({ profile: f.profile, sampleRate, channels,
    frames: payload / f.alignment, samples: Object.freeze(samples) });
}

module.exports = { encodeWav, decodeWav, WavFault, MAX_SAMPLES, MAX_BYTES,
  encodePcm16Wav, decodePcm16Wav, PCM16_FORMATS: formats };
