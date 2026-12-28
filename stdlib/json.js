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
    const len = input.byteLength;
    if (len > maxBytes) {
      throw new StdlibFault('JsonLimit', `input exceeds maxBytes (${maxBytes})`, { limit: maxBytes, actual: len });
    }
    // Snapshot into an owned Buffer so caller mutations cannot race validation/decode.
    const owned = Buffer.alloc(len);
    owned.set(new Uint8Array(input.buffer, input.byteOffset, len));
    if (!isUtf8(owned)) {
      throw new StdlibFault('JsonUtf8', 'input is not valid UTF-8');
    }
    return owned.toString('utf8');
  }
  throw new StdlibFault('JsonType', 'input must be a UTF-8 string or Uint8Array');
}

function isHexDigit(code) {
  return (code >= 0x30 && code <= 0x39) ||
         (code >= 0x41 && code <= 0x46) ||
         (code >= 0x61 && code <= 0x66);
}

// Fully iterative RFC 8259 parser: zero JS call-stack recursion (no RangeError at deep nesting).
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

  // Iterative state machine:
  // mode === 'value': expect any JSON value
  // mode === 'afterValue': we have a completed value to attach to top container (or root)
  // mode === 'objectKey': inside object after ',' expecting key string
  const stack = [];
  let mode = 'value';
  let currentValue;
  let hasRoot = false;

  for (;;) {
    if (mode === 'value') {
      skipWs();
      if (pos >= len) fail('JsonSyntax', 'unexpected end of input');
      countNode();
      const c = text.charCodeAt(pos);
      if (c === 0x5B) {
        const nextDepth = stack.length + 1;
        if (nextDepth > opts.maxDepth) {
          fail('JsonDepth', `nesting exceeds maxDepth (${opts.maxDepth})`);
        }
        pos++;
        skipWs();
        if (pos < len && text.charCodeAt(pos) === 0x5D) {
          pos++;
          currentValue = [];
          mode = 'afterValue';
          continue;
        }
        stack.push({ kind: 'array', value: [] });
        mode = 'value';
        continue;
      }
      if (c === 0x7B) {
        const nextDepth = stack.length + 1;
        if (nextDepth > opts.maxDepth) {
          fail('JsonDepth', `nesting exceeds maxDepth (${opts.maxDepth})`);
        }
        pos++;
        skipWs();
        if (pos < len && text.charCodeAt(pos) === 0x7D) {
          pos++;
          currentValue = Object.create(null);
          mode = 'afterValue';
          continue;
        }
        stack.push({ kind: 'object', value: Object.create(null), seen: new Set(), key: null });
        mode = 'objectKey';
        continue;
      }
      if (c === 0x22) {
        currentValue = parseString();
        mode = 'afterValue';
        continue;
      }
      if (c === 0x2D || (c >= 0x30 && c <= 0x39)) {
        currentValue = parseNumber();
        mode = 'afterValue';
        continue;
      }
      if (c === 0x74 && text.startsWith('true', pos)) {
        pos += 4;
        currentValue = true;
        mode = 'afterValue';
        continue;
      }
      if (c === 0x66 && text.startsWith('false', pos)) {
        pos += 5;
        currentValue = false;
        mode = 'afterValue';
        continue;
      }
      if (c === 0x6E && text.startsWith('null', pos)) {
        pos += 4;
        currentValue = null;
        mode = 'afterValue';
        continue;
      }
      fail('JsonSyntax', 'unexpected token');
    }

    if (mode === 'objectKey') {
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x22) {
        fail('JsonSyntax', 'expected object key string');
      }
      const frame = stack[stack.length - 1];
      const key = parseString();
      if (frame.seen.has(key)) {
        throw new StdlibFault('JsonDuplicateKey', `duplicate object key: ${key}`, { key, offset: pos });
      }
      frame.seen.add(key);
      totalKeys++;
      if (totalKeys > opts.maxKeys) {
        fail('JsonKeyLimit', `document exceeds maxKeys (${opts.maxKeys})`);
      }
      skipWs();
      if (pos >= len || text.charCodeAt(pos) !== 0x3A) {
        fail('JsonSyntax', 'expected colon after object key');
      }
      pos++;
      frame.key = key;
      mode = 'value';
      continue;
    }

    // mode === 'afterValue'
    if (stack.length === 0) {
      hasRoot = true;
      break;
    }
    const frame = stack[stack.length - 1];
    if (frame.kind === 'array') {
      if (frame.value.length >= opts.maxArrayLength) {
        fail('JsonLimit', `array exceeds maxArrayLength (${opts.maxArrayLength})`);
      }
      frame.value.push(currentValue);
      skipWs();
      if (pos >= len) fail('JsonSyntax', 'unterminated array');
      const sep = text.charCodeAt(pos);
      if (sep === 0x5D) {
        pos++;
        stack.pop();
        currentValue = frame.value;
        mode = 'afterValue';
        continue;
      }
      if (sep !== 0x2C) fail('JsonSyntax', 'expected comma or closing bracket');
      pos++;
      mode = 'value';
      continue;
    }
    // object frame
    Object.defineProperty(frame.value, frame.key, {
      value: currentValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    frame.key = null;
    skipWs();
    if (pos >= len) fail('JsonSyntax', 'unterminated object');
    const sep = text.charCodeAt(pos);
    if (sep === 0x7D) {
      pos++;
      stack.pop();
      currentValue = frame.value;
      mode = 'afterValue';
      continue;
    }
    if (sep !== 0x2C) fail('JsonSyntax', 'expected comma or closing brace');
    pos++;
    mode = 'objectKey';
  }

  if (!hasRoot) fail('JsonSyntax', 'empty input');
  skipWs();
  if (pos !== len) fail('JsonSyntax', 'trailing characters after JSON value');
  return currentValue;
}

