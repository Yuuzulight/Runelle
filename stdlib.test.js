'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { run } = require('./runelle/pure');
const { StdlibFault, json, math, codec } = require('./stdlib');

function expectFault(fn, code) {
  assert.throws(fn, err => err instanceof StdlibFault && err.code === code && err.detail?.code === code,
    `expected StdlibFault(${code})`);
}

// =========================================================================
// 1. Bounded Deterministic JSON Parser & Canonical Serializer
// =========================================================================
{
  // Basic types and deterministic key ordering
  const parsed = json.parseJson('{"z":1,"a":[true,false,null,-0,"hi\\u0021"],"m":{"b":2,"a":3}}');
  assert.equal(parsed.z, 1);
  assert.deepEqual(parsed.a, [true, false, null, 0, 'hi!']);
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(
    json.canonicalStringify(parsed),
    '{"a":[true,false,null,0,"hi!"],"m":{"a":3,"b":2},"z":1}'
  );

  // Equivalent inputs with differing key order & whitespace canonicalize identically
  const c1 = json.canonicalizeJson(' { "b" : 2 , "a" : { "d": 4, "c": 3 } } ');
  const c2 = json.canonicalizeJson('{"a":{"c":3,"d":4},"b":2}');
  assert.equal(c1, c2);
  assert.equal(c1, '{"a":{"c":3,"d":4},"b":2}');

  // Indented canonical output is deterministic
  const pretty = json.canonicalStringify({ b: 2, a: [1, { y: 'ok', x: true }] }, { indent: 2 });
  assert.equal(pretty, '{\n  "a": [\n    1,\n    {\n      "x": true,\n      "y": "ok"\n    }\n  ],\n  "b": 2\n}');

  // UTF-8 Buffer & surrogate pair escapes
  const emojiJson = Buffer.from('{"s":"\\uD83D\\uDE00","u":"hello"}', 'utf8');
  const emojiObj = json.parseJson(emojiJson);
  assert.equal(emojiObj.s, '\u{1F600}');
  assert.equal(json.canonicalStringify(emojiObj), '{"s":"\u{1F600}","u":"hello"}');

  // Prototype-pollution keys are safely stored on null-prototype objects and duplicate-checked
  const protoObj = json.parseJson('{"__proto__":1,"constructor":2}');
  assert.equal(protoObj.__proto__, 1);
  assert.equal(protoObj.constructor, 2);
  assert.equal(({}).polluted, undefined);
  expectFault(() => json.parseJson('{"__proto__":1,"__proto__":2}'), 'JsonDuplicateKey');

  // Duplicate-key rejection (literal and escaped equivalent)
  expectFault(() => json.parseJson('{"a":1,"a":2}'), 'JsonDuplicateKey');
  expectFault(() => json.parseJson('{"\\u0061":1,"a":2}'), 'JsonDuplicateKey');
  expectFault(() => json.parseJson('{"nested":{"k":1,"k":2}}'), 'JsonDuplicateKey');

  // Explicit bounds: maxDepth, maxKeys, maxBytes, maxArrayLength, maxStringBytes, maxNodes
  assert.deepEqual(json.parseJson('[1]', { maxDepth: 1 }), [1]);
  expectFault(() => json.parseJson('[[1]]', { maxDepth: 1 }), 'JsonDepth');
  expectFault(() => json.canonicalStringify([[1]], { maxDepth: 1 }), 'JsonDepth');

  assert.equal(json.parseJson('{"a":1,"b":2}', { maxKeys: 2 }).b, 2);
  expectFault(() => json.parseJson('{"a":1,"b":2,"c":3}', { maxKeys: 2 }), 'JsonKeyLimit');
  expectFault(() => json.canonicalStringify({ a: 1, b: 2, c: 3 }, { maxKeys: 2 }), 'JsonKeyLimit');

  expectFault(() => json.parseJson('{"a":"123456"}', { maxBytes: 8 }), 'JsonLimit');
  expectFault(() => json.canonicalStringify({ a: '123456' }, { maxBytes: 8 }), 'JsonLimit');
  expectFault(() => json.parseJson('[1,2,3]', { maxArrayLength: 2 }), 'JsonLimit');
  expectFault(() => json.canonicalStringify([1, 2, 3], { maxArrayLength: 2 }), 'JsonLimit');
  expectFault(() => json.parseJson('"abcdef"', { maxStringBytes: 4 }), 'JsonLimit');
  expectFault(() => json.canonicalStringify('abcdef', { maxStringBytes: 4 }), 'JsonLimit');
  expectFault(() => json.parseJson('[1,2,3,4]', { maxNodes: 3 }), 'JsonLimit');

  // Strict UTF-8 & surrogate validation
  expectFault(() => json.parseJson(Buffer.from([0x22, 0xFF, 0xFE, 0x22])), 'JsonUtf8');
  expectFault(() => json.parseJson('"\\uD800"'), 'JsonUtf8');
  expectFault(() => json.parseJson('"\\uDC00"'), 'JsonUtf8');
  expectFault(() => json.parseJson('"\uD800"'), 'JsonUtf8');
  expectFault(() => json.canonicalStringify('\uD800'), 'JsonUtf8');

  // Strict number grammar & bounds
  expectFault(() => json.parseJson('01'), 'JsonSyntax');
  expectFault(() => json.parseJson('+1'), 'JsonSyntax');
  expectFault(() => json.parseJson('1.'), 'JsonSyntax');
  expectFault(() => json.parseJson('1e'), 'JsonSyntax');
  expectFault(() => json.parseJson('1e400'), 'JsonNumberRange');
  expectFault(() => json.parseJson('9007199254740993'), 'JsonNumberRange');
  expectFault(() => json.parseJson('1.5', { safeIntegersOnly: true }), 'JsonNumberRange');
  assert.equal(json.parseJson('42', { safeIntegersOnly: true, minNumber: 0, maxNumber: 100 }), 42);
  expectFault(() => json.parseJson('101', { minNumber: 0, maxNumber: 100 }), 'JsonNumberRange');
  expectFault(() => json.canonicalStringify(NaN), 'JsonNumberRange');
  expectFault(() => json.canonicalStringify(Infinity), 'JsonNumberRange');

  // Syntax & cycle & type rejections
  expectFault(() => json.parseJson('{"a":1,}'), 'JsonSyntax');
  expectFault(() => json.parseJson('{"a":1} trailing'), 'JsonSyntax');
  expectFault(() => json.parseJson('"\n"'), 'JsonSyntax');
  expectFault(() => json.canonicalStringify(undefined), 'JsonType');
  expectFault(() => json.canonicalStringify({ a: undefined }), 'JsonType');
  expectFault(() => json.canonicalStringify(new Date()), 'JsonType');
  const cyclic = {};
  cyclic.self = cyclic;
  expectFault(() => json.canonicalStringify(cyclic), 'JsonCycle');

  // Regression P1 #3 & #5 & P2 #8: incremental key/node/byte cap enforcement BEFORE sorting keys
  // and snapshotted maxArrayLength against getter-mutating arrays
  const hugeObj = {};
  for (let i = 0; i < 5000; i++) hugeObj['k' + i] = i;
  let sortCalls = 0;
  const origSort = Array.prototype.sort;
  Array.prototype.sort = function instrumentedSort(...args) {
    sortCalls++;
    return origSort.apply(this, args);
  };
  try {
    expectFault(() => json.canonicalStringify(hugeObj, { maxKeys: 5 }), 'JsonKeyLimit');
    expectFault(() => json.canonicalStringify(hugeObj, { maxNodes: 5 }), 'JsonLimit');
    expectFault(() => json.canonicalStringify(hugeObj, { maxBytes: 16 }), 'JsonLimit');
    // Regression R3 P1 #2 & P2 #5: two 129-byte keys at maxBytes=16 must fail BEFORE keys.sort()!
    const twoLongKeys = { ['a'.repeat(129)]: 1, ['b'.repeat(129)]: 2 };
    expectFault(() => json.canonicalStringify(twoLongKeys, { maxBytes: 16 }), 'JsonLimit');
    // Regression R4 #1a: two escaped NUL/SOH keys (6 bytes each escaped) at maxBytes=16 must fail BEFORE keys.sort()!
    const escapedNulSohKeys = { '\u0000': 1, '\u0001': 2 };
    expectFault(() => json.canonicalStringify(escapedNulSohKeys, { maxBytes: 16 }), 'JsonLimit');
    assert.equal(sortCalls, 0, 'canonicalStringify must reject cap overflow BEFORE sorting keys');

    // Pending siblings must be counted in maxNodes BEFORE sorting inner object keys:
    // root ({a, b}) sorts once (sortCalls -> 1), then inner {x, y} sees committedNodes=5 > 4 BEFORE sort!
    const pendingSiblingObj = { a: { x: 1, y: 2 }, b: 3 };
    expectFault(() => json.canonicalStringify(pendingSiblingObj, { maxNodes: 4 }), 'JsonLimit');
    assert.equal(sortCalls, 1, 'inner object must fail maxNodes with pending sibling BEFORE sorting inner keys');

    // Regression R4 #1b: pending sibling bytes must be reserved BEFORE sorting inner object keys:
    // root ({a, b}) sorts once (sortCalls -> 2), then inner {x, y} sees committedBytes=19 > 18 BEFORE sort!
    expectFault(() => json.canonicalStringify(pendingSiblingObj, { maxBytes: 18 }), 'JsonLimit');
    assert.equal(sortCalls, 2, 'inner object must fail maxBytes with pending sibling BEFORE sorting inner keys');
  } finally {
    Array.prototype.sort = origSort;
  }

  // Getter on array index 0 grows array mid-serialization; snapshotted length must prevent bypassing maxArrayLength
  const growingArr = [0];
  Object.defineProperty(growingArr, '0', {
    enumerable: true,
    configurable: true,
    get() {
      growingArr.push(1, 2, 3, 4);
      return 0;
    },
  });
  assert.equal(json.canonicalStringify(growingArr, { maxArrayLength: 1 }), '[0]');
  assert.equal(growingArr.length, 5);

  // Regression R5: hostile Proxy array reporting fractional (0.5) or negative (-100) length
  // must be rejected BEFORE reserving bytes/nodes so maxBytes cannot be bypassed
  const fracProxy = new Proxy([0], {
    get(target, prop, receiver) {
      if (prop === 'length') return 0.5;
      return Reflect.get(target, prop, receiver);
    },
  });
  expectFault(() => json.canonicalStringify(fracProxy, { maxBytes: 2 }), 'JsonType');

  const negProxy = new Proxy([], {
    get(target, prop, receiver) {
      if (prop === 'length') return -100;
      return Reflect.get(target, prop, receiver);
    },
  });
  expectFault(() => json.canonicalStringify([negProxy, 'a'.repeat(100)], { maxBytes: 5 }), 'JsonType');

  // Escaped string byte cap triggers incrementally without reading subsequent properties
  let touchedSecond = false;
  const escapedObj = {
    a: '\x00'.repeat(1000),
    get b() {
      touchedSecond = true;
      return 1;
    },
  };
  expectFault(() => json.canonicalStringify(escapedObj, { maxBytes: 32 }), 'JsonLimit');
  assert.equal(touchedSecond, false);

  // Regression R4 #3: prove string escaper aborts incrementally as soon as remaining maxBytes is exceeded
  // (an eager escaper scanning/validating the full string first would hit the trailing lone surrogate and throw JsonUtf8!)
  expectFault(() => json.canonicalStringify('\x00'.repeat(10) + '\uD800', { maxBytes: 27 }), 'JsonLimit');
  expectFault(() => json.canonicalStringify('\x00'.repeat(6000) + '\uD800', { maxBytes: 27 }), 'JsonLimit');
  // Control case: 4 NULs = 26 bytes <= 27, so escaper DOES reach index 4 and catches the lone surrogate!
  expectFault(() => json.canonicalStringify('\x00'.repeat(4) + '\uD800', { maxBytes: 27 }), 'JsonUtf8');

  // Regression P2 #8: iterative depth guard (no RangeError at depth 10000) & reparseable 1e20 numbers
  const deep10k = '['.repeat(10000) + ']'.repeat(10000);
  expectFault(() => json.parseJson(deep10k, { maxBytes: 30000, maxNodes: 30000 }), 'JsonDepth');
  expectFault(() => json.parseJson(deep10k, { maxDepth: 9999, maxBytes: 30000, maxNodes: 30000 }), 'JsonDepth');
  const parsedDeep = json.parseJson(deep10k, { maxDepth: 10000, maxBytes: 30000, maxNodes: 30000 });
  assert.equal(json.canonicalStringify(parsedDeep, { maxDepth: 10000, maxBytes: 30000, maxNodes: 30000 }), deep10k);
  for (const bigNum of [1e20, -1e20, 9007199254740992]) {
    const serialized = json.canonicalStringify(bigNum);
    assert.equal(json.parseJson(serialized), bigNum);
    assert.equal(json.canonicalizeJson(serialized), serialized);
  }
  expectFault(() => json.canonicalStringify(1e20, { safeIntegersOnly: true }), 'JsonNumberRange');
}

