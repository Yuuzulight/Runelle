'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { types } = require('node:util');

const SCHEMA_VERSION = 'runelle.provenance.v1';
const MAX_PAYLOAD_BYTES = 1024 * 1024;
const MAX_JSON_DEPTH = 32;
const MAX_PATH_LENGTH = 256;
const HEX64_RE = /^[0-9a-f]{64}$/;
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KIND_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const TARGETS = Object.freeze(['darwin-arm64', 'darwin-x86_64', 'windows-x64-msvc']);
const STATUSES = new Set(['verified', 'unverified']);
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype);
const TYPED_ARRAY_BUFFER = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer').get;
const TYPED_ARRAY_BYTE_OFFSET = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset').get;
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength').get;

class ProvenanceError extends Error {
  constructor(code, message) {
    super(message ? `${code}: ${message}` : code);
    this.name = 'ProvenanceError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new ProvenanceError(code, message);
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function validateRelativePosixPath(value, label = 'path') {
  if (typeof value !== 'string' || value.length === 0)
    fail('InvalidPath', `${label} must be a non-empty string`);
  if (value.length > MAX_PATH_LENGTH)
    fail('InvalidPath', `${label} exceeds ${MAX_PATH_LENGTH} characters`);
  if (value !== value.trim())
    fail('InvalidPath', `${label} has leading or trailing whitespace`);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f)
      fail('InvalidPath', `${label} contains control character`);
  }
  if (value.includes('\\'))
    fail('InvalidPath', `${label} must use POSIX '/' separators`);
  if (value.startsWith('/') || value.startsWith('~') || /^[A-Za-z]:/.test(value))
    fail('InvalidPath', `${label} must be a relative POSIX path`);
  if (value.endsWith('/'))
    fail('InvalidPath', `${label} must not end with '/'`);
  const segments = value.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..')
      fail('InvalidPath', `${label} contains forbidden segment`);
  }
  return value;
}

function decodeStrictUtf8(input, maxBytes = MAX_PAYLOAD_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_PAYLOAD_BYTES)
    fail('InvalidSchema', 'invalid maxBytes option');

  if (typeof input === 'string') {
    const byteLen = Buffer.byteLength(input, 'utf8');
    if (byteLen === 0) fail('EmptyPayload', 'payload is empty');
    if (byteLen > maxBytes) fail('OversizedPayload', `payload exceeds ${maxBytes} bytes`);
    if (input.charCodeAt(0) === 0xfeff) fail('InvalidUtf8', 'UTF-8 BOM is forbidden');
    if (LONE_SURROGATE_RE.test(input)) fail('InvalidUtf8', 'string contains lone surrogate');
    return input;
  }

  if (!types.isUint8Array(input))
    fail('InvalidUtf8', 'input must be a Uint8Array, Buffer, or string');
  let rawBuf, rawLen, intrinsicBuf, intrinsicOff, intrinsicLen;
  try {
    rawBuf = input.buffer;
    rawLen = input.byteLength;
    intrinsicBuf = TYPED_ARRAY_BUFFER.call(input);
    intrinsicOff = TYPED_ARRAY_BYTE_OFFSET.call(input);
    intrinsicLen = TYPED_ARRAY_BYTE_LENGTH.call(input);
  } catch {
    fail('InvalidUtf8', 'invalid byte buffer input');
  }
  if (types.isSharedArrayBuffer(rawBuf) || types.isSharedArrayBuffer(intrinsicBuf))
    fail('InvalidUtf8', 'SharedArrayBuffer input is not allowed');
  if (rawBuf !== intrinsicBuf || rawLen !== intrinsicLen)
    fail('InvalidUtf8', 'invalid byte buffer input');
  let view;
  try {
    view = new Uint8Array(intrinsicBuf, intrinsicOff, intrinsicLen);
  } catch {
    fail('InvalidUtf8', 'invalid byte buffer input');
  }
  if (view.byteLength === 0) fail('EmptyPayload', 'payload is empty');
  if (view.byteLength > maxBytes)
    fail('OversizedPayload', `payload exceeds ${maxBytes} bytes`);
  if (view.byteLength >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf)
    fail('InvalidUtf8', 'UTF-8 BOM is forbidden');

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(view);
  } catch {
    fail('InvalidUtf8', 'invalid UTF-8 byte sequence');
  }
  if (LONE_SURROGATE_RE.test(text)) fail('InvalidUtf8', 'decoded text contains lone surrogate');
  return text;
}