// Incrementally escape a string while enforcing BOTH maxStringBytes AND remaining maxBytes
// BEFORE allocating an oversized escaped string.
function escapeJsonStringBounded(str, maxStringBytes, remainingBytes) {
  if (remainingBytes < 2) {
    throw new StdlibFault('JsonLimit', 'serialized output exceeds maxBytes');
  }
  if (str.length + 2 > remainingBytes && str.length > 0) {
    // Even if every UTF-16 code unit were a 1-byte ASCII char (or surrogate pair = 2 units -> 4 UTF-8 bytes >= 2),
    // encoded UTF-8 byte length is always >= str.length + 2.
    throw new StdlibFault('JsonLimit', 'serialized output exceeds maxBytes');
  }
  let out = '"';
  let rawUtf8 = 0;
  let outBytes = 2; // opening + closing quotes
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    let chunk;
    let rawInc;
    let outInc;
    if (c >= 0xD800 && c <= 0xDBFF) {
      if (i + 1 >= str.length) {
        throw new StdlibFault('JsonUtf8', 'string contains lone UTF-16 surrogate');
      }
      const lo = str.charCodeAt(i + 1);
      if (lo < 0xDC00 || lo > 0xDFFF) {
        throw new StdlibFault('JsonUtf8', 'string contains lone UTF-16 surrogate');
      }
      chunk = str.slice(i, i + 2);
      i++;
      rawInc = 4;
      outInc = 4;
    } else if (c >= 0xDC00 && c <= 0xDFFF) {
      throw new StdlibFault('JsonUtf8', 'string contains lone UTF-16 surrogate');
    } else if (c === 0x22) {
      chunk = '\\"'; rawInc = 1; outInc = 2;
    } else if (c === 0x5C) {
      chunk = '\\\\'; rawInc = 1; outInc = 2;
    } else if (c === 0x08) {
      chunk = '\\b'; rawInc = 1; outInc = 2;
    } else if (c === 0x0C) {
      chunk = '\\f'; rawInc = 1; outInc = 2;
    } else if (c === 0x0A) {
      chunk = '\\n'; rawInc = 1; outInc = 2;
    } else if (c === 0x0D) {
      chunk = '\\r'; rawInc = 1; outInc = 2;
    } else if (c === 0x09) {
      chunk = '\\t'; rawInc = 1; outInc = 2;
    } else if (c < 0x20) {
      chunk = '\\u' + c.toString(16).padStart(4, '0'); rawInc = 1; outInc = 6;
    } else if (c <= 0x7F) {
      chunk = str[i]; rawInc = 1; outInc = 1;
    } else if (c <= 0x7FF) {
      chunk = str[i]; rawInc = 2; outInc = 2;
    } else {
      chunk = str[i]; rawInc = 3; outInc = 3;
    }
    rawUtf8 += rawInc;
    if (rawUtf8 > maxStringBytes) {
      throw new StdlibFault('JsonLimit', `string exceeds maxStringBytes (${maxStringBytes})`, {
        limit: maxStringBytes,
      });
    }
    outBytes += outInc;
    if (outBytes > remainingBytes) {
      throw new StdlibFault('JsonLimit', 'serialized output exceeds maxBytes');
    }
    out += chunk;
  }
  out += '"';
  return { text: out, bytes: outBytes };
}

function compareKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function formatJsonNumber(val, opts) {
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
  // Ensure every emitted number is strictly reparseable under parseJson's integer safety rules:
  // integers beyond MAX_SAFE_INTEGER (e.g. 1e20) emit in exponential notation so parseJson accepts them as floats.
  if (Math.abs(norm) > Number.MAX_SAFE_INTEGER) {
    return norm.toExponential();
  }
  return String(norm);
}

// Fully iterative canonical JSON serializer: enforces depth, key, node, and byte caps incrementally
// BEFORE allocating escaped strings or sorting oversized key lists, with zero call-stack recursion.
function canonicalStringify(value, options = {}) {
  const opts = resolveOptions(options);
  const indentStep = opts.indent ?? 0;
  const active = new Set();
  const chunks = [];
  let totalKeys = 0;
  // Count every node when committed (including root and all pending siblings on the stack).
  let committedNodes = 1;
  if (committedNodes > opts.maxNodes) {
    throw new StdlibFault('JsonLimit', `document exceeds maxNodes (${opts.maxNodes})`);
  }
  // Track exact minimum serialized UTF-8 bytes committed so far (1 byte reserved per pending value,
  // plus exact structural bytes and exact escaped key bytes for all open containers).
  let committedBytes = 1;
  if (committedBytes > opts.maxBytes) {
    throw new StdlibFault('JsonLimit', `serialized output exceeds maxBytes (${opts.maxBytes})`, {
      limit: opts.maxBytes,
    });
  }

  function reserveAdditional(delta) {
    committedBytes += delta;
    if (committedBytes > opts.maxBytes) {
      throw new StdlibFault('JsonLimit', `serialized output exceeds maxBytes (${opts.maxBytes})`, {
        limit: opts.maxBytes,
      });
    }
  }

  function emitReservedValue(str) {
    // Replaces this value's 1-byte reservation with its exact ASCII length.
    reserveAdditional(str.length - 1);
    chunks.push(str);
  }

  function emitStringValue(str) {
    // This string replaces its 1-byte reservation, so available budget is (maxBytes - committedBytes + 1).
    const remaining = opts.maxBytes - committedBytes + 1;
    const escaped = escapeJsonStringBounded(str, opts.maxStringBytes, remaining);
    committedBytes += escaped.bytes - 1;
    chunks.push(escaped.text);
  }

  function makePad(level) {
    return indentStep ? '\n' + ' '.repeat(indentStep * level) : '';
  }

  // Stack frames:
  //   { kind: 'value', val, depth }
  //   { kind: 'array', val, length, depth, index }
  //   { kind: 'object', val, depth, entries, index }
  const stack = [{ kind: 'value', val: value, depth: 1 }];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];

    if (frame.kind === 'value') {
      stack.pop();
      const val = frame.val;
      const depth = frame.depth;
      if (val === null) { emitReservedValue('null'); continue; }
      const t = typeof val;
      if (t === 'boolean') { emitReservedValue(val ? 'true' : 'false'); continue; }
      if (t === 'number') { emitReservedValue(formatJsonNumber(val, opts)); continue; }
      if (t === 'string') { emitStringValue(val); continue; }
      if (t !== 'object') {
        throw new StdlibFault('JsonType', `unsupported JSON value type: ${t}`);
      }
      if (depth > opts.maxDepth) {
        throw new StdlibFault('JsonDepth', `nesting exceeds maxDepth (${opts.maxDepth})`);
      }
      if (active.has(val)) {
        throw new StdlibFault('JsonCycle', 'circular reference in JSON value');
      }

      if (Array.isArray(val)) {
        // Snapshot and validate array length once so a mutating getter or hostile Proxy
        // cannot report a negative, fractional, or growing length to bypass caps.
        const len = val.length;
        if (typeof len !== 'number' || !Number.isSafeInteger(len) || len < 0) {
          throw new StdlibFault('JsonType', 'array length must be a non-negative safe integer');
        }
        if (len > opts.maxArrayLength) {
          throw new StdlibFault('JsonLimit', `array exceeds maxArrayLength (${opts.maxArrayLength})`);
        }
        if (len === 0) {
          emitReservedValue('[]');
          continue;
        }
        if (committedNodes + len > opts.maxNodes) {
          throw new StdlibFault('JsonLimit', `document exceeds maxNodes (${opts.maxNodes})`);
        }
        // Replace array's 1-byte reservation with: '[' + ']' (2) + (len - 1) commas + len*1 value bytes + indent pads.
        const indentBytes = indentStep
          ? len * (1 + indentStep * depth) + (1 + indentStep * (depth - 1))
          : 0;
        reserveAdditional(2 * len + indentBytes);
        committedNodes += len;
        active.add(val);
        chunks.push('[');
        stack.push({ kind: 'array', val, length: len, depth, index: 0 });
        continue;
      }

      const proto = Object.getPrototypeOf(val);
      if (proto !== null && proto !== Object.prototype) {
        throw new StdlibFault('JsonType', 'only plain objects and arrays can be serialized');
      }

      // Collect own enumerable keys incrementally, reserving exact escaped key bytes, structural
      // bytes, and 1-byte pending sibling value reservations BEFORE calling entries.sort()!
      const entries = [];
      const closePadBytes = indentStep ? (1 + indentStep * (depth - 1)) : 0;
      const itemPadBytes = indentStep ? (1 + indentStep * depth) : 0;
      const colonBytes = indentStep ? 2 : 1;

      for (const k in val) {
        if (!Object.prototype.hasOwnProperty.call(val, k)) continue;
        totalKeys++;
        if (totalKeys > opts.maxKeys) {
          throw new StdlibFault('JsonKeyLimit', `document exceeds maxKeys (${opts.maxKeys})`);
        }
        committedNodes++;
        if (committedNodes > opts.maxNodes) {
          throw new StdlibFault('JsonLimit', `document exceeds maxNodes (${opts.maxNodes})`);
        }
        const firstOverhead = entries.length === 0 ? (1 + closePadBytes) : 0;
        const commaBytes = entries.length > 0 ? 1 : 0;
        const entryFixedBytes = firstOverhead + commaBytes + itemPadBytes + colonBytes + 1;
        const remainingForKey = opts.maxBytes - (committedBytes + entryFixedBytes);
        if (remainingForKey < 2) {
          throw new StdlibFault('JsonLimit', `serialized output exceeds maxBytes (${opts.maxBytes})`, {
            limit: opts.maxBytes,
          });
        }
        const escapedKey = escapeJsonStringBounded(k, opts.maxStringBytes, remainingForKey);
        committedBytes += entryFixedBytes + escapedKey.bytes;
        entries.push({ key: k, text: escapedKey.text });
      }
      if (entries.length === 0) {
        emitReservedValue('{}');
        continue;
      }
      entries.sort((a, b) => compareKeys(a.key, b.key));
      active.add(val);
      chunks.push('{');
      stack.push({ kind: 'object', val, depth, entries, index: 0 });
      continue;
    }

    if (frame.kind === 'array') {
      if (frame.index >= frame.length) {
        stack.pop();
        active.delete(frame.val);
        if (indentStep) chunks.push(makePad(frame.depth - 1));
        chunks.push(']');
        continue;
      }
      if (frame.index >= opts.maxArrayLength) {
        throw new StdlibFault('JsonLimit', `array exceeds maxArrayLength (${opts.maxArrayLength})`);
      }
      const idx = frame.index++;
      if (idx > 0) chunks.push(',');
      if (indentStep) chunks.push(makePad(frame.depth));
      stack.push({ kind: 'value', val: frame.val[idx], depth: frame.depth + 1 });
      continue;
    }

    // frame.kind === 'object'
    if (frame.index >= frame.entries.length) {
      stack.pop();
      active.delete(frame.val);
      if (indentStep) chunks.push(makePad(frame.depth - 1));
      chunks.push('}');
      continue;
    }
    const idx = frame.index++;
    const entry = frame.entries[idx];
    if (idx > 0) chunks.push(',');
    if (indentStep) chunks.push(makePad(frame.depth));
    chunks.push(entry.text);
    chunks.push(indentStep ? ': ' : ':');
    stack.push({ kind: 'value', val: frame.val[entry.key], depth: frame.depth + 1 });
  }

  return chunks.join('');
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
