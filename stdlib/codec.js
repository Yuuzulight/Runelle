'use strict';

const crypto = require('node:crypto');
const { StdlibFault } = require('./errors');

const FRAME_MAGIC = Buffer.from([0x52, 0x4E, 0x4C, 0x31]); // "RNL1"
const FRAME_VERSION = 1;
const FRAME_HEADER_BYTES = 20;
const MODE_RAW = 0;
const MODE_RLE = 1;
const CHECKSUM_CRC32 = 0;
const CHECKSUM_SHA256 = 1;

const DEFAULT_CODEC_LIMITS = Object.freeze({
  maxInputBytes: 262144,
  maxOutputBytes: 1048576,
  maxExpansionRatio: 16,
});

// Precompute IEEE 802.3 CRC-32 lookup table (polynomial 0xEDB88320).
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function resolveCodecLimits(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new StdlibFault('CodecOption', 'options must be a plain object');
  }
  const merged = { ...DEFAULT_CODEC_LIMITS, ...options };
  for (const key of ['maxInputBytes', 'maxOutputBytes']) {
    if (!Number.isInteger(merged[key]) || merged[key] < 0 || merged[key] > 67108864) {
      throw new StdlibFault('CodecOption', `invalid limit for ${key}`, { option: key });
    }
  }
  if (typeof merged.maxExpansionRatio !== 'number' || !Number.isFinite(merged.maxExpansionRatio) ||
      merged.maxExpansionRatio < 1 || merged.maxExpansionRatio > 1024) {
    throw new StdlibFault('CodecOption', 'maxExpansionRatio must be a finite number in [1, 1024]');
  }
  return merged;
}

// Snapshot caller bytes into a freshly allocated owned Buffer AFTER checking maxInputBytes,
// so shared/resizable backing buffers cannot mutate or shrink between validation and decoding.
function snapshotBytes(input, maxInputBytes, name = 'input') {
  if (!(input instanceof Uint8Array)) {
    throw new StdlibFault('CodecType', `${name} must be a Buffer or Uint8Array`);
  }
  const len = input.byteLength;
  if (len > maxInputBytes) {
    throw new StdlibFault('CodecInputLimit', `${name} exceeds maxInputBytes (${maxInputBytes})`, {
      limit: maxInputBytes,
      actual: len,
    });
  }
  const owned = Buffer.alloc(len);
  if (len > 0) {
    owned.set(new Uint8Array(input.buffer, input.byteOffset, len));
  }
  return owned;
}

// --- Offline Deterministic Checksums ---

function sha256Bytes(input, options = {}) {
  const opts = resolveCodecLimits(options);
  const buf = snapshotBytes(input, opts.maxInputBytes);
  return crypto.createHash('sha256').update(buf).digest();
}

function sha256Hex(input, options = {}) {
  return sha256Bytes(input, options).toString('hex');
}

function verifySha256(input, expectedHex, options = {}) {
  if (typeof expectedHex !== 'string' || !/^[0-9a-f]{64}$/.test(expectedHex)) {
    throw new StdlibFault('CodecDigestFormat', 'expected SHA-256 must be 64 lowercase hex characters');
  }
  const actual = sha256Bytes(input, options);
  const expected = Buffer.from(expectedHex, 'hex');
  return crypto.timingSafeEqual(actual, expected);
}