// Strict RFC 8259 JSON parser with recursive duplicate-key rejection, depth cap,
// and null-prototype object construction.
function parseStrictJson(input, options = {}) {
  const maxBytes = options.maxBytes === undefined ? MAX_PAYLOAD_BYTES : options.maxBytes;
  const text = decodeStrictUtf8(input, maxBytes);
  const len = text.length;
  let pos = 0;

  function skipWs() {
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos++;
      else break;
    }
  }

  function hex4() {
    if (pos + 4 > len) fail('MalformedJson', 'truncated unicode escape');
    const slice = text.slice(pos, pos + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(slice)) fail('MalformedJson', 'invalid unicode escape');
    pos += 4;
    return parseInt(slice, 16);
  }

  function parseString() {
    if (text.charCodeAt(pos) !== 0x22) fail('MalformedJson', 'expected string');
    pos++;
    let out = '';
    while (pos < len) {
      const c = text.charCodeAt(pos++);
      if (c === 0x22) return out;
      if (c < 0x20) fail('MalformedJson', 'unescaped control character in string');
      if (c === 0x5c) {
        if (pos >= len) fail('MalformedJson', 'unterminated escape sequence');
        const esc = text.charCodeAt(pos++);
        switch (esc) {
          case 0x22: out += '"'; break;
          case 0x5c: out += '\\'; break;
          case 0x2f: out += '/'; break;
          case 0x62: out += '\b'; break;
          case 0x66: out += '\f'; break;
          case 0x6e: out += '\n'; break;
          case 0x72: out += '\r'; break;
          case 0x74: out += '\t'; break;
          case 0x75: {
            const unit = hex4();
            if (unit >= 0xd800 && unit <= 0xdbff) {
              if (pos + 2 > len || text.charCodeAt(pos) !== 0x5c || text.charCodeAt(pos + 1) !== 0x75)
                fail('InvalidUtf8', 'unpaired high surrogate escape');
              pos += 2;
              const low = hex4();
              if (low < 0xdc00 || low > 0xdfff)
                fail('InvalidUtf8', 'invalid low surrogate escape');
              out += String.fromCharCode(unit, low);
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              fail('InvalidUtf8', 'unpaired low surrogate escape');
            } else {
              out += String.fromCharCode(unit);
            }
            break;
          }
          default:
            fail('MalformedJson', 'invalid string escape');
        }
      } else {
        out += String.fromCharCode(c);
      }
    }
    fail('MalformedJson', 'unterminated string');
  }

  function parseNumber() {
    const start = pos;
    if (text.charCodeAt(pos) === 0x2d) pos++;
    if (pos >= len) fail('MalformedJson', 'invalid number');
    const first = text.charCodeAt(pos);
    if (first === 0x30) {
      pos++;
      if (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39)
        fail('MalformedJson', 'leading zero in number');
    } else if (first >= 0x31 && first <= 0x39) {
      pos++;
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos++;
    } else {
      fail('MalformedJson', 'invalid number');
    }
    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      pos++;
      if (pos >= len || text.charCodeAt(pos) < 0x30 || text.charCodeAt(pos) > 0x39)
        fail('MalformedJson', 'invalid fraction in number');
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos++;
    }
    if (pos < len && (text.charCodeAt(pos) === 0x65 || text.charCodeAt(pos) === 0x45)) {
      pos++;
      if (pos < len && (text.charCodeAt(pos) === 0x2b || text.charCodeAt(pos) === 0x2d)) pos++;
      if (pos >= len || text.charCodeAt(pos) < 0x30 || text.charCodeAt(pos) > 0x39)
        fail('MalformedJson', 'invalid exponent in number');
      while (pos < len && text.charCodeAt(pos) >= 0x30 && text.charCodeAt(pos) <= 0x39) pos++;
    }
    const raw = text.slice(start, pos);
    const num = Number(raw);
    if (!Number.isFinite(num)) fail('MalformedJson', 'non-finite number');
    if (options.integersOnly === true) {
      if (raw.includes('.') || raw.includes('e') || raw.includes('E') ||
          !Number.isSafeInteger(num) || String(num) !== raw)
        fail('InvalidSchema', `number "${raw}" must be a safe integer`);
    }
    return Object.is(num, -0) ? 0 : num;
  }

  function parseValue(depth) {
    if (depth > MAX_JSON_DEPTH) fail('JsonDepth', `nesting exceeds ${MAX_JSON_DEPTH}`);
    skipWs();
    if (pos >= len) fail('MalformedJson', 'unexpected end of input');
    const c = text.charCodeAt(pos);
    if (c === 0x7b) {
      pos++;
      const obj = Object.create(null);
      const seen = new Set();
      skipWs();
      if (pos < len && text.charCodeAt(pos) === 0x7d) {
        pos++;
        return obj;
      }
      for (;;) {
        skipWs();
        if (pos >= len || text.charCodeAt(pos) !== 0x22)
          fail('MalformedJson', 'expected object key');
        const key = parseString();
        if (seen.has(key)) fail('DuplicateKey', `duplicate key "${key}"`);
        seen.add(key);
        skipWs();
        if (pos >= len || text.charCodeAt(pos) !== 0x3a)
          fail('MalformedJson', 'expected ":" after key');
        pos++;
        obj[key] = parseValue(depth + 1);
        skipWs();
        if (pos >= len) fail('MalformedJson', 'unterminated object');
        const sep = text.charCodeAt(pos++);
        if (sep === 0x7d) return obj;
        if (sep !== 0x2c) fail('MalformedJson', 'expected "," or "}" in object');
      }
    }
    if (c === 0x5b) {
      pos++;
      const arr = [];
      skipWs();
      if (pos < len && text.charCodeAt(pos) === 0x5d) {
        pos++;
        return arr;
      }
      for (;;) {
        arr.push(parseValue(depth + 1));
        skipWs();
        if (pos >= len) fail('MalformedJson', 'unterminated array');
        const sep = text.charCodeAt(pos++);
        if (sep === 0x5d) return arr;
        if (sep !== 0x2c) fail('MalformedJson', 'expected "," or "]" in array');
      }
    }
    if (c === 0x22) return parseString();
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) return parseNumber();
    if (text.startsWith('true', pos)) { pos += 4; return true; }
    if (text.startsWith('false', pos)) { pos += 5; return false; }
    if (text.startsWith('null', pos)) { pos += 4; return null; }
    fail('MalformedJson', `unexpected token at offset ${pos}`);
  }

  const value = parseValue(1);
  skipWs();
  if (pos !== len) fail('MalformedJson', `trailing data at offset ${pos}`);
  return { value, text };
}

