'use strict';

const { isUtf8 } = require('node:buffer');
const { StdlibFault } = require('./errors');

const DEFAULT_LIMITS = Object.freeze({
  maxBytes: 262144,
  maxDepth: 32,
  maxKeys: 4096,
  maxNodes: 16384,
  maxArrayLength: 4096,
  maxStringBytes: 65536,
  safeIntegersOnly: false,
  minNumber: -Number.MAX_VALUE,
  maxNumber: Number.MAX_VALUE,
});

function resolveOptions(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new StdlibFault('JsonOption', 'options must be a plain object');
  }
  const merged = { ...DEFAULT_LIMITS, ...options };
  for (const key of ['maxBytes', 'maxDepth', 'maxKeys', 'maxNodes', 'maxArrayLength', 'maxStringBytes']) {
    const val = merged[key];
    if (!Number.isInteger(val) || val < 0 || val > 67108864) {
      throw new StdlibFault('JsonOption', `invalid limit for ${key}`, { option: key });
    }
  }
  if (typeof merged.safeIntegersOnly !== 'boolean') {
    throw new StdlibFault('JsonOption', 'safeIntegersOnly must be a boolean', { option: 'safeIntegersOnly' });
  }
  if (typeof merged.minNumber !== 'number' || !Number.isFinite(merged.minNumber) ||
      typeof merged.maxNumber !== 'number' || !Number.isFinite(merged.maxNumber) ||
      merged.minNumber > merged.maxNumber) {
    throw new StdlibFault('JsonOption', 'invalid numeric range bounds');
  }
  if (merged.indent !== undefined) {
    if (!Number.isInteger(merged.indent) || merged.indent < 0 || merged.indent > 8) {
      throw new StdlibFault('JsonOption', 'indent must be an integer between 0 and 8', { option: 'indent' });
    }
  }
  return merged;
}

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      if (i + 1 >= str.length) return true;
      const next = str.charCodeAt(i + 1);
      if (next < 0xDC00 || next > 0xDFFF) return true;
      i++;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true;
    }
  }
  return false;
}

function decodeInput(input, maxBytes) {
  if (typeof input === 'string') {
    if (hasLoneSurrogate(input)) {
      throw new StdlibFault('JsonUtf8', 'input contains lone UTF-16 surrogate');
    }
    const byteLength = Buffer.byteLength(input, 'utf8');
    if (byteLength > maxBytes) {
      throw new StdlibFault('JsonLimit', `input exceeds maxBytes (${maxBytes})`, { limit: maxBytes, actual: byteLength });
    }
    return input;
  }
  if (input instanceof Uint8Array) {
    if (input.byteLength > maxBytes) {
      throw new StdlibFault('JsonLimit', `input exceeds maxBytes (${maxBytes})`, { limit: maxBytes, actual: input.byteLength });
    }
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    if (!isUtf8(buf)) {
      throw new StdlibFault('JsonUtf8', 'input is not valid UTF-8');
    }
    return buf.toString('utf8');
  }
  throw new StdlibFault('JsonType', 'input must be a UTF-8 string or Uint8Array');
}

function isHexDigit(code) {
  return (code >= 0x30 && code <= 0x39) ||
         (code >= 0x41 && code <= 0x46) ||
         (code >= 0x61 && code <= 0x66);
}