function crc32Raw(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function crc32(input, options = {}) {
  const opts = resolveCodecLimits(options);
  const buf = snapshotBytes(input, opts.maxInputBytes);
  return crc32Raw(buf);
}

function crc32Hex(input, options = {}) {
  return crc32(input, options).toString(16).padStart(8, '0');
}

function verifyCrc32(input, expected, options = {}) {
  if (typeof expected === 'number') {
    if (!Number.isInteger(expected) || expected < 0 || expected > 0xFFFFFFFF) {
      throw new StdlibFault('CodecDigestFormat', 'expected CRC32 must be uint32 or 8-char lowercase hex');
    }
    return crc32(input, options) === (expected >>> 0);
  }
  if (typeof expected === 'string') {
    if (!/^[0-9a-f]{8}$/.test(expected)) {
      throw new StdlibFault('CodecDigestFormat', 'expected CRC32 hex must be 8 lowercase hex characters');
    }
    return crc32Hex(input, options) === expected;
  }
  throw new StdlibFault('CodecDigestFormat', 'expected CRC32 must be uint32 or 8-char lowercase hex');
}

// --- Bounded Deterministic RLE Codec ---
// Packet header byte h:
//   0x00..0x7F => literal run of (h + 1) bytes (1..128 bytes follow)
//   0x80..0xFF => repeat run of (h - 0x80 + 2) copies (2..129 copies of next 1 byte)

function encodeRleFromOwned(src, opts) {
  if (src.length === 0) return Buffer.alloc(0);

  // Cap repeat-packet length so encoded output stays within opts.maxExpansionRatio
  // (a 2-byte repeat packet expanding to maxRun bytes has ratio maxRun / 2 <= maxExpansionRatio).
  const maxRunByRatio = Math.floor(opts.maxExpansionRatio * 2);
  const maxRun = Math.min(129, Math.max(0, maxRunByRatio));
  const useRepeat = maxRun >= 3;

  const out = [];
  let i = 0;
  while (i < src.length) {
    let run = 1;
    if (useRepeat) {
      while (i + run < src.length && run < maxRun && src[i + run] === src[i]) {
        run++;
      }
    }
    if (useRepeat && run >= 3) {
      if (out.length + 2 > opts.maxOutputBytes) {
        throw new StdlibFault('CodecOutputLimit', `encoded output exceeds maxOutputBytes (${opts.maxOutputBytes})`);
      }
      out.push(0x80 | (run - 2), src[i]);
      i += run;
    } else {
      const litStart = i;
      const maxLit = Math.min(128, opts.maxOutputBytes - out.length - 1);
      if (maxLit <= 0) {
        throw new StdlibFault('CodecOutputLimit', `encoded output exceeds maxOutputBytes (${opts.maxOutputBytes})`);
      }
      while (i < src.length && (i - litStart) < maxLit) {
        if (useRepeat && i + 2 < src.length && src[i] === src[i + 1] && src[i] === src[i + 2]) {
          break;
        }
        i++;
      }
      const litLen = i - litStart;
      if (out.length + 1 + litLen > opts.maxOutputBytes) {
        throw new StdlibFault('CodecOutputLimit', `encoded output exceeds maxOutputBytes (${opts.maxOutputBytes})`);
      }
      out.push(litLen - 1);
      for (let j = litStart; j < i; j++) out.push(src[j]);
    }
  }
  return Buffer.from(out);
}

function encodeRle(input, options = {}) {
  const opts = resolveCodecLimits(options);
  const src = snapshotBytes(input, opts.maxInputBytes);
  return encodeRleFromOwned(src, opts);
}

function decodeRleFromOwned(src, opts) {
  if (src.length === 0) return Buffer.alloc(0);

  const maxAllowedByRatio = Math.floor(Math.max(src.length, 1) * opts.maxExpansionRatio);
  const hardCap = Math.min(opts.maxOutputBytes, maxAllowedByRatio);

  // First pass: validate structure and exact output length fail-closed without allocating.
  let pos = 0;
  let totalOut = 0;
  while (pos < src.length) {
    const header = src[pos++];
    if ((header & 0x80) === 0) {
      const count = header + 1;
      if (pos + count > src.length) {
        throw new StdlibFault('CodecTruncated', 'truncated RLE literal packet');
      }
      totalOut += count;
      pos += count;
    } else {
      const count = (header & 0x7F) + 2;
      if (pos >= src.length) {
        throw new StdlibFault('CodecTruncated', 'truncated RLE repeat packet');
      }
      totalOut += count;
      pos += 1;
    }
    if (totalOut > opts.maxOutputBytes) {
      throw new StdlibFault('CodecOutputLimit', `decoded size exceeds maxOutputBytes (${opts.maxOutputBytes})`, {
        limit: opts.maxOutputBytes,
        actual: totalOut,
      });
    }
    if (totalOut > maxAllowedByRatio) {
      throw new StdlibFault('CodecBomb', `decoded expansion exceeds maxExpansionRatio (${opts.maxExpansionRatio})`, {
        maxExpansionRatio: opts.maxExpansionRatio,
        inputBytes: src.length,
        outputBytes: totalOut,
      });
    }
  }

  // Second pass: allocate zero-initialized exact buffer and materialize from owned snapshot.
  const out = Buffer.alloc(totalOut);
  pos = 0;
  let dst = 0;
  while (pos < src.length) {
    const header = src[pos++];
    if ((header & 0x80) === 0) {
      const count = header + 1;
      src.copy(out, dst, pos, pos + count);
      pos += count;
      dst += count;
    } else {
      const count = (header & 0x7F) + 2;
      const value = src[pos++];
      out.fill(value, dst, dst + count);
      dst += count;
    }
  }
  if (dst !== totalOut || dst > hardCap) {
    throw new StdlibFault('CodecLengthMismatch', 'decoded length mismatch');
  }
  return out;
}

function decodeRle(input, options = {}) {
  const opts = resolveCodecLimits(options);
  const src = snapshotBytes(input, opts.maxInputBytes);
  return decodeRleFromOwned(src, opts);
}

// --- Bounded Framed Byte-Codec ---
// Header (20 bytes):
//   [0..3]   Magic "RNL1"
//   [4]      Version (1)
//   [5]      Mode (0=raw, 1=rle)
//   [6..7]   Flags uint16 BE (0=crc32 trailer, 1=sha256 trailer)
//   [8..11]  Uncompressed length uint32 BE
//   [12..15] Payload length uint32 BE
//   [16..19] Header CRC32 uint32 BE over bytes [0..15]
// Body:
//   [20 .. 20+payloadLen-1] Payload
// Trailer:
//   4 bytes CRC32 (if flags==0) or 32 bytes SHA-256 (if flags==1) over uncompressed bytes

function encodeFrame(input, options = {}) {
  const opts = resolveCodecLimits(options);
  const modeOpt = options.mode ?? 'auto';
  const checksumOpt = options.checksum ?? 'sha256';
  if (!['auto', 'raw', 'rle'].includes(modeOpt)) {
    throw new StdlibFault('CodecOption', `unsupported frame mode: ${modeOpt}`);
  }
  if (!['crc32', 'sha256'].includes(checksumOpt)) {
    throw new StdlibFault('CodecOption', `unsupported checksum mode: ${checksumOpt}`);
  }

  const flags = checksumOpt === 'sha256' ? CHECKSUM_SHA256 : CHECKSUM_CRC32;
  const trailerLen = flags === CHECKSUM_SHA256 ? 32 : 4;
  const maxPayloadBytes = opts.maxOutputBytes - FRAME_HEADER_BYTES - trailerLen;
  if (maxPayloadBytes < 0) {
    throw new StdlibFault('CodecOutputLimit', `maxOutputBytes (${opts.maxOutputBytes}) cannot fit frame overhead`);
  }

  const src = snapshotBytes(input, opts.maxInputBytes);

  let modeByte = MODE_RAW;
  let payload = src;

  if (modeOpt === 'raw') {
    if (src.length > maxPayloadBytes) {
      throw new StdlibFault('CodecOutputLimit', `raw frame exceeds maxOutputBytes (${opts.maxOutputBytes})`);
    }
  } else if (modeOpt === 'rle') {
    const rle = encodeRleFromOwned(src, {
      ...opts,
      maxOutputBytes: maxPayloadBytes,
    });
    modeByte = MODE_RLE;
    payload = rle;
  } else {
    // modeOpt === 'auto': enforce caller's maxPayloadBytes incrementally;
    // only pick RLE if it is strictly smaller than raw and fits within maxPayloadBytes.
    const rleBudget = src.length <= maxPayloadBytes
      ? Math.max(0, src.length - 1)
      : maxPayloadBytes;
    let rle = null;
    try {
      rle = encodeRleFromOwned(src, {
        ...opts,
        maxOutputBytes: rleBudget,
      });
    } catch (err) {
      if (!(err instanceof StdlibFault && err.code === 'CodecOutputLimit')) throw err;
      if (src.length > maxPayloadBytes) throw err;
    }
    if (rle !== null && rle.length < src.length &&
        src.length <= Math.floor(Math.max(rle.length, 1) * opts.maxExpansionRatio)) {
      modeByte = MODE_RLE;
      payload = rle;
    } else if (src.length > maxPayloadBytes) {
      throw new StdlibFault('CodecOutputLimit', `frame exceeds maxOutputBytes (${opts.maxOutputBytes})`);
    }
  }

  if (src.length > Math.floor(Math.max(payload.length, 1) * opts.maxExpansionRatio)) {
    throw new StdlibFault('CodecBomb', `encoded frame exceeds maxExpansionRatio (${opts.maxExpansionRatio})`);
  }

  const trailer = flags === CHECKSUM_SHA256
    ? crypto.createHash('sha256').update(src).digest()
    : (() => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(crc32Raw(src), 0);
      return b;
    })();

  const totalLen = FRAME_HEADER_BYTES + payload.length + trailer.length;
  if (totalLen > opts.maxOutputBytes) {
    throw new StdlibFault('CodecOutputLimit', `frame exceeds maxOutputBytes (${opts.maxOutputBytes})`);
  }

  const frame = Buffer.alloc(totalLen);
  FRAME_MAGIC.copy(frame, 0);
  frame[4] = FRAME_VERSION;
  frame[5] = modeByte;
  frame.writeUInt16BE(flags, 6);
  frame.writeUInt32BE(src.length >>> 0, 8);
  frame.writeUInt32BE(payload.length >>> 0, 12);
  frame.writeUInt32BE(crc32Raw(frame.subarray(0, 16)), 16);
  payload.copy(frame, FRAME_HEADER_BYTES);
  trailer.copy(frame, FRAME_HEADER_BYTES + payload.length);
  return frame;
}