function canonicalizeJson(value, depth = 1, active = new Set()) {
  if (depth > MAX_JSON_DEPTH) fail('JsonDepth', `nesting exceeds ${MAX_JSON_DEPTH}`);
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) fail('InvalidSchema', 'non-finite number cannot be serialized');
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (t === 'string') {
    if (LONE_SURROGATE_RE.test(value)) fail('InvalidUtf8', 'string contains lone surrogate');
    return JSON.stringify(value);
  }
  if (t !== 'object') fail('InvalidSchema', `unsupported JSON value type: ${t}`);
  if (active.has(value)) fail('InvalidSchema', 'cyclic structure cannot be serialized');
  active.add(value);
  try {
    if (Array.isArray(value)) {
      return '[' + value.map(item => canonicalizeJson(item, depth + 1, active)).join(',') + ']';
    }
    const keys = Object.keys(value).sort(cmp);
    const parts = [];
    for (const k of keys) {
      if (LONE_SURROGATE_RE.test(k)) fail('InvalidUtf8', 'key contains lone surrogate');
      parts.push(JSON.stringify(k) + ':' + canonicalizeJson(value[k], depth + 1, active));
    }
    return '{' + parts.join(',') + '}';
  } finally {
    active.delete(value);
  }
}

function assertExactKeys(obj, requiredKeys, label) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj))
    fail('InvalidSchema', `${label} must be an object`);
  const allowed = new Set(requiredKeys);
  const actualKeys = Object.keys(obj);
  for (const key of actualKeys) {
    if (!allowed.has(key)) fail('ExtraField', `unexpected field "${key}" in ${label}`);
  }
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key))
      fail('MissingField', `missing required field "${key}" in ${label}`);
  }
}

