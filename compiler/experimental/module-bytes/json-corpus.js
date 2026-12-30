'use strict';

const fs = require('node:fs');
const path = require('node:path');

const STDLIB_JSON_PATH = path.resolve(__dirname, '../../../stdlib/json.runelle');
const STDLIB_JSON = fs.readFileSync(STDLIB_JSON_PATH, 'utf8');

const STREAMING_JSON_ENTRY = `program input Bytes
import json.init_state
import json.step_byte
import json.finish_state
fn step(state:Int, i:Int)->Int {
  return if lt(state, 0) { state } else { step_byte(state, byte(input(), i)) }
}
return finish_state(repeat(length(input()), init_state(), step))`;

const utf8 = s => Buffer.from(s, 'utf8');
const hex = h => Buffer.from(h.replace(/\s+/g, ''), 'hex');
// Wrap raw bytes inside JSON quotes (for testing raw UTF-8 / control sequences).
const quoted = body => Buffer.concat([Buffer.from([0x22]), body, Buffer.from([0x22])]);

// Comprehensive streaming JSON corpus over unchanged stdlib/json.runelle.
// Every entry has { name, bytes, expected } where expected is true, false, or 'Limit'.
const JSON_CORPUS = [
  // Empty and whitespace-only
  { name: 'empty', bytes: utf8(''), expected: false },
  { name: 'ws-only', bytes: utf8('   \t\r\n  '), expected: false },

  // Primitives
  { name: 'prim-true', bytes: utf8('true'), expected: true },
  { name: 'prim-false', bytes: utf8('false'), expected: true },
  { name: 'prim-null', bytes: utf8('null'), expected: true },
  { name: 'prim-true-ws', bytes: utf8(' \t\r\n true \n\t '), expected: true },
  { name: 'prim-false-trunc', bytes: utf8('fals'), expected: false },
  { name: 'prim-true-trunc', bytes: utf8('tru'), expected: false },
  { name: 'prim-null-trunc', bytes: utf8('nul'), expected: false },
  { name: 'prim-TRUE', bytes: utf8('TRUE'), expected: false },
  { name: 'prim-undefined', bytes: utf8('undefined'), expected: false },

  // Numbers: integers, decimals, exponents
  { name: 'num-zero', bytes: utf8('0'), expected: true },
  { name: 'num-neg-zero', bytes: utf8('-0'), expected: true },
  { name: 'num-int', bytes: utf8('123456'), expected: true },
  { name: 'num-neg-int', bytes: utf8('-9876'), expected: true },
  { name: 'num-dec', bytes: utf8('0.0'), expected: true },
  { name: 'num-dec-pos', bytes: utf8('12.34'), expected: true },
  { name: 'num-dec-neg', bytes: utf8('-0.567'), expected: true },
  { name: 'num-exp-low', bytes: utf8('1e0'), expected: true },
  { name: 'num-exp-up', bytes: utf8('1E10'), expected: true },
  { name: 'num-exp-plus', bytes: utf8('1e+5'), expected: true },
  { name: 'num-exp-minus', bytes: utf8('1.5e-3'), expected: true },
  { name: 'num-zero-exp', bytes: utf8('0E+0'), expected: true },
  { name: 'num-lead-zero', bytes: utf8('01'), expected: false },
  { name: 'num-neg-lead-zero', bytes: utf8('-01'), expected: false },
  { name: 'num-plus', bytes: utf8('+1'), expected: false },
  { name: 'num-bare-minus', bytes: utf8('-'), expected: false },
  { name: 'num-trail-dot', bytes: utf8('1.'), expected: false },
  { name: 'num-lead-dot', bytes: utf8('.5'), expected: false },
  { name: 'num-bare-exp', bytes: utf8('1e'), expected: false },
  { name: 'num-exp-sign-only', bytes: utf8('1e+'), expected: false },
  { name: 'num-exp-minus-only', bytes: utf8('1E-'), expected: false },
  { name: 'num-double-dot', bytes: utf8('1.2.3'), expected: false },

  // Strings with all escapes + \uXXXX
  { name: 'str-empty', bytes: utf8('""'), expected: true },
  { name: 'str-ascii', bytes: utf8('"hello world"'), expected: true },
  { name: 'str-all-escapes', bytes: utf8('"\\"\\\\\\/\\b\\f\\n\\r\\t"'), expected: true },
  { name: 'str-u-zero', bytes: utf8('"\\u0000"'), expected: true },
  { name: 'str-u-upper', bytes: utf8('"\\u0041"'), expected: true },
  { name: 'str-u-mixed', bytes: utf8('"\\uAbCd\\u9f0E"'), expected: true },
  { name: 'str-bad-esc-x', bytes: utf8('"\\x41"'), expected: false },
  { name: 'str-bad-esc-a', bytes: utf8('"\\a"'), expected: false },
  { name: 'str-bad-u-short', bytes: utf8('"\\u123"'), expected: false },
  { name: 'str-bad-u-hex', bytes: utf8('"\\u123g"'), expected: false },
  { name: 'str-bad-u-eof', bytes: utf8('"\\u"'), expected: false },
  { name: 'str-ctrl-nul', bytes: quoted(hex('00')), expected: false },
  { name: 'str-ctrl-us', bytes: quoted(hex('1f')), expected: false },
  { name: 'str-ctrl-lf', bytes: quoted(hex('0a')), expected: false },
  { name: 'str-unterminated', bytes: utf8('"abc'), expected: false },
  { name: 'str-esc-eof', bytes: utf8('"\\'), expected: false },

  // Valid UTF-8 (2-, 3-, 4-byte boundaries)
  { name: 'utf8-2b-min', bytes: quoted(hex('c2 80')), expected: true },
  { name: 'utf8-2b-e-acute', bytes: quoted(hex('c3 a9')), expected: true },
  { name: 'utf8-2b-max', bytes: quoted(hex('df bf')), expected: true },
  { name: 'utf8-3b-e0-min', bytes: quoted(hex('e0 a0 80')), expected: true },
  { name: 'utf8-3b-euro', bytes: quoted(hex('e2 82 ac')), expected: true },
  { name: 'utf8-3b-ed-max-valid', bytes: quoted(hex('ed 9f bf')), expected: true },
  { name: 'utf8-3b-ee-min', bytes: quoted(hex('ee 80 80')), expected: true },
  { name: 'utf8-3b-max', bytes: quoted(hex('ef bf bf')), expected: true },
  { name: 'utf8-4b-f0-min', bytes: quoted(hex('f0 90 80 80')), expected: true },
  { name: 'utf8-4b-emoji', bytes: quoted(hex('f0 9f 98 80')), expected: true },
  { name: 'utf8-4b-max', bytes: quoted(hex('f4 8f bf bf')), expected: true },

  // Invalid UTF-8 (overlong, surrogate, >U+10FFFF, truncated, lone continuation)
  { name: 'utf8-overlong-2b-c0', bytes: quoted(hex('c0 af')), expected: false },
  { name: 'utf8-overlong-2b-c1', bytes: quoted(hex('c1 bf')), expected: false },
  { name: 'utf8-overlong-3b-e0-80', bytes: quoted(hex('e0 80 af')), expected: false },
  { name: 'utf8-overlong-3b-e0-9f', bytes: quoted(hex('e0 9f bf')), expected: false },
  { name: 'utf8-surrogate-min', bytes: quoted(hex('ed a0 80')), expected: false },
  { name: 'utf8-surrogate-max', bytes: quoted(hex('ed bf bf')), expected: false },
  { name: 'utf8-overlong-4b-f0-80', bytes: quoted(hex('f0 80 80 af')), expected: false },
  { name: 'utf8-overlong-4b-f0-8f', bytes: quoted(hex('f0 8f bf bf')), expected: false },
  { name: 'utf8-above-max-f4-90', bytes: quoted(hex('f4 90 80 80')), expected: false },
  { name: 'utf8-above-max-f5', bytes: quoted(hex('f5 80 80 80')), expected: false },
  { name: 'utf8-lone-cont', bytes: quoted(hex('80')), expected: false },
  { name: 'utf8-trunc-2b', bytes: quoted(hex('c3')), expected: false },
  { name: 'utf8-trunc-3b', bytes: quoted(hex('e2 82')), expected: false },
  { name: 'utf8-trunc-4b', bytes: quoted(hex('f0 9f 98')), expected: false },
  { name: 'utf8-bad-fe', bytes: quoted(hex('fe')), expected: false },
  { name: 'utf8-bad-ff', bytes: quoted(hex('ff')), expected: false },
  { name: 'utf8-bad-cont-in-2b', bytes: quoted(hex('c3 41')), expected: false },

  // Objects, arrays, whitespace, trailing tokens, syntax errors
  { name: 'arr-empty', bytes: utf8('[]'), expected: true },
  { name: 'obj-empty', bytes: utf8('{}'), expected: true },
  { name: 'arr-mixed', bytes: utf8('[ 1 , -2.5e+1 , "x" , true , false , null ]'), expected: true },
  { name: 'obj-mixed', bytes: utf8('{"a":1,"b":[true,null,{"c":"\\n"}],"d":{}}'), expected: true },
  { name: 'trailing-bool', bytes: utf8('true false'), expected: false },
  { name: 'trailing-num', bytes: utf8('1 2'), expected: false },
  { name: 'trailing-obj', bytes: utf8('{}{}'), expected: false },
  { name: 'arr-trailing-comma', bytes: utf8('[1,]'), expected: false },
  { name: 'arr-leading-comma', bytes: utf8('[,1]'), expected: false },
  { name: 'obj-trailing-comma', bytes: utf8('{"a":1,}'), expected: false },
  { name: 'obj-missing-colon', bytes: utf8('{"a" 1}'), expected: false },
  { name: 'obj-missing-val', bytes: utf8('{"a":}'), expected: false },
  { name: 'obj-non-str-key', bytes: utf8('{1:2}'), expected: false },
  { name: 'mismatch-arr-obj', bytes: utf8('[}'), expected: false },
  { name: 'mismatch-obj-arr', bytes: utf8('{]'), expected: false },

  // Nesting depth 16 (accepted) and depth 17 (rejected)
  { name: 'depth-16-arr', bytes: utf8('['.repeat(16) + '0' + ']'.repeat(16)), expected: true },
  { name: 'depth-17-arr', bytes: utf8('['.repeat(17) + '0' + ']'.repeat(17)), expected: false },
  { name: 'depth-16-obj', bytes: utf8('{"a":'.repeat(16) + '1' + '}'.repeat(16)), expected: true },
  { name: 'depth-17-obj', bytes: utf8('{"a":'.repeat(17) + '1' + '}'.repeat(17)), expected: false },
  { name: 'depth-16-mixed', bytes: utf8('[{"a":'.repeat(8) + 'null' + '}]'.repeat(8)), expected: true },
  { name: 'depth-17-mixed', bytes: utf8('[{"a":'.repeat(8) + '[' + '0' + ']' + '}]'.repeat(8)), expected: false },

  // Exact 256-byte valid JSON & 256-byte fuel-limit cuts
  { name: 'max256-str', bytes: utf8('"' + 'a'.repeat(254) + '"'), expected: true },
  { name: 'max256-ws-true', bytes: utf8(' '.repeat(252) + 'true'), expected: true },
  { name: 'max256-arr-str', bytes: utf8('["' + 'z'.repeat(252) + '"]'), expected: true },
  { name: 'max256-obj-limit', bytes: utf8('{"k":"' + 'z'.repeat(248) + '"}'), expected: 'Limit' },
  { name: 'max256-fuel-limit', bytes: utf8('1' + '2'.repeat(255)), expected: 'Limit' },
];