// =========================================================================
// 2. Deterministic Checked Math / Numeric Module (JS + Runelle)
// =========================================================================
{
  // Checked safe integer & 32-bit arithmetic
  assert.equal(math.add32(2147483640, 7), 2147483647);
  expectFault(() => math.add32(2147483647, 1), 'MathOverflow');
  expectFault(() => math.sub32(-2147483648, 1), 'MathOverflow');
  expectFault(() => math.mul32(65536, 65536), 'MathOverflow');
  assert.equal(math.div32(-7, 2), -3);
  assert.equal(math.rem32(-7, 2), -1);
  expectFault(() => math.div32(1, 0), 'MathDivision');
  expectFault(() => math.div32(-2147483648, -1), 'MathOverflow');
  expectFault(() => math.abs32(-2147483648), 'MathOverflow');
  assert.equal(math.abs32(-2147483647), 2147483647);

  expectFault(() => math.checkedAdd(math.SAFE_MAX, 1), 'MathOverflow');
  expectFault(() => math.checkedMul(100000000, 100000000), 'MathOverflow');
  expectFault(() => math.checkedAdd(1.5, 2), 'MathType');

  // clamp, gcd, lcm, pow, isqrt
  assert.equal(math.clamp(5, 0, 10), 5);
  assert.equal(math.clamp(-3, 0, 10), 0);
  assert.equal(math.clamp(99, 0, 10), 10);
  expectFault(() => math.clamp(5, 10, 0), 'MathRange');

  assert.equal(math.gcd(48, 18), 6);
  assert.equal(math.gcd(-48, 18), 6);
  assert.equal(math.gcd(0, 0), 0);
  assert.equal(math.gcd(0, -17), 17);
  expectFault(() => math.gcd32(-2147483648, -2147483648), 'MathOverflow');

  assert.equal(math.lcm(12, 18), 36);
  assert.equal(math.lcm(-12, 18), 36);
  assert.equal(math.lcm(0, 18), 0);
  expectFault(() => math.lcm32(100000, 100001), 'MathOverflow');
  expectFault(() => math.lcm(100000000, 100000001), 'MathOverflow');

  assert.equal(math.pow(0, 0), 1);
  assert.equal(math.pow(0, 1000000), 0);
  assert.equal(math.pow(1, 9007199254740991), 1);
  assert.equal(math.pow(-1, 9007199254740991), -1);
  assert.equal(math.pow(-1, 9007199254740990), 1);
  assert.equal(math.pow(2, 52), 4503599627370496);
  expectFault(() => math.pow(2, 53), 'MathOverflow');
  expectFault(() => math.pow(2, -1), 'MathDomain');
  assert.equal(math.pow32(2, 30), 1073741824);
  assert.equal(math.pow32(-2, 31), -2147483648);
  expectFault(() => math.pow32(2, 31), 'MathOverflow');

  assert.equal(math.isqrt(0), 0);
  assert.equal(math.isqrt(1), 1);
  assert.equal(math.isqrt(15), 3);
  assert.equal(math.isqrt(16), 4);
  assert.equal(math.isqrt(9007199254740991), 94906265); // exact floor(sqrt(2^53 - 1))
  assert.equal(math.isqrt32(2147483647), 46340);
  expectFault(() => math.isqrt(-1), 'MathDomain');

  // Checked fixed-point helpers (exact decimal parsing, rounding modes, fail-closed overflow)
  const a = math.fixedFromDecimal('12.345', 4);
  const b = math.fixedFromDecimal('-2.5', 4);
  assert.equal(a, 123450);
  assert.equal(b, -25000);
  assert.equal(math.fixedToString(math.fixedAdd(a, b), 4), '9.8450');
  assert.equal(math.fixedToString(math.fixedSub(a, b), 4), '14.8450');
  assert.equal(math.fixedToString(math.fixedMul(a, b, 4), 4), '-30.8625');
  assert.equal(math.fixedToString(math.fixedDiv(a, b, 4), 4), '-4.9380');
  assert.equal(math.fixedToString(math.fixedSqrt(math.fixedFromInt(2, 6), 6), 6), '1.414213');

  // Rounding modes on 0.005 * 1.000 at scale 2 (half-even vs trunc vs floor vs ceil)
  assert.equal(math.fixedDiv(math.fixedFromInt(1, 2), math.fixedFromInt(2, 2), 2, 'trunc'), 50);
  assert.equal(math.fixedDiv(math.fixedFromInt(1, 2), math.fixedFromInt(3, 2), 2, 'trunc'), 33);
  assert.equal(math.fixedDiv(math.fixedFromInt(1, 2), math.fixedFromInt(3, 2), 2, 'ceil'), 34);
  assert.equal(math.fixedDiv(math.fixedFromInt(-1, 2), math.fixedFromInt(3, 2), 2, 'floor'), -34);
  // Half-even: 2.5 -> 2, 3.5 -> 4
  assert.equal(math.fixedDiv(5, 2, 0, 'half-even'), 2);
  assert.equal(math.fixedDiv(7, 2, 0, 'half-even'), 4);

  expectFault(() => math.fixedFromDecimal('1.23456', 4), 'MathPrecision');
  expectFault(() => math.fixedFromDecimal('1e3', 4), 'MathFormat');
  expectFault(() => math.fixedDiv(100, 0, 4), 'MathDivision');
  expectFault(() => math.fixedMul(math.SAFE_MAX, math.fixedFromInt(2, 4), 4), 'MathOverflow');
  expectFault(() => math.fixedSqrt(-1, 4), 'MathDomain');
  // Regression RC-P2: invalid rounding mode must be rejected up front even on exact quotients
  expectFault(() => math.fixedMul(10, 10, 2, 'invalid'), 'MathOption');
  expectFault(() => math.fixedDiv(10, 2, 0, 'invalid'), 'MathOption');
  expectFault(() => math.fixedDiv(100, 2, 2, 'bogus'), 'MathOption');

  // Pure Runelle stdlib/math.runelle parity via runelle/pure.js
  const mathRunelle = fs.readFileSync('stdlib/math.runelle', 'utf8');
  const evalMath = (imports, expr) => run(`program ${imports} return ${expr}`, undefined, [mathRunelle]);
  assert.equal(evalMath('import math.clamp', 'clamp(15, 0, 10)'), 10);
  assert.equal(evalMath('import math.clamp', 'clamp(-5, 0, 10)'), 0);
  assert.equal(evalMath('import math.gcd', 'gcd(48, 18)'), 6);
  assert.equal(evalMath('import math.gcd', 'gcd(-1071, 462)'), 21);
  assert.equal(evalMath('import math.lcm', 'lcm(12, 18)'), 36);
  assert.equal(evalMath('import math.pow', 'pow(2, 30)'), 1073741824);
  assert.equal(evalMath('import math.pow', 'pow(-2, 31)'), -2147483648);
  assert.equal(evalMath('import math.isqrt', 'isqrt(2147483647)'), 46340);
  assert.equal(evalMath('import math.isqrt', 'isqrt(0)'), 0);
  // Regression RC-P2: fixedMul/fixedDiv use identical decimal-place scale (0..9) in math.runelle and math.js
  assert.equal(evalMath('import math.fixedMul', 'fixedMul(1250, 2400, 3)'), 3000);
  assert.equal(math.fixedMul(1250, 2400, 3), 3000);
  assert.equal(evalMath('import math.fixedDiv', 'fixedDiv(3000, 1250, 3)'), 2400);
  assert.equal(math.fixedDiv(3000, 1250, 3), 2400);
  assert.equal(evalMath('import math.fixedMul', 'fixedMul(100, 200, 2)'), math.fixedMul(100, 200, 2));
  assert.equal(evalMath('import math.fixedMul', 'fixedMul(100, 200, 2)'), 200);
  assert.equal(evalMath('import math.fixedDiv', 'fixedDiv(100, 200, 2)'), math.fixedDiv(100, 200, 2));
  assert.equal(evalMath('import math.fixedDiv', 'fixedDiv(100, 200, 2)'), 50);
  assert.equal(evalMath('import math.fixedMul', 'fixedMul(7, 3, 0)'), math.fixedMul(7, 3, 0));
  assert.equal(evalMath('import math.fixedDiv', 'fixedDiv(7, 2, 0)'), math.fixedDiv(7, 2, 0));
  assert.throws(() => evalMath('import math.fixedMul', 'fixedMul(10, 10, -1)'), e => e.detail?.code === 'Limit');
  assert.throws(() => evalMath('import math.fixedMul', 'fixedMul(10, 10, 10)'), e => e.detail?.code === 'Limit');
  assert.throws(() => evalMath('import math.fixedDiv', 'fixedDiv(10, 2, 10)'), e => e.detail?.code === 'Limit');
  assert.throws(() => evalMath('import math.fixedDiv', 'fixedDiv(10, 0, 2)'), e => e.detail?.code === 'Division');
  assert.throws(() => evalMath('import math.pow', 'pow(2, 31)'), e => e.detail?.code === 'Overflow');
  assert.throws(() => evalMath('import math.abs', 'abs(-2147483648)'), e => e.detail?.code === 'Overflow');
  assert.throws(() => evalMath('import math.isqrt', 'isqrt(-1)'), e => e.detail?.code === 'Division');

  // Regression P2 #10: INT_MIN rem -1 and gcd(INT_MIN, ...) parity between stdlib/math.runelle and JS math
  assert.equal(math.rem32(-2147483648, -1), 0);
  assert.equal(evalMath('import math.rem', 'rem(-2147483648, -1)'), 0);
  assert.equal(math.gcd32(-2147483648, 1), 1);
  assert.equal(evalMath('import math.gcd', 'gcd(-2147483648, 1)'), 1);
  assert.equal(math.gcd32(-2147483648, 4), 4);
  assert.equal(evalMath('import math.gcd', 'gcd(-2147483648, 4)'), 4);
  expectFault(() => math.gcd32(-2147483648, 0), 'MathOverflow');
  assert.throws(() => evalMath('import math.gcd', 'gcd(-2147483648, 0)'), e => e.detail?.code === 'Overflow');
  assert.throws(() => evalMath('import math.gcd', 'gcd(-2147483648, -2147483648)'), e => e.detail?.code === 'Overflow');
}