function parseJson(input, options = {}) {
  const opts = resolveOptions(options);
  const text = decodeInput(input, opts.maxBytes);
  const len = text.length;
  let pos = 0;
  let totalKeys = 0;
  let totalNodes = 0;

  function fail(code, message) {
    throw new StdlibFault(code, message, { offset: pos });
  }

  function skipWs() {
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D) pos++;
      else break;
    }
  }

  function countNode() {
    totalNodes++;
    if (totalNodes > opts.maxNodes) {
      fail('JsonLimit', `document exceeds maxNodes (${opts.maxNodes})`);
    }
  }

  function readHex4() {
    if (pos + 4 > len) fail('JsonSyntax', 'incomplete unicode escape');
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const c = text.charCodeAt(pos + i);
      if (!isHexDigit(c)) fail('JsonSyntax', 'invalid unicode escape digit');
      value = (value << 4) | (c <= 0x39 ? c - 0x30 : (c <= 0x46 ? c - 0x37 : c - 0x57));
    }
    pos += 4;
    return value;
  }

  function parseString() {
    if (text.charCodeAt(pos) !== 0x22) fail('JsonSyntax', 'expected string');
    pos++;
    let out = '';
    let utf8Bytes = 0;

    function pushCodePoint(cp) {
      if (cp <= 0x7F) utf8Bytes += 1;
      else if (cp <= 0x7FF) utf8Bytes += 2;
      else if (cp <= 0xFFFF) utf8Bytes += 3;
      else utf8Bytes += 4;
      if (utf8Bytes > opts.maxStringBytes) {
        fail('JsonLimit', `string exceeds maxStringBytes (${opts.maxStringBytes})`);
      }
      out += String.fromCodePoint(cp);
    }

    while (pos < len) {
      const c = text.charCodeAt(pos++);
      if (c === 0x22) return out;
      if (c < 0x20) fail('JsonSyntax', 'unescaped control character in string');
      if (c === 0x5C) {
        if (pos >= len) fail('JsonSyntax', 'unterminated escape sequence');
        const esc = text.charCodeAt(pos++);
        switch (esc) {
          case 0x22: pushCodePoint(0x22); break;
          case 0x5C: pushCodePoint(0x5C); break;
          case 0x2F: pushCodePoint(0x2F); break;
          case 0x62: pushCodePoint(0x08); break;
          case 0x66: pushCodePoint(0x0C); break;
          case 0x6E: pushCodePoint(0x0A); break;
          case 0x72: pushCodePoint(0x0D); break;
          case 0x74: pushCodePoint(0x09); break;
          case 0x75: {
            const hi = readHex4();
            if (hi >= 0xD800 && hi <= 0xDBFF) {
              if (pos + 2 > len || text.charCodeAt(pos) !== 0x5C || text.charCodeAt(pos + 1) !== 0x75) {
                fail('JsonUtf8', 'lone high surrogate escape');
              }
              pos += 2;
              const lo = readHex4();
              if (lo < 0xDC00 || lo > 0xDFFF) {
                fail('JsonUtf8', 'invalid low surrogate escape');
              }
              const cp = 0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00);
              pushCodePoint(cp);
            } else if (hi >= 0xDC00 && hi <= 0xDFFF) {
              fail('JsonUtf8', 'lone low surrogate escape');
            } else {
              pushCodePoint(hi);
            }
            break;
          }
          default:
            fail('JsonSyntax', 'invalid escape character');
        }
        continue;
      }
      if (c >= 0xD800 && c <= 0xDBFF) {
        if (pos >= len) fail('JsonUtf8', 'lone high surrogate');
        const lo = text.charCodeAt(pos++);
        if (lo < 0xDC00 || lo > 0xDFFF) fail('JsonUtf8', 'invalid surrogate pair');
        const cp = 0x10000 + ((c - 0xD800) << 10) + (lo - 0xDC00);
        pushCodePoint(cp);
      } else if (c >= 0xDC00 && c <= 0xDFFF) {
        fail('JsonUtf8', 'lone low surrogate');
      } else {
        pushCodePoint(c);
      }
    }
    fail('JsonSyntax', 'unterminated string');
  }

  function parseNumber() {
    const start = pos;
    let isFloat = false;
    if (text.charCodeAt(pos) === 0x2D) pos++;
    if (pos >= len) fail('JsonSyntax', 'invalid number');
    const first = text.charCodeAt(pos);
    if (first === 0x30) {
      pos++;
      if (pos < len) {
        const next = text.charCodeAt(pos);
        if (next >= 0x30 && next <= 0x39) fail('JsonSyntax', 'leading zeros are forbidden');
      }
    } else if (first >= 0x31 && first <= 0x39) {
      pos++;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos++;
        else break;
      }
    } else {
      fail('JsonSyntax', 'invalid number start');
    }
    if (pos < len && text.charCodeAt(pos) === 0x2E) {
      isFloat = true;
      pos++;
      const fracStart = pos;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos++;
        else break;
      }
      if (pos === fracStart) fail('JsonSyntax', 'missing fractional digits');
    }
    if (pos < len) {
      const e = text.charCodeAt(pos);
      if (e === 0x65 || e === 0x45) {
        isFloat = true;
        pos++;
        if (pos < len) {
          const sign = text.charCodeAt(pos);
          if (sign === 0x2B || sign === 0x2D) pos++;
        }
        const expStart = pos;
        while (pos < len) {
          const c = text.charCodeAt(pos);
          if (c >= 0x30 && c <= 0x39) pos++;
          else break;
        }
        if (pos === expStart) fail('JsonSyntax', 'missing exponent digits');
      }
    }
    const raw = text.slice(start, pos);
    const num = Number(raw);
    if (!Number.isFinite(num)) {
      fail('JsonNumberRange', `number out of finite IEEE-754 range: ${raw}`);
    }
    if (opts.safeIntegersOnly) {
      if (isFloat || !Number.isSafeInteger(num)) {
        fail('JsonNumberRange', `number is not a safe integer: ${raw}`);
      }
    } else if (!isFloat && raw.length >= 16) {
      // Reject integer literals that lose precision in binary64.
      const bi = BigInt(raw);
      if (bi < BigInt(Number.MIN_SAFE_INTEGER) || bi > BigInt(Number.MAX_SAFE_INTEGER)) {
        fail('JsonNumberRange', `integer exceeds safe IEEE-754 range: ${raw}`);
      }
    }
    const normalized = Object.is(num, -0) ? 0 : num;
    if (normalized < opts.minNumber || normalized > opts.maxNumber) {
      fail('JsonNumberRange', `number out of configured bounds: ${raw}`);
    }
    return normalized;
  }

  function parseArray(depth) {
    if (depth > opts.maxDepth) fail('JsonDepth', `nesting exceeds maxDepth (${opts.maxDepth})`);
    pos++; // '['
    skipWs();
    const arr = [];
    if (pos < len && text.charCodeAt(pos) === 0x5D) {
      pos++;
      return arr;
    }
    for (;;) {
      if (arr.length >= opts.maxArrayLength) {
        fail('JsonLimit', `array exceeds maxArrayLength (${opts.maxArrayLength})`);
      }
      arr.push(parseValue(depth + 1));
      skipWs();
      if (pos >= len) fail('JsonSyntax', 'unterminated array');
      const sep = text.charCodeAt(pos);
      if (sep === 0x5D) {
        pos++;
        return arr;
      }
      if (sep !== 0x2C) fail('JsonSyntax', 'expected comma or closing bracket');
      pos++;
      skipWs();
    }
  }

  function parseObject(depth) {
    if (depth > opts.maxDepth) fail('JsonDepth', `nesting exceeds maxDepth (${opts.maxDepth})`);
    pos++; // '{'
    skipWs();
    const obj = Object.create(null);
    const seen = new Set();
    if (pos < len && text.charCodeAt(pos) === 0x7D) {
      pos++;
      return obj;
    }
    for (;;) {
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x22) fail('JsonSyntax', 'expected object key string');
      const key = parseString();
      if (seen.has(key)) {
        throw new StdlibFault('JsonDuplicateKey', `duplicate object key: ${key}`, { key, offset: pos });
      }
      seen.add(key);
      totalKeys++;
      if (totalKeys > opts.maxKeys) {
        fail('JsonKeyLimit', `document exceeds maxKeys (${opts.maxKeys})`);
      }
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x3A) fail('JsonSyntax', 'expected colon after object key');
      pos++;
      const val = parseValue(depth + 1);
      Object.defineProperty(obj, key, { value: val, enumerable: true, writable: true, configurable: true });
      skipWs();
      if (pos >= len) fail('JsonSyntax', 'unterminated object');
      const sep = text.charCodeAt(pos);
      if (sep === 0x7D) {
        pos++;
        return obj;
      }
      if (sep !== 0x2C) fail('JsonSyntax', 'expected comma or closing brace');
      pos++;
    }
  }

  function parseValue(depth) {
    skipWs();
    if (pos >= len) fail('JsonSyntax', 'unexpected end of input');
    countNode();
    const c = text.charCodeAt(pos);
    if (c === 0x7B) return parseObject(depth);
    if (c === 0x5B) return parseArray(depth);
    if (c === 0x22) return parseString();
    if (c === 0x2D || (c >= 0x30 && c <= 0x39)) return parseNumber();
    if (c === 0x74 && text.startsWith('true', pos)) { pos += 4; return true; }
    if (c === 0x66 && text.startsWith('false', pos)) { pos += 5; return false; }
    if (c === 0x6E && text.startsWith('null', pos)) { pos += 4; return null; }
    fail('JsonSyntax', 'unexpected token');
  }

  const value = parseValue(1);
  skipWs();
  if (pos !== len) fail('JsonSyntax', 'trailing characters after JSON value');
  return value;
}