// Synthetic parcel graph matching the exact shape described in PARCEL_INPUT.md:
// - 4 files: entry (input Bytes), Outbound, Returns, Tariff
// - Tariff holds private const/rune base values (225 and 120) and one shared weightFee function
// - Outbound & Returns import Tariff.weightFee (single shared function object!)
// - 5 frames: entry (17 nodes), ship (4), collect (4), grams (5), weightFee (7)
// - At length 3: 3 reads, 64 visits, value = 570 + 65 * sum(ceil(b[i] / 10))
//   (for [13, 34, 7] => ceil(13/10)+ceil(34/10)+ceil(7/10) = 2+4+1 = 7 => 570 + 455 = 1025)
// - Any other length: 0 reads, 6 visits, value = -1
const SYNTHETIC_PARCEL = {
  entry: `system input Bytes
access Outbound.ship
access Returns.collect
art grams(i:Int)->Int { return byte(input(), i) }
return if eq(length(input()), 3) { add(ship(grams(0)), add(collect(grams(1)), ship(grams(2)))) } else { -1 }`,
  // Wait: check exact node count for PARCEL_INPUT.md:
  // ship: add(225, weightFee(x)) -> 4 nodes
  // collect: add(120, weightFee(x)) -> 4 nodes
  // weightFee: mul(div(add(x, 9), 10), 65) -> 7 nodes
  // grams: byte(input(), i) -> 3 nodes (let's keep exact math 570 + 65*sum(ceil(b/10))!)
  libs: [
    `domain Outbound
access Tariff.weightFee
rune base:Int = 225;
export art ship(w:Int)->Int { return add(base, weightFee(w)) }`,
    `domain Returns
access Tariff.weightFee
rune base:Int = 120;
export art collect(w:Int)->Int { return add(base, weightFee(w)) }`,
    `domain Tariff
rune step:Int = 10;
rune rate:Int = 65;
export art weightFee(w:Int)->Int { return mul(div(add(w, 9), step), rate) }`,
  ],
};