function decodeFrame(input, options = {}) {
  const opts = resolveCodecLimits(options);
  const frame = snapshotBytes(input, opts.maxInputBytes, 'frame');
  if (frame.length < FRAME_HEADER_BYTES + 4) {
    throw new StdlibFault('CodecTruncated', 'frame shorter than minimum header + trailer');
  }
  if (!frame.subarray(0, 4).equals(FRAME_MAGIC)) {
    throw new StdlibFault('CodecFormat', 'invalid frame magic');
  }
  if (frame[4] !== FRAME_VERSION) {
    throw new StdlibFault('CodecFormat', `unsupported frame version: ${frame[4]}`);
  }
  const modeByte = frame[5];
  if (modeByte !== MODE_RAW && modeByte !== MODE_RLE) {
    throw new StdlibFault('CodecFormat', `unsupported frame mode byte: ${modeByte}`);
  }
  const flags = frame.readUInt16BE(6);
  if (flags !== CHECKSUM_CRC32 && flags !== CHECKSUM_SHA256) {
    throw new StdlibFault('CodecFormat', `unsupported frame flags: ${flags}`);
  }
  const declaredHeaderCrc = frame.readUInt32BE(16);
  const actualHeaderCrc = crc32Raw(frame.subarray(0, 16));
  if (declaredHeaderCrc !== actualHeaderCrc) {
    throw new StdlibFault('CodecChecksum', 'frame header CRC32 mismatch');
  }

  const uncompressedLen = frame.readUInt32BE(8);
  const payloadLen = frame.readUInt32BE(12);
  const trailerLen = flags === CHECKSUM_SHA256 ? 32 : 4;
  const expectedFrameLen = FRAME_HEADER_BYTES + payloadLen + trailerLen;

  if (frame.length < expectedFrameLen) {
    throw new StdlibFault('CodecTruncated', 'frame payload or trailer is truncated');
  }
  if (frame.length > expectedFrameLen) {
    throw new StdlibFault('CodecFormat', 'trailing bytes after frame');
  }

  // Enforce bomb & size caps BEFORE decoding or allocating output!
  if (uncompressedLen > opts.maxOutputBytes) {
    throw new StdlibFault('CodecOutputLimit', `declared output exceeds maxOutputBytes (${opts.maxOutputBytes})`, {
      limit: opts.maxOutputBytes,
      declared: uncompressedLen,
    });
  }
  const ratioBasis = Math.max(payloadLen, 1);
  if (uncompressedLen > Math.floor(ratioBasis * opts.maxExpansionRatio)) {
    throw new StdlibFault('CodecBomb', `declared expansion exceeds maxExpansionRatio (${opts.maxExpansionRatio})`, {
      maxExpansionRatio: opts.maxExpansionRatio,
      payloadBytes: payloadLen,
      declaredOutputBytes: uncompressedLen,
    });
  }

  const payload = frame.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + payloadLen);
  const trailer = frame.subarray(FRAME_HEADER_BYTES + payloadLen, expectedFrameLen);

  let output;
  if (modeByte === MODE_RAW) {
    if (payloadLen !== uncompressedLen) {
      throw new StdlibFault('CodecLengthMismatch', 'raw frame payload length does not match declared length');
    }
    output = Buffer.from(payload);
  } else {
    output = decodeRleFromOwned(payload, opts);
    if (output.length !== uncompressedLen) {
      throw new StdlibFault('CodecLengthMismatch', 'decoded RLE length does not match declared length');
    }
  }

  if (flags === CHECKSUM_SHA256) {
    const actualDigest = crypto.createHash('sha256').update(output).digest();
    if (!crypto.timingSafeEqual(actualDigest, trailer)) {
      throw new StdlibFault('CodecChecksum', 'frame SHA-256 digest mismatch');
    }
  } else {
    const expectedCrc = trailer.readUInt32BE(0);
    if (crc32Raw(output) !== expectedCrc) {
      throw new StdlibFault('CodecChecksum', 'frame CRC32 mismatch');
    }
  }

  return {
    data: output,
    mode: modeByte === MODE_RLE ? 'rle' : 'raw',
    checksum: flags === CHECKSUM_SHA256 ? 'sha256' : 'crc32',
    uncompressedLength: uncompressedLen,
    payloadLength: payloadLen,
  };
}

module.exports = {
  DEFAULT_CODEC_LIMITS,
  FRAME_MAGIC,
  FRAME_VERSION,
  sha256Bytes,
  sha256Hex,
  verifySha256,
  crc32,
  crc32Hex,
  verifyCrc32,
  encodeRle,
  decodeRle,
  encodeFrame,
  decodeFrame,
};