function escapeJsonString(str, maxStringBytes) {
  if (hasLoneSurrogate(str)) {
    throw new StdlibFault('JsonUtf8', 'string contains lone UTF-16 surrogate');
  }
  const utf8Bytes = Buffer.byteLength(str, 'utf8');
  if (utf8Bytes > maxStringBytes) {
    throw new StdlibFault('JsonLimit', `string exceeds maxStringBytes (${maxStringBytes})`, { limit: maxStringBytes, actual: utf8Bytes });
  }
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5C) out += '\\\\';
    else if (c === 0x08) out += '\\b';
    else if (c === 0x0C) out += '\\f';
    else if (c === 0x0A) out += '\\n';
    else if (c === 0x0D) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c < 0x20) out += '\\u' + c.toString(16).padStart(4, '0');
    else out += str[i];
  }
  out += '"';
  return out;
}

function compareKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalStringify(value, options = {}) {
  const opts = resolveOptions(options);
  const indentStep = opts.indent ?? 0;
  const active = new Set();
  let totalKeys = 0;
  let totalNodes = 0;
  let totalBytes = 0;

  function emit(chunk) {
    totalBytes += Buffer.byteLength(chunk, 'utf8');
    if (totalBytes > opts.maxBytes) {
      throw new StdlibFault('JsonLimit', `serialized output exceeds maxBytes (${opts.maxBytes})`, { limit: opts.maxBytes });
    }
    return chunk;
  }

  function serialize(val, depth) {
    totalNodes++;
    if (totalNodes > opts.maxNodes) {
      throw new StdlibFault('JsonLimit', `document exceeds maxNodes (${opts.maxNodes})`);
    }
    if (val === null) return emit('null');
    const t = typeof val;
    if (t === 'boolean') return emit(val ? 'true' : 'false');
    if (t === 'number') {
      if (!Number.isFinite(val)) {
        throw new StdlibFault('JsonNumberRange', 'non-finite number cannot be serialized to JSON');
      }
      if (opts.safeIntegersOnly && !Number.isSafeInteger(val)) {
        throw new StdlibFault('JsonNumberRange', 'number is not a safe integer');
      }
      const norm = Object.is(val, -0) ? 0 : val;
      if (norm < opts.minNumber || norm > opts.maxNumber) {
        throw new StdlibFault('JsonNumberRange', 'number out of configured bounds');
      }
      return emit(String(norm));
    }
    if (t === 'string') {
      return emit(escapeJsonString(val, opts.maxStringBytes));
    }
    if (t !== 'object') {
      throw new StdlibFault('JsonType', `unsupported JSON value type: ${t}`);
    }
    if (depth > opts.maxDepth) {
      throw new StdlibFault('JsonDepth', `nesting exceeds maxDepth (${opts.maxDepth})`);
    }
    if (active.has(val)) {
      throw new StdlibFault('JsonCycle', 'circular reference in JSON value');
    }
    active.add(val);
    try {
      if (Array.isArray(val)) {
        if (val.length > opts.maxArrayLength) {
          throw new StdlibFault('JsonLimit', `array exceeds maxArrayLength (${opts.maxArrayLength})`);
        }
        if (val.length === 0) return emit('[]');
        const parts = [];
        const pad = indentStep ? '\n' + ' '.repeat(indentStep * depth) : '';
        const closePad = indentStep ? '\n' + ' '.repeat(indentStep * (depth - 1)) : '';
        emit('[');
        for (let i = 0; i < val.length; i++) {
          if (i > 0) emit(',');
          if (pad) emit(pad);
          parts.push((i > 0 ? ',' : '') + pad + serialize(val[i], depth + 1));
        }
        if (closePad) emit(closePad);
        emit(']');
        return '[' + parts.join('') + closePad + ']';
      }
      const proto = Object.getPrototypeOf(val);
      if (proto !== null && proto !== Object.prototype) {
        throw new StdlibFault('JsonType', 'only plain objects and arrays can be serialized');
      }
      const keys = Object.keys(val).sort(compareKeys);
      totalKeys += keys.length;
      if (totalKeys > opts.maxKeys) {
        throw new StdlibFault('JsonKeyLimit', `document exceeds maxKeys (${opts.maxKeys})`);
      }
      if (keys.length === 0) return emit('{}');
      const parts = [];
      const pad = indentStep ? '\n' + ' '.repeat(indentStep * depth) : '';
      const closePad = indentStep ? '\n' + ' '.repeat(indentStep * (depth - 1)) : '';
      const sep = indentStep ? ': ' : ':';
      emit('{');
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (i > 0) emit(',');
        if (pad) emit(pad);
        const kStr = emit(escapeJsonString(k, opts.maxStringBytes));
        emit(sep);
        const vStr = serialize(val[k], depth + 1);
        parts.push((i > 0 ? ',' : '') + pad + kStr + sep + vStr);
      }
      if (closePad) emit(closePad);
      emit('}');
      return '{' + parts.join('') + closePad + '}';
    } finally {
      active.delete(val);
    }
  }

  return serialize(value, 1);
}

function canonicalizeJson(input, options = {}) {
  const parsed = parseJson(input, options);
  return canonicalStringify(parsed, options);
}

module.exports = {
  DEFAULT_LIMITS,
  parseJson,
  canonicalStringify,
  canonicalizeJson,
};