function assertHex64(value, label) {
  if (typeof value !== 'string' || !HEX64_RE.test(value))
    fail('InvalidDigest', `${label} must be a lowercase 64-char hex SHA-256`);
}

function assertNonNegInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 0)
    fail('InvalidSchema', `${label} must be a non-negative safe integer`);
}

function validateCoreLedger(core) {
  assertExactKeys(core, ['schema', 'sources', 'stages', 'artifacts', 'verification'], 'ledger');
  if (core.schema !== SCHEMA_VERSION)
    fail('InvalidSchema', `schema must be "${SCHEMA_VERSION}"`);

  if (!Array.isArray(core.sources) || core.sources.length === 0)
    fail('InvalidSchema', 'sources must be a non-empty array');
  const seenSources = new Set();
  const pathDigests = new Map();
  let prevSource = null;
  for (let i = 0; i < core.sources.length; i++) {
    const entry = core.sources[i];
    assertExactKeys(entry, ['path', 'sha256', 'bytes'], `sources[${i}]`);
    validateRelativePosixPath(entry.path, `sources[${i}].path`);
    assertHex64(entry.sha256, `sources[${i}].sha256`);
    assertNonNegInt(entry.bytes, `sources[${i}].bytes`);
    if (seenSources.has(entry.path)) fail('DuplicateEntry', `duplicate source path "${entry.path}"`);
    if (prevSource !== null && cmp(prevSource, entry.path) >= 0)
      fail('InvalidSchema', 'sources must be sorted canonically by path');
    prevSource = entry.path;
    seenSources.add(entry.path);
    pathDigests.set(entry.path, { sha256: entry.sha256, bytes: entry.bytes });
  }

  if (!Array.isArray(core.stages) || core.stages.length === 0)
    fail('InvalidSchema', 'stages must be a non-empty array');
  const stageByName = new Map();
  const stageOutputs = new Set();
  const usedStagePaths = new Set();
  const availableInputs = new Set(seenSources);
  for (let i = 0; i < core.stages.length; i++) {
    const entry = core.stages[i];
    assertExactKeys(entry, ['name', 'path', 'sha256', 'bytes', 'inputs', 'output'], `stages[${i}]`);
    if (typeof entry.name !== 'string' || !NAME_RE.test(entry.name))
      fail('InvalidSchema', `stages[${i}].name is invalid`);
    if (stageByName.has(entry.name)) fail('DuplicateEntry', `duplicate stage name "${entry.name}"`);
    validateRelativePosixPath(entry.path, `stages[${i}].path`);
    assertHex64(entry.sha256, `stages[${i}].sha256`);
    assertNonNegInt(entry.bytes, `stages[${i}].bytes`);
    validateRelativePosixPath(entry.output, `stages[${i}].output`);
    if (entry.path === entry.output)
      fail('StageReference', `stages[${i}].path "${entry.path}" cannot equal its own output`);
    if (seenSources.has(entry.output))
      fail('StageReference', `stages[${i}].output "${entry.output}" collides with a declared source`);
    if (usedStagePaths.has(entry.output))
      fail('StageReference', `stages[${i}].output "${entry.output}" was already used as a prior stage executable`);
    if (stageOutputs.has(entry.output))
      fail('DuplicateEntry', `duplicate stage output "${entry.output}"`);
    if (pathDigests.has(entry.path)) {
      const prev = pathDigests.get(entry.path);
      if (prev.sha256 !== entry.sha256 || prev.bytes !== entry.bytes)
        fail('DigestMismatch', `stages[${i}].path "${entry.path}" conflicts with earlier digest/size`);
    } else {
      pathDigests.set(entry.path, { sha256: entry.sha256, bytes: entry.bytes });
    }
    if (!Array.isArray(entry.inputs) || entry.inputs.length === 0)
      fail('InvalidSchema', `stages[${i}].inputs must be a non-empty array`);
    const seenInputs = new Set();
    let prevInput = null;
    for (let j = 0; j < entry.inputs.length; j++) {
      const inp = entry.inputs[j];
      validateRelativePosixPath(inp, `stages[${i}].inputs[${j}]`);
      if (seenInputs.has(inp)) fail('DuplicateEntry', `duplicate input "${inp}" in stages[${i}]`);
      if (prevInput !== null && cmp(prevInput, inp) >= 0)
        fail('InvalidSchema', `stages[${i}].inputs must be sorted canonically`);
      if (!availableInputs.has(inp))
        fail('StageReference', `stages[${i}].inputs[${j}] "${inp}" is not a declared source or prior stage output`);
      prevInput = inp;
      seenInputs.add(inp);
    }
    stageByName.set(entry.name, entry);
    stageOutputs.add(entry.output);
    usedStagePaths.add(entry.path);
    availableInputs.add(entry.output);
  }

  if (!Array.isArray(core.artifacts) || core.artifacts.length === 0)
    fail('InvalidSchema', 'artifacts must be a non-empty array');
  const seenArtifacts = new Set();
  const matchedStages = new Set();
  let prevArtifact = null;
  for (let i = 0; i < core.artifacts.length; i++) {
    const entry = core.artifacts[i];
    assertExactKeys(entry, ['path', 'kind', 'stage', 'sha256', 'bytes'], `artifacts[${i}]`);
    validateRelativePosixPath(entry.path, `artifacts[${i}].path`);
    if (typeof entry.kind !== 'string' || !KIND_RE.test(entry.kind))
      fail('InvalidSchema', `artifacts[${i}].kind is invalid`);
    const stage = typeof entry.stage === 'string' ? stageByName.get(entry.stage) : undefined;
    if (!stage)
      fail('StageReference', `artifacts[${i}].stage "${entry.stage}" does not match any stage`);
    if (entry.path !== stage.output)
      fail('StageReference', `artifacts[${i}].path "${entry.path}" does not match stage "${entry.stage}" output "${stage.output}"`);
    assertHex64(entry.sha256, `artifacts[${i}].sha256`);
    assertNonNegInt(entry.bytes, `artifacts[${i}].bytes`);
    if (seenArtifacts.has(entry.path))
      fail('DuplicateEntry', `duplicate artifact path "${entry.path}"`);
    if (prevArtifact !== null && cmp(prevArtifact, entry.path) >= 0)
      fail('InvalidSchema', 'artifacts must be sorted canonically by path');
    if (pathDigests.has(entry.path)) {
      const prev = pathDigests.get(entry.path);
      if (prev.sha256 !== entry.sha256 || prev.bytes !== entry.bytes)
        fail('DigestMismatch', `artifacts[${i}].path "${entry.path}" conflicts with earlier digest/size`);
    } else {
      pathDigests.set(entry.path, { sha256: entry.sha256, bytes: entry.bytes });
    }
    prevArtifact = entry.path;
    seenArtifacts.add(entry.path);
    matchedStages.add(entry.stage);
  }
  for (const st of core.stages) {
    if (!matchedStages.has(st.name))
      fail('StageReference', `stage "${st.name}" output "${st.output}" is missing from artifacts`);
  }

  assertExactKeys(core.verification, TARGETS, 'verification');
  for (const target of TARGETS) {
    const entry = core.verification[target];
    assertExactKeys(entry, ['status', 'scope'], `verification.${target}`);
    if (typeof entry.status !== 'string' || !STATUSES.has(entry.status))
      fail('InvalidStatus', `verification.${target}.status must be "verified" or "unverified"`);
    if (typeof entry.scope !== 'string' || !NAME_RE.test(entry.scope))
      fail('InvalidSchema', `verification.${target}.scope must be a valid identifier`);
  }
}