// =========================================================================
// 3. Deterministic Offline Checksum & Bounded Compression/Codec Module
// =========================================================================
{
  // Known FIPS 180-4 SHA-256 vectors
  assert.equal(
    codec.sha256Hex(Buffer.alloc(0)),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
  assert.equal(
    codec.sha256Hex(Buffer.from('abc', 'utf8')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  assert.equal(
    codec.verifySha256(Buffer.from('abc', 'utf8'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'),
    true
  );
  assert.equal(
    codec.verifySha256(Buffer.from('abd', 'utf8'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'),
    false
  );
  expectFault(() => codec.verifySha256(Buffer.from('abc'), 'NOTHEX'), 'CodecDigestFormat');

  // Known IEEE 802.3 CRC-32 check value ("123456789" -> 0xCBF43926)
  assert.equal(codec.crc32(Buffer.from('123456789', 'ascii')), 0xCBF43926);
  assert.equal(codec.crc32Hex(Buffer.from('123456789', 'ascii')), 'cbf43926');
  assert.equal(codec.verifyCrc32(Buffer.from('123456789', 'ascii'), 0xCBF43926), true);
  assert.equal(codec.verifyCrc32(Buffer.from('123456789', 'ascii'), 'cbf43926'), true);
  assert.equal(codec.verifyCrc32(Buffer.from('123456780', 'ascii'), 'cbf43926'), false);

  // RLE round-trip across empty, literals, runs, mixed, and long runs (> 129)
  const samples = [
    Buffer.alloc(0),
    Buffer.from([0x42]),
    Buffer.from('abcdefg', 'ascii'),
    Buffer.from('aaabbbccc', 'ascii'),
    Buffer.concat([Buffer.from('head'), Buffer.alloc(300, 0x7A), Buffer.from('tail')]),
    Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
  ];
  for (const sample of samples) {
    const encoded = codec.encodeRle(sample);
    const decoded = codec.decodeRle(encoded, { maxExpansionRatio: 64 });
    assert.deepEqual(decoded, sample);
  }

  // RLE bomb protection: 2-byte repeat packet expanding to 129 bytes -> ratio 64.5 > default 16
  const rleBomb = Buffer.from([0xFF, 0x41]); // 129 copies of 'A' from 2 bytes
  expectFault(() => codec.decodeRle(rleBomb, { maxExpansionRatio: 16 }), 'CodecBomb');
  // Max output size protection even if expansion ratio allows it
  expectFault(() => codec.decodeRle(rleBomb, { maxExpansionRatio: 100, maxOutputBytes: 64 }), 'CodecOutputLimit');
  // Truncated RLE streams rejected fail-closed
  expectFault(() => codec.decodeRle(Buffer.from([0x05, 0x41, 0x42])), 'CodecTruncated');
  expectFault(() => codec.decodeRle(Buffer.from([0x85])), 'CodecTruncated');

  // Framed byte-codec round-trip (raw, rle, auto; crc32 & sha256)
  const compressible = Buffer.concat([Buffer.alloc(400, 0x55), Buffer.from('runelle-frame')]);
  const fSha = codec.encodeFrame(compressible, { mode: 'auto', checksum: 'sha256' });
  const decSha = codec.decodeFrame(fSha, { maxExpansionRatio: 64 });
  assert.equal(decSha.mode, 'rle');
  assert.equal(decSha.checksum, 'sha256');
  assert.deepEqual(decSha.data, compressible);

  const incompressible = Buffer.from('0123456789abcdef', 'ascii');
  const fCrc = codec.encodeFrame(incompressible, { mode: 'auto', checksum: 'crc32' });
  const decCrc = codec.decodeFrame(fCrc);
  assert.equal(decCrc.mode, 'raw');
  assert.equal(decCrc.checksum, 'crc32');
  assert.deepEqual(decCrc.data, incompressible);

  // Frame bomb protection: rejected BEFORE decoding
  expectFault(() => codec.decodeFrame(fSha, { maxExpansionRatio: 4 }), 'CodecBomb');
  expectFault(() => codec.decodeFrame(fSha, { maxExpansionRatio: 100, maxOutputBytes: 100 }), 'CodecOutputLimit');

  // Frame tampering: header corruption, payload corruption, trailer corruption, trailing bytes
  const badHeader = Buffer.from(fSha);
  badHeader[8] ^= 0x01;
  expectFault(() => codec.decodeFrame(badHeader, { maxExpansionRatio: 64 }), 'CodecChecksum');

  const badTrailer = Buffer.from(fSha);
  badTrailer[badTrailer.length - 1] ^= 0xFF;
  expectFault(() => codec.decodeFrame(badTrailer, { maxExpansionRatio: 64 }), 'CodecChecksum');

  const badMagic = Buffer.from(fCrc);
  badMagic[0] = 0x00;
  expectFault(() => codec.decodeFrame(badMagic), 'CodecFormat');

  const withTrailing = Buffer.concat([fCrc, Buffer.from([0x00])]);
  expectFault(() => codec.decodeFrame(withTrailing), 'CodecFormat');

  expectFault(() => codec.decodeFrame(fCrc.subarray(0, fCrc.length - 2)), 'CodecTruncated');
  expectFault(() => codec.sha256Hex('not-a-buffer'), 'CodecType');

  // Regression P1 #4 & P2 #8: genuine mid-call snapshot mutation test (mutate & shrink resizable
  // ArrayBuffer BETWEEN pass 1 and pass 2 when output buffer is allocated)
  const resizable = new ArrayBuffer(10, { maxByteLength: 64 });
  const rView = new Uint8Array(resizable);
  rView.set([0x04, 0x41, 0x42, 0x43, 0x44, 0x45, 0x82, 0x5A, 0x00, 0x21]); // "ABCDEZZZZ!"
  const origBufAlloc = Buffer.alloc;
  let allocCount = 0;
  let mutatedMidCall = false;
  Buffer.alloc = function hookedAlloc(size, ...rest) {
    allocCount++;
    // Second Buffer.alloc inside decodeRle is the output buffer allocation (between Pass 1 and Pass 2).
    if (allocCount === 2 && !mutatedMidCall) {
      mutatedMidCall = true;
      rView.fill(0xFF);
      resizable.resize(0);
    }
    return origBufAlloc.call(Buffer, size, ...rest);
  };
  let rDecoded;
  try {
    rDecoded = codec.decodeRle(rView);
  } finally {
    Buffer.alloc = origBufAlloc;
  }
  assert.equal(mutatedMidCall, true);
  assert.equal(rDecoded.toString('ascii'), 'ABCDEZZZZ!');

  const rawSrc = Buffer.from('immutable-payload', 'ascii');
  const rawFrame = codec.encodeFrame(rawSrc, { mode: 'raw', checksum: 'crc32' });
  const rawDec = codec.decodeFrame(rawFrame);
  rawSrc.fill(0x58);
  assert.equal(rawDec.data.toString('ascii'), 'immutable-payload');

  // Regression P1 #5 & P2 #8: encodeFrame enforces caller maxOutputBytes incrementally without
  // allocating an oversized RLE output buffer
  const incompressible500 = Buffer.from(Array.from({ length: 500 }, (_, i) => (i * 37 + 13) & 0xFF));
  const origBufFrom = Buffer.from;
  let maxRleFromLen = 0;
  Buffer.from = function hookedFrom(val, ...rest) {
    if (Array.isArray(val) && val.length > maxRleFromLen) maxRleFromLen = val.length;
    return origBufFrom.call(Buffer, val, ...rest);
  };
  try {
    expectFault(() => codec.encodeFrame(incompressible500, { mode: 'auto', maxOutputBytes: 64 }), 'CodecOutputLimit');
    expectFault(() => codec.encodeFrame(incompressible500, { mode: 'rle', maxOutputBytes: 64 }), 'CodecOutputLimit');
  } finally {
    Buffer.from = origBufFrom;
  }
  assert.equal(maxRleFromLen, 0, 'encodeFrame must abort RLE incrementally before allocating oversized RLE buffer');

  // Regression P2 #9: checksum maxInputBytes cap AND default 129-zero frame decodes cleanly under default limits
  expectFault(() => codec.sha256Hex(Buffer.alloc(32), { maxInputBytes: 16 }), 'CodecInputLimit');
  expectFault(() => codec.crc32(Buffer.alloc(32), { maxInputBytes: 16 }), 'CodecInputLimit');
  const zeros129 = Buffer.alloc(129, 0);
  const defaultFrame129 = codec.encodeFrame(zeros129);
  const decoded129 = codec.decodeFrame(defaultFrame129);
  assert.equal(decoded129.mode, 'rle');
  assert.deepEqual(decoded129.data, zeros129);
}

console.log('Stdlib M12 checks passed');
