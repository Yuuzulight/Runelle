'use strict';

const { emitPureBytesV1, prepareBytesScalarV1, decodeBytesScalarV1 } = require('./bytes-v1');

// A bounded diagnostic transport, not an exposed linear-memory or pointer ABI.
// The only witness of malformed wire framing is outside all language values
// and all reserved Bytes V1 fault codes.
const malformed = -(1n << 63n);

function packedRust(rust) {
  const names = Array.from({length:64},(_,i) => 'w' + i);
  return rust + '\n' +
    '#[no_mangle] pub extern "C" fn execute_bytes_packed_v1(len:i32,' +
    names.map(w => w + ':i32').join(',') + ')->i64 {\n' +
    'if !(-1..=256).contains(&len) { return i64::MIN }\n' +
    'let words = [' + names.join(',') + '];\n' +
    'let mut data = [0u8;256];\n' +
    'for (i,word) in words.into_iter().enumerate() {\n' +
    'data[i*4..i*4+4].copy_from_slice(&word.to_le_bytes());\n}\n' +
    'if len == -1 {\n' +
    'if data.iter().any(|v| *v != 0) { return i64::MIN }\n' +
    'return execute_bytes_v1(None)\n}\n' +
    'let size = len as usize;\n' +
    'if data[size..].iter().any(|v| *v != 0) { return i64::MIN }\n' +
    'execute_bytes_v1(Some(&data[..size]))\n}\n';
}

function emitPackedWasmBytesV1(source) {
  const { rust,resultType } = emitPureBytesV1(source);
  return Object.freeze({ rust: packedRust(rust),resultType });
}

function preparePackedWasmBytesV1(source,input) {
  const { rust,resultType,bytes } = prepareBytesScalarV1(source,input);
  const words = new Array(64).fill(0);
  for (const [i,b] of bytes.entries())
    words[i >>> 2] |= b << (8 * (i & 3)); // signed i32, little-endian
  return Object.freeze({ rust: packedRust(rust),resultType,
    args: Object.freeze([bytes.length,...words]) });
}

function decodePackedWasmBytesV1(raw,resultType) {
  if (raw === malformed) throw new Error('Invalid packed Bytes V1 payload');
  return decodeBytesScalarV1(raw,resultType);
}

module.exports = { emitPackedWasmBytesV1, preparePackedWasmBytesV1, decodePackedWasmBytesV1 };