function defaultVerification() {
  const out = Object.create(null);
  out['darwin-arm64'] = Object.freeze(Object.assign(Object.create(null), {
    status: 'unverified',
    scope: 'interpreter-and-prelink-static',
  }));
  out['darwin-x86_64'] = Object.freeze(Object.assign(Object.create(null), {
    status: 'unverified',
    scope: 'cross-arch-native-execution',
  }));
  out['windows-x64-msvc'] = Object.freeze(Object.assign(Object.create(null), {
    status: 'unverified',
    scope: 'native-link-and-runtime-execution',
  }));
  return Object.freeze(out);
}

function hashFile(rootDir, relPath) {
  if (typeof rootDir !== 'string' || rootDir.length === 0)
    fail('InvalidPath', 'rootDir must be a non-empty string');
  validateRelativePosixPath(relPath, 'relPath');
  let rootReal;
  try {
    rootReal = fs.realpathSync(rootDir);
  } catch (err) {
    fail('InvalidPath', `rootDir is inaccessible (${err.code || 'error'})`);
  }
  const joined = path.resolve(rootReal, ...relPath.split('/'));
  let targetReal;
  try {
    targetReal = fs.realpathSync(joined);
  } catch (err) {
    fail('FileDigestMismatch', `unable to resolve "${relPath}" (${err.code || 'error'})`);
  }
  if (targetReal !== rootReal && !targetReal.startsWith(rootReal + path.sep))
    fail('InvalidPath', `path "${relPath}" escapes rootDir`);
  let stat;
  let buf;
  try {
    stat = fs.statSync(targetReal);
    if (!stat.isFile()) fail('InvalidPath', `path "${relPath}" is not a regular file`);
    buf = fs.readFileSync(targetReal);
  } catch (err) {
    if (err instanceof ProvenanceError) throw err;
    fail('FileDigestMismatch', `unable to read "${relPath}" (${err.code || 'error'})`);
  }
  return { path: relPath, sha256: sha256Hex(buf), bytes: buf.byteLength };
}