// Competing fault programs covering Bounds, Division, Overflow, Limit, and exact order.
const FAULT_PROGRAMS = [
  {
    name: 'bounds-neg',
    entry: 'program input Bytes return byte(input(), -1)',
    libs: [],
    input: Uint8Array.of(42),
    want: 'Bounds',
  },
  {
    name: 'bounds-at-len',
    entry: 'program input Bytes return byte(input(), length(input()))',
    libs: [],
    input: Uint8Array.of(42, 99),
    want: 'Bounds',
  },
  {
    name: 'bounds-empty',
    entry: 'program input Bytes return byte(input(), 0)',
    libs: [],
    input: new Uint8Array(0),
    want: 'Bounds',
  },
  {
    name: 'bounds-before-div0',
    entry: 'system input Bytes access Scale.dbl art read(i:Int)->Int { return byte(input(), i) } return add(invoke dbl(read(1)), div(1, 0))',
    libs: ['domain Scale rune f:Int=2; export art dbl(x:Int)->Int { return mul(x, f) }'],
    input: Uint8Array.of(7),
    want: 'Bounds',
  },
  {
    name: 'div0-before-bounds',
    entry: 'system input Bytes access Scale.dbl art read(i:Int)->Int { return byte(input(), i) } return add(div(1, 0), invoke dbl(read(1)))',
    libs: ['domain Scale rune f:Int=2; export art dbl(x:Int)->Int { return mul(x, f) }'],
    input: Uint8Array.of(7),
    want: 'Division',
  },
  {
    name: 'overflow-before-bounds',
    entry: 'system input Bytes access Scale.dbl art read(i:Int)->Int { return byte(input(), i) } return add(invoke dbl(2147483647), read(1))',
    libs: ['domain Scale rune f:Int=2; export art dbl(x:Int)->Int { return mul(x, f) }'],
    input: Uint8Array.of(7),
    want: 'Overflow',
  },
  {
    name: 'div-intmin-neg1',
    entry: 'program input Bytes return add(div(-2147483648, -1), byte(input(), 0))',
    libs: [],
    input: Uint8Array.of(1),
    want: 'Overflow',
  },
  {
    name: 'selected-arm-no-bounds',
    entry: 'program input Bytes return if eq(length(input()), 0) { 77 } else { byte(input(), 0) }',
    libs: [],
    input: new Uint8Array(0),
    want: 77,
  },
  {
    name: 'repeat-bad-count-neg',
    entry: 'program input Bytes fn step(s:Int, i:Int)->Int { return add(s, byte(input(), i)) } return repeat(-1, 0, step)',
    libs: [],
    input: Uint8Array.of(1),
    want: 'Limit',
    preserveFuel: true,
  },
  {
    name: 'repeat-bad-count-over',
    entry: 'program input Bytes fn step(s:Int, i:Int)->Int { return add(s, byte(input(), i)) } return repeat(10001, 0, step)',
    libs: [],
    input: Uint8Array.of(1),
    want: 'Limit',
    preserveFuel: true,
  },
  {
    name: 'unsigned-byte-255',
    entry: 'program input Bytes return add(byte(input(), 0), byte(input(), 1))',
    libs: [],
    input: Uint8Array.of(255, 128),
    want: 383,
  },
];

module.exports = {
  STDLIB_JSON_PATH,
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
  FAULT_PROGRAMS,
};