function resolveDigestEntry(entry, label) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || ArrayBuffer.isView(entry))
    fail('InvalidSchema', `${label} must be an object`);
  if (Object.prototype.hasOwnProperty.call(entry, 'content')) {
    const raw = typeof entry.content === 'string'
      ? Buffer.from(entry.content, 'utf8')
      : types.isUint8Array(entry.content) && !types.isSharedArrayBuffer(entry.content.buffer)
        ? entry.content
        : fail('InvalidSchema', `${label}.content must be a Buffer, Uint8Array, or string`);
    return { sha256: sha256Hex(raw), bytes: raw.byteLength };
  }
  return { sha256: entry.sha256, bytes: entry.bytes };
}

function deepFreezeNullProto(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(deepFreezeNullProto));
  if (value !== null && typeof value === 'object') {
    const out = Object.create(null);
    for (const k of Object.keys(value).sort(cmp)) out[k] = deepFreezeNullProto(value[k]);
    return Object.freeze(out);
  }
  return value;
}

function buildLedger({ sources, stages, artifacts, verification } = {}) {
  if (!Array.isArray(sources)) fail('InvalidSchema', 'sources must be an array');
  if (!Array.isArray(stages)) fail('InvalidSchema', 'stages must be an array');
  if (!Array.isArray(artifacts)) fail('InvalidSchema', 'artifacts must be an array');

  const normSources = sources.map((s, i) => {
    const d = resolveDigestEntry(s, `sources[${i}]`);
    const out = Object.create(null);
    out.bytes = d.bytes;
    out.path = s.path;
    out.sha256 = d.sha256;
    return out;
  }).sort((a, b) => cmp(String(a.path), String(b.path)));

  const normStages = stages.map((st, i) => {
    const d = resolveDigestEntry(st, `stages[${i}]`);
    if (!Array.isArray(st.inputs)) fail('InvalidSchema', `stages[${i}].inputs must be an array`);
    const out = Object.create(null);
    out.bytes = d.bytes;
    out.inputs = [...st.inputs].sort((a, b) => cmp(String(a), String(b)));
    out.name = st.name;
    out.output = st.output;
    out.path = st.path;
    out.sha256 = d.sha256;
    return out;
  });

  const normArtifacts = artifacts.map((a, i) => {
    const d = resolveDigestEntry(a, `artifacts[${i}]`);
    const out = Object.create(null);
    out.bytes = d.bytes;
    out.kind = a.kind;
    out.path = a.path;
    out.sha256 = d.sha256;
    out.stage = a.stage;
    return out;
  }).sort((a, b) => cmp(String(a.path), String(b.path)));

  const normVerification = verification === undefined ? defaultVerification() : verification;
  const core = Object.create(null);
  core.artifacts = normArtifacts;
  core.schema = SCHEMA_VERSION;
  core.sources = normSources;
  core.stages = normStages;
  core.verification = normVerification;

  validateCoreLedger(core);
  const ledgerSha256 = sha256Hex(canonicalizeJson(core));

  const full = Object.create(null);
  full.artifacts = core.artifacts;
  full.ledgerSha256 = ledgerSha256;
  full.schema = core.schema;
  full.sources = core.sources;
  full.stages = core.stages;
  full.verification = core.verification;
  return deepFreezeNullProto(full);
}

function serializeLedger(ledger) {
  const verified = verifyLedger(canonicalizeJson(ledger), { requireCanonical: true });
  return verified.canonicalJson;
}

function verifyFileBindings(ledger, options) {
  const { rootDir, files } = options;
  if (rootDir === undefined && files === undefined) return;
  if (rootDir !== undefined && (typeof rootDir !== 'string' || rootDir.length === 0))
    fail('InvalidPath', 'rootDir must be a non-empty string');
  if (files !== undefined) {
    const isValidFiles = files instanceof Map ||
      (files !== null && typeof files === 'object' && !Array.isArray(files) && !ArrayBuffer.isView(files));
    if (!isValidFiles)
      fail('InvalidSchema', 'options.files must be a Map or plain object');
  }

  function lookupBytes(relPath) {
    if (files !== undefined) {
      let found = false;
      let val;
      try {
        if (files instanceof Map) {
          if (files.has(relPath)) { found = true; val = files.get(relPath); }
        } else if (Object.prototype.hasOwnProperty.call(files, relPath)) {
          found = true;
          val = files[relPath];
        }
      } catch {
        fail('FileDigestMismatch', `invalid content binding for "${relPath}"`);
      }
      if (found) return val;
      if (rootDir === undefined)
        fail('FileDigestMismatch', `missing content for "${relPath}"`);
    }
    return hashFile(rootDir, relPath);
  }

  function checkEntry(entry, label) {
    const resolved = lookupBytes(entry.path);
    let actualSha, actualBytes;
    // Always hash raw byte buffers directly; never trust attached properties on Buffers/Uint8Arrays.
    if (types.isUint8Array(resolved)) {
      let rawBuf, rawLen, intrinsicBuf, intrinsicOff, intrinsicLen;
      try {
        rawBuf = resolved.buffer;
        rawLen = resolved.byteLength;
        intrinsicBuf = TYPED_ARRAY_BUFFER.call(resolved);
        intrinsicOff = TYPED_ARRAY_BYTE_OFFSET.call(resolved);
        intrinsicLen = TYPED_ARRAY_BYTE_LENGTH.call(resolved);
      } catch {
        fail('FileDigestMismatch', `invalid byte binding for ${label} "${entry.path}"`);
      }
      if (types.isSharedArrayBuffer(rawBuf) || types.isSharedArrayBuffer(intrinsicBuf))
        fail('FileDigestMismatch', `SharedArrayBuffer binding is not allowed for ${label} "${entry.path}"`);
      if (rawBuf !== intrinsicBuf || rawLen !== intrinsicLen)
        fail('FileDigestMismatch', `invalid byte binding for ${label} "${entry.path}"`);
      try {
        const copyBuf = Buffer.from(intrinsicBuf, intrinsicOff, intrinsicLen);
        actualSha = sha256Hex(copyBuf);
        actualBytes = copyBuf.byteLength;
      } catch {
        fail('FileDigestMismatch', `invalid byte binding for ${label} "${entry.path}"`);
      }
    } else if (typeof resolved === 'string') {
      const buf = Buffer.from(resolved, 'utf8');
      actualSha = sha256Hex(buf);
      actualBytes = buf.byteLength;
    } else if (resolved !== null && typeof resolved === 'object' && !Array.isArray(resolved) &&
               !ArrayBuffer.isView(resolved) && !(resolved instanceof ArrayBuffer)) {
      let shaVal, bytesVal;
      try {
        shaVal = resolved.sha256;
        bytesVal = resolved.bytes;
      } catch {
        fail('FileDigestMismatch', `invalid content binding for ${label} "${entry.path}"`);
      }
      if (typeof shaVal !== 'string' || !HEX64_RE.test(shaVal) ||
          !Number.isSafeInteger(bytesVal) || bytesVal < 0)
        fail('FileDigestMismatch', `malformed digest binding for ${label} "${entry.path}"`);
      actualSha = shaVal;
      actualBytes = bytesVal;
    } else {
      fail('FileDigestMismatch', `invalid content binding for ${label} "${entry.path}"`);
    }
    if (actualBytes !== entry.bytes ||
        !crypto.timingSafeEqual(Buffer.from(actualSha, 'hex'), Buffer.from(entry.sha256, 'hex')))
      fail('FileDigestMismatch', `${label} "${entry.path}" digest or size mismatch`);
  }

  for (const s of ledger.sources) checkEntry(s, 'source');
  for (const st of ledger.stages) checkEntry(st, 'stage');
  for (const a of ledger.artifacts) checkEntry(a, 'artifact');
}

function verifyLedger(rawInput, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options))
    fail('InvalidSchema', 'options must be an object');
  const { value: parsed, text } = parseStrictJson(rawInput, {
    maxBytes: options.maxBytes,
    integersOnly: true,
  });

  assertExactKeys(parsed, ['schema', 'sources', 'stages', 'artifacts', 'verification', 'ledgerSha256'], 'ledger');
  assertHex64(parsed.ledgerSha256, 'ledgerSha256');

  const core = Object.create(null);
  core.artifacts = parsed.artifacts;
  core.schema = parsed.schema;
  core.sources = parsed.sources;
  core.stages = parsed.stages;
  core.verification = parsed.verification;
  validateCoreLedger(core);

  const expectedDigest = sha256Hex(canonicalizeJson(core));
  if (!crypto.timingSafeEqual(Buffer.from(expectedDigest, 'hex'), Buffer.from(parsed.ledgerSha256, 'hex')))
    fail('DigestMismatch', 'ledgerSha256 does not match canonical ledger contents');

  const canonicalJson = canonicalizeJson(parsed);
  if (options.requireCanonical === true && text !== canonicalJson)
    fail('NonCanonicalJson', 'input JSON is not in canonical serialized form');

  verifyFileBindings(parsed, options);

  return {
    ok: true,
    ledger: deepFreezeNullProto(parsed),
    canonicalJson,
    ledgerSha256: expectedDigest,
  };
}

function checkLedger(rawInput, options = {}) {
  try {
    return verifyLedger(rawInput, options);
  } catch (err) {
    if (err instanceof ProvenanceError)
      return { ok: false, code: err.code, message: err.message };
    throw err;
  }
}

module.exports = {
  SCHEMA_VERSION,
  MAX_PAYLOAD_BYTES,
  MAX_JSON_DEPTH,
  TARGETS,
  ProvenanceError,
  sha256Hex,
  validateRelativePosixPath,
  parseStrictJson,
  canonicalizeJson,
  defaultVerification,
  hashFile,
  buildLedger,
  serializeLedger,
  verifyLedger,
  checkLedger,
};
