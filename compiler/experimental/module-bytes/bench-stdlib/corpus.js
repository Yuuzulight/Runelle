'use strict';

// Runtime-loaded corpora for the 3-workload stdlib competitive benchmark suite:
//   1. csv  : Streaming CSV (stdlib/csv.runelle, 12 frames, strict default profile)
//   2. utf8 : Streaming UTF-8 Validator (stdlib/utf8.runelle, 6 frames, strict default profile)
//   3. math : Checked Integer Math & Decimal Formatting
//             (stdlib/math.runelle + stdlib/signed.runelle, 35 frames,
//              profile: 'extended' + flat-struct SROA + multi-repeat)
//
// All inputs are materialized as raw byte buffers and loaded at runtime from
// batch files into Version-1 264-byte PROT_READ frames (zero constant folding).
const fs = require('node:fs');
const path = require('node:path');

const STDLIB_DIR = path.resolve(__dirname, '../../../../stdlib');
const readStdlib = name => fs.readFileSync(path.join(STDLIB_DIR, name), 'utf8');

const STDLIB_CSV = readStdlib('csv.runelle');
const STDLIB_UTF8 = readStdlib('utf8.runelle');
const STDLIB_MATH = readStdlib('math.runelle');
const STDLIB_SIGNED = readStdlib('signed.runelle');
const STDLIB_DECIMAL = readStdlib('decimal.runelle');
const STDLIB_ASCII = readStdlib('ascii.runelle');
const STDLIB_BOUNDS = readStdlib('bounds.runelle');
const STDLIB_SCALAR = readStdlib('scalar.runelle');

// Exact 12-frame Streaming CSV entry matching ../stdlib-proof.js
const STREAMING_CSV_ENTRY = `program input Bytes
import csv.csv_init
import csv.csv_step
import csv.csv_finish
import csv.csv_field_break
import csv.csv_record_break
fn pack(st:Int, breaks:Int)->Int { return add(mul(st, 1000), breaks) }
fn step(acc:Int, i:Int)->Int {
  return if lt(acc, 0) { acc } else {
    if lt(csv_step(div(acc, 1000), byte(input(), i)), 0) { -1 } else {
      pack(
        csv_step(div(acc, 1000), byte(input(), i)),
        add(
          sub(acc, mul(div(acc, 1000), 1000)),
          if csv_field_break(div(acc, 1000), byte(input(), i)) { 1 }
          else { if csv_record_break(div(acc, 1000), byte(input(), i)) { 10 } else { 0 } }
        )
      )
    }
  }
}
fn finish(final_state:Int)->Int {
  return if lt(final_state, 0) { -1 } else {
    if csv_finish(div(final_state, 1000)) { sub(final_state, mul(div(final_state, 1000), 1000)) } else { -2 }
  }
}
return finish(repeat(length(input()), pack(csv_init(), 0), step))`;

// Exact 6-frame Streaming UTF-8 Validator entry matching ../stdlib-proof.js
const STREAMING_UTF8_ENTRY = `program input Bytes
import utf8.utf8_init
import utf8.utf8_step
import utf8.utf8_finish
fn step(state:Int, i:Int)->Int {
  return if lt(state, 0) { state } else { utf8_step(state, byte(input(), i)) }
}
return utf8_finish(repeat(length(input()), utf8_init(), step))`;

// 35-frame Checked Integer Math & Decimal Formatting entry (profile: 'extended')
// Exercises flat-struct SROA (Pair, PowState, SqrtState, Width, FmtState) and
// nested multi-repeat over runtime byte-encoded batches:
//   byte[0] = op_count (0..19)
//   for each k in 0..op_count-1 at off = 1 + k*13:
//     byte[off]     = opcode:
//       0: gcd(a, b)
//       1: pow(a, b)
//       2: isqrt(a)
//       3: lcm(a, b)
//       4: fixedMul(a, b, c)
//       5: decimalWidth(a)
//       6: decimalByte(a, b)
//       7: format_decimal(a)   (nested SROA repeat over decimalWidth + decimalByte)
//     byte[off+1..4]  = a (int32 LE, full [-2147483648, 2147483647])
//     byte[off+5..8]  = b (int32 LE)
//     byte[off+9..12] = c (int32 LE)
const MATH_DECIMAL_ENTRY = `program input Bytes
import math.gcd
import math.pow
import math.isqrt
import math.lcm
import math.fixedMul
import math.rem
import signed.decimalWidth
import signed.decimalByte
struct FmtState(val:Int, hash:Int)
fn hi32(b3:Int)->Int {
  return if lt(b3, 128) { mul(b3, 16777216) } else { mul(sub(b3, 256), 16777216) }
}
fn i32le(off:Int)->Int {
  return add(
    hi32(byte(input(), add(off, 3))),
    add(
      byte(input(), off),
      add(mul(byte(input(), add(off, 1)), 256), mul(byte(input(), add(off, 2)), 65536))
    )
  )
}
fn fmt_step(st:FmtState, i:Int)->FmtState {
  return FmtState(st.val, add(mul(rem(st.hash, 65521), 131), decimalByte(st.val, i)))
}
fn format_decimal(x:Int)->Int {
  return repeat(decimalWidth(x), FmtState(x, 0), fmt_step).hash
}
fn dispatch(op:Int, a:Int, b:Int, c:Int)->Int {
  return if eq(op, 0) { gcd(a, b) } else {
    if eq(op, 1) { pow(a, b) } else {
      if eq(op, 2) { isqrt(a) } else {
        if eq(op, 3) { lcm(a, b) } else {
          if eq(op, 4) { fixedMul(a, b, c) } else {
            if eq(op, 5) { decimalWidth(a) } else {
              if eq(op, 6) { decimalByte(a, b) } else {
                if eq(op, 7) { format_decimal(a) } else { -1 }
              }
            }
          }
        }
      }
    }
  }
}
fn mix(acc:Int, v:Int)->Int {
  return add(mul(rem(acc, 65521), 31), rem(v, 65521))
}
fn run_at(off:Int)->Int {
  return dispatch(
    byte(input(), off),
    i32le(add(off, 1)),
    i32le(add(off, 5)),
    i32le(add(off, 9))
  )
}
fn fold_step(acc:Int, idx:Int)->Int {
  return if eq(idx, 0) {
    run_at(add(1, mul(idx, 13)))
  } else {
    mix(acc, run_at(add(1, mul(idx, 13))))
  }
}
return repeat(byte(input(), 0), 0, fold_step)`;

const utf8 = s => Buffer.from(s, 'utf8');
const hex = h => Buffer.from(h.replace(/\s+/g, ''), 'hex');
const latin1 = s => Buffer.from(s, 'latin1');

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

function buildCsvCorpus() {
  const cases = [
    // Empty, single-field, empty-field patterns
    { name: 'empty', bytes: utf8('') },
    { name: 'single-char', bytes: utf8('a') },
    { name: 'single-comma', bytes: utf8(',') },
    { name: 'three-empty-fields', bytes: utf8(',,') },
    { name: 'leading-empty', bytes: utf8(',b') },
    { name: 'trailing-empty', bytes: utf8('a,') },
    { name: 'bare-crlf', bytes: utf8('\r\n') },
    { name: 'double-crlf', bytes: utf8('\r\n\r\n') },
    { name: 'empty-grid', bytes: utf8(',,,\r\n,a,,b\r\n,,,') },

    // Multi-row realistic unquoted CSV
    { name: 'two-rows', bytes: utf8('a,b\r\nc,d') },
    { name: 'trailing-crlf', bytes: utf8('k,v\r\nfoo,bar\r\nbaz,qux\r\n') },
    { name: 'scores-table', bytes: utf8('id,name,score\r\n1,alice,95\r\n2,bob,88\r\n3,carol,91') },
    { name: 'spaced-fields', bytes: utf8(' alice , bob , charlie \r\n 10 , 20 , 30 ') },
    { name: 'ascii-punct', bytes: utf8("!#$%&'()*+-./:;<=>?@[\\]^_`{|}~,ok\r\n0,9") },
    { name: 'metrics-log', bytes: utf8('ts,lvl,ms\r\n1001,INFO,12\r\n1002,WARN,45\r\n1003,OK,3') },
    { name: 'wide-row-10col', bytes: utf8('c0,c1,c2,c3,c4,c5,c6,c7,c8,c9\r\n0,1,2,3,4,5,6,7,8,9') },
    { name: 'near-limit-rows', bytes: utf8('a,b,c\r\n1,2,3\r\n4,5,6\r\n7,8,9\r\n10,11,12\r\n13,14,15\r\n16,17,18\r\n19,20,21') },

    // Quoted fields, escaped "", embedded commas, embedded CRLF/LF/CR
    { name: 'empty-quoted', bytes: utf8('""') },
    { name: 'escaped-quotes-only', bytes: utf8('"""","""""""",""') },
    { name: 'quoted-commas', bytes: utf8('"hello, world","a,b,c",plain') },
    { name: 'escaped-double-quote', bytes: utf8('"say ""hi""","x""y""z",end') },
    { name: 'quoted-crlf', bytes: utf8('"line1\r\nline2",after\r\n"next","row"') },
    { name: 'quoted-lf-and-cr', bytes: utf8('"a\nb","c\rd"\r\n"\r","\n"') },
    { name: 'quoted-mixed-ledger', bytes: utf8('sku,desc,qty\r\nA1,"Widget, ""Pro""",12\r\nB2,"Bolt",5') },
    { name: 'quoted-api-log', bytes: utf8('ts,host,msg\r\n100,web,"GET /v1, 200"\r\n101,db,"sync ""ok"""') },
    { name: 'quoted-multiline-user', bytes: utf8('user,note\r\n"ada","a,b\r\nc""d"\r\n"linus",""') },
    { name: 'all-quoted-grid', bytes: utf8('"a","b","c"\r\n"1","2","3"\r\n"4","5","6"\r\n') },
    { name: 'quoted-boundary-spaces', bytes: utf8('"  pad  ","!~",42\r\n"a,b","""q"""') },
    { name: 'quoted-80b-complete', bytes: utf8('"field,1","esc""2","ml\r\n3"\r\n"f4","f5","f6"\r\n"f7","f8","f9"\r\n"end","ok"') },

    // Incomplete EOF rejections (-2)
    { name: 'unterm-single-quote', bytes: utf8('"') },
    { name: 'unterm-quoted-text', bytes: utf8('"abc') },
    { name: 'unterm-second-field', bytes: utf8('a,"unclosed') },
    { name: 'unterm-after-escape', bytes: utf8('"a""b') },
    { name: 'unterm-multiline', bytes: utf8('a,b\r\n"line1\r\nline2') },
    { name: 'trailing-cr-only', bytes: utf8('\r') },
    { name: 'trailing-cr-plain', bytes: utf8('a,b\r') },
    { name: 'trailing-cr-quoted', bytes: utf8('"a","b"\r') },

    // Invalid lexical rejections (-1): quotes, linebreaks, controls, non-ASCII
    { name: 'bad-bare-lf', bytes: utf8('a\nb') },
    { name: 'bad-leading-lf', bytes: utf8('\n') },
    { name: 'bad-lf-rows', bytes: utf8('a,b\nc,d') },
    { name: 'bad-bare-cr-text', bytes: utf8('a\rb') },
    { name: 'bad-double-cr', bytes: utf8('a\r\r') },
    { name: 'bad-cr-space', bytes: utf8('a,b\r c') },
    { name: 'bad-mid-quote', bytes: utf8('a"b') },
    { name: 'bad-quote-in-field2', bytes: utf8('a,b"c,d') },
    { name: 'bad-space-before-quote', bytes: utf8(' "a"') },
    { name: 'bad-space-after-quote', bytes: utf8('"a" ') },
    { name: 'bad-char-after-quote', bytes: utf8('"a"x') },
    { name: 'bad-triple-quote', bytes: utf8('"""') },
    { name: 'bad-empty-quote-tail', bytes: utf8('""x') },
    { name: 'bad-lf-after-quote', bytes: utf8('"a"\n') },
    { name: 'bad-nul-plain', bytes: latin1('a\x00b') },
    { name: 'bad-nul-quoted', bytes: latin1('"a\x00b"') },
    { name: 'bad-tab-plain', bytes: utf8('a,\tb') },
    { name: 'bad-tab-quoted', bytes: utf8('"a\tb"') },
    { name: 'bad-bel-plain', bytes: latin1('a,\x07b') },
    { name: 'bad-vt-quoted', bytes: latin1('"a\x0bb"') },
    { name: 'bad-ff-quoted', bytes: latin1('"a\x0cb"') },
    { name: 'bad-esc-plain', bytes: latin1('a,\x1bb') },
    { name: 'bad-us-plain', bytes: latin1('a,\x1fb') },
    { name: 'bad-del-plain', bytes: latin1('a,\x7fb') },
    { name: 'bad-del-quoted', bytes: latin1('"a\x7fb"') },
    { name: 'bad-high-0x80', bytes: hex('61 2c 80') },
    { name: 'bad-utf8-in-plain', bytes: utf8('a,café') },
    { name: 'bad-utf8-in-quoted', bytes: utf8('"café"') },
    { name: 'bad-0xff', bytes: hex('ff') },
    { name: 'bad-late-ctrl', bytes: latin1('id,name\r\n1,"ok"\r\n2,"bad\x00x"\r\n3,end') },

    // Max-length 256-byte rows (early/mid rejections completing with -1 + valid rows hitting 10k Limit)
    { name: 'max256-early-nul', bytes: latin1('a,b\x00' + 'x'.repeat(252)) },
    { name: 'max256-early-quote', bytes: utf8('id,val\r\n1,bad"q,' + 'z'.repeat(240)) },
    { name: 'max256-mid-lf', bytes: utf8('a,b,c\r\n'.repeat(5) + 'err\nb' + 'x'.repeat(216)) },
    { name: 'max256-mid-cr', bytes: utf8('a,b,c\r\n'.repeat(4) + 'err\r!' + 'y'.repeat(223)) },
    { name: 'max256-mid-tab-quoted', bytes: utf8('"' + 'a'.repeat(40) + '\t' + 'b'.repeat(213) + '"') },
    { name: 'max256-mid-del', bytes: latin1('a,b,c\r\n'.repeat(6) + '\x7f' + 'k'.repeat(213)) },
    { name: 'max256-valid-plain-limit', bytes: utf8('a'.repeat(256)) },
    { name: 'max256-valid-commas-limit', bytes: utf8(','.repeat(256)) },
    { name: 'max256-valid-crlf-limit', bytes: utf8('\r\n'.repeat(128)) },
    { name: 'max256-valid-quoted-limit', bytes: utf8('"' + 'a,b""c\r\n'.repeat(31) + '123456"') },
    { name: 'max256-valid-rows-limit', bytes: utf8(('id,name,val\r\n'.repeat(19) + '1,2,34567').slice(0, 256)) },
    { name: 'max256-valid-mixed-limit', bytes: utf8(('a,"b,c","d""e"\r\n'.repeat(15) + '1,2,3,4,5,6,7,89').slice(0, 256)) },
  ];

  // Deterministic seeded multi-row CSVs (valid completing + mutated) to reach 100 docs.
  const rnd = makeRng(0x1538c24e);
  const alpha = ['a', 'b', '0', '9', ' ', '"', ',', '\r', '\n', '-', '_'];
  const genField = () => {
    const len = rnd() % 6;
    let s = '';
    for (let i = 0; i < len; i++) s += alpha[rnd() % alpha.length];
    return /[",\r\n]/.test(s) || (rnd() % 3 === 0) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  for (let i = 0; i < 14; i++) {
    const rows = 2 + (rnd() % 3);
    const parts = [];
    for (let r = 0; r < rows; r++) {
      const cols = 2 + (rnd() % 3);
      const fields = [];
      for (let c = 0; c < cols; c++) fields.push(genField());
      parts.push(fields.join(','));
    }
    let text = parts.join('\r\n');
    while (text.length > 76 && parts.length > 1) {
      parts.pop();
      text = parts.join('\r\n');
    }
    if (rnd() % 2 === 0 && text.length + 2 <= 76) text += '\r\n';
    cases.push({ name: `seeded-valid-${i}`, bytes: utf8(text) });
  }
  for (let i = 0; i < 7; i++) {
    const base = Buffer.from(cases[cases.length - 14 + i * 2].bytes);
    if (base.length > 0) {
      const badBytes = [0x00, 0x09, 0x0a, 0x0d, 0x22, 0x7f, 0x80];
      base[rnd() % base.length] = badBytes[i % badBytes.length];
    }
    cases.push({ name: `seeded-mut-${i}`, bytes: base });
  }

  for (const tc of cases) {
    if (tc.bytes.length > 256) {
      throw Error(`CSV corpus vector ${tc.name} exceeds 256 bytes: ${tc.bytes.length}`);
    }
  }
  return cases;
}

function buildUtf8Corpus() {
  const cases = [
    // Empty & ASCII
    { name: 'empty', bytes: utf8('') },
    { name: 'nul', bytes: hex('00') },
    { name: 'del-0x7f', bytes: hex('7f') },
    { name: 'ascii-short', bytes: utf8('Runelle 2026!') },
    { name: 'ascii-printable-95', bytes: Buffer.from(Array.from({ length: 95 }, (_, i) => 0x20 + i)) },
    { name: 'ascii-all-128', bytes: Buffer.from(Array.from({ length: 128 }, (_, i) => i)) },

    // Valid 2-byte boundary sequences (U+0080..U+07FF)
    { name: '2b-min-c2-80', bytes: hex('c2 80') },
    { name: '2b-e-acute', bytes: hex('c3 a9') },
    { name: '2b-max-df-bf', bytes: hex('df bf') },
    { name: '2b-latin-greek-cyrillic', bytes: utf8('Café résumé naïve — Ελληνικά — Привет мир') },
    { name: '2b-hebrew-arabic', bytes: utf8('שלום עולם • مرحبا بالعالم') },

    // Valid 3-byte boundary sequences (U+0800..U+FFFF excl. surrogates)
    { name: '3b-min-e0-a0-80', bytes: hex('e0 a0 80') },
    { name: '3b-e0-max-e0-bf-bf', bytes: hex('e0 bf bf') },
    { name: '3b-e1-min', bytes: hex('e1 80 80') },
    { name: '3b-euro', bytes: hex('e2 82 ac') },
    { name: '3b-ed-max-valid', bytes: hex('ed 9f bf') },
    { name: '3b-ee-min-valid', bytes: hex('ee 80 80') },
    { name: '3b-utf8-bom', bytes: hex('ef bb bf') },
    { name: '3b-max-ef-bf-bf', bytes: hex('ef bf bf') },
    { name: '3b-cjk-hangul-indic', bytes: utf8('日本語テスト • 한국어 • हिन्दी • €100 • 中文验证') },

    // Valid 4-byte boundary sequences (U+10000..U+10FFFF)
    { name: '4b-min-f0-90-80-80', bytes: hex('f0 90 80 80') },
    { name: '4b-f0-max', bytes: hex('f0 bf bf bf') },
    { name: '4b-f1-min', bytes: hex('f1 80 80 80') },
    { name: '4b-emoji', bytes: hex('f0 9f 98 80') },
    { name: '4b-f3-max', bytes: hex('f3 bf bf bf') },
    { name: '4b-max-u10ffff', bytes: hex('f4 8f bf bf') },
    { name: '4b-symbols-ancient', bytes: utf8('🚀🔥✨ 𝄞 𐍈 🜁 𠀀 🏳️‍🌈') },

    // Invalid overlong encodings
    { name: 'overlong-2b-c0-80', bytes: hex('c0 80') },
    { name: 'overlong-2b-c0-af', bytes: hex('c0 af') },
    { name: 'overlong-2b-c1-80', bytes: hex('c1 80') },
    { name: 'overlong-2b-c1-bf', bytes: hex('c1 bf') },
    { name: 'overlong-3b-e0-80-80', bytes: hex('e0 80 80') },
    { name: 'overlong-3b-e0-80-af', bytes: hex('e0 80 af') },
    { name: 'overlong-3b-e0-9f-bf', bytes: hex('e0 9f bf') },
    { name: 'overlong-4b-f0-80-80-80', bytes: hex('f0 80 80 80') },
    { name: 'overlong-4b-f0-80-80-af', bytes: hex('f0 80 80 af') },
    { name: 'overlong-4b-f0-8f-bf-bf', bytes: hex('f0 8f bf bf') },

    // Invalid UTF-16 surrogates (U+D800..U+DFFF)
    { name: 'surrogate-d800', bytes: hex('ed a0 80') },
    { name: 'surrogate-db7f', bytes: hex('ed ad bf') },
    { name: 'surrogate-db80', bytes: hex('ed ae 80') },
    { name: 'surrogate-dc00', bytes: hex('ed b0 80') },
    { name: 'surrogate-dfff', bytes: hex('ed bf bf') },
    { name: 'surrogate-cesu8-pair', bytes: hex('ed a0 bd ed b8 80') },

    // Invalid >U+10FFFF and forbidden bytes
    { name: 'above-max-f4-90', bytes: hex('f4 90 80 80') },
    { name: 'above-max-f4-bf', bytes: hex('f4 bf bf bf') },
    { name: 'above-max-f5', bytes: hex('f5 80 80 80') },
    { name: 'above-max-f8-5b', bytes: hex('f8 88 80 80 80') },
    { name: 'above-max-fc-6b', bytes: hex('fc 84 80 80 80 80') },
    { name: 'forbidden-fe', bytes: hex('fe') },
    { name: 'forbidden-ff', bytes: hex('ff') },

    // Invalid continuations & truncated tails
    { name: 'lone-cont-80', bytes: hex('80') },
    { name: 'lone-cont-bf', bytes: hex('bf') },
    { name: 'two-conts', bytes: hex('80 80') },
    { name: 'ascii-lone-cont', bytes: hex('41 80 42') },
    { name: 'bad-cont-2b-ascii', bytes: hex('c2 41') },
    { name: 'bad-cont-2b-lead', bytes: hex('c2 c2') },
    { name: 'bad-cont-3b-b2', bytes: hex('e2 41 82') },
    { name: 'bad-cont-3b-b3', bytes: hex('e2 82 41') },
    { name: 'bad-cont-4b-b2', bytes: hex('f0 41 9f 98') },
    { name: 'bad-cont-4b-b4', bytes: hex('f0 9f 98 41') },
    { name: 'trunc-2b-c2', bytes: hex('c2') },
    { name: 'trunc-2b-df', bytes: hex('df') },
    { name: 'trunc-3b-1', bytes: hex('e0 a0') },
    { name: 'trunc-3b-2', bytes: hex('e2 82') },
    { name: 'trunc-3b-ed', bytes: hex('ed 9f') },
    { name: 'trunc-4b-1', bytes: hex('f0 90') },
    { name: 'trunc-4b-2', bytes: hex('f0 9f 98') },
    { name: 'trunc-4b-f4', bytes: hex('f4 8f bf') },
    { name: 'extra-cont-after-2b', bytes: hex('c3 a9 80') },
    { name: 'extra-cont-after-3b', bytes: hex('e2 82 ac 80') },
    { name: 'extra-cont-after-4b', bytes: hex('f0 9f 98 80 80') },

    // Max-length 256-byte buffers (all complete within 10,000 fuel!)
    { name: 'max256-ascii-prose', bytes: utf8(('GET /v1/utf8?lang=en&ok=1 HTTP/1.1\r\nHost: runelle.dev\r\nAccept: */*\r\n'.repeat(4)).slice(0, 256)) },
    { name: 'max256-2b-repeat', bytes: utf8('é'.repeat(128)) },
    { name: 'max255-3b-repeat', bytes: utf8('€'.repeat(85)) },
    { name: 'max256-3b-plus-bang', bytes: Buffer.concat([utf8('€'.repeat(85)), utf8('!')]) },
    { name: 'max256-4b-emoji', bytes: utf8('😀'.repeat(64)) },
    { name: 'max240-4b-u10ffff', bytes: Buffer.from(Array.from({ length: 240 }, (_, i) => [0xf4, 0x8f, 0xbf, 0xbf][i % 4])) },
    { name: 'max256-4b-u10ffff-limit', bytes: Buffer.from(Array.from({ length: 256 }, (_, i) => [0xf4, 0x8f, 0xbf, 0xbf][i % 4])) },
    { name: 'max256-mixed-multilingual-1', bytes: fitUtf8('Hello café naïve Ελληνικά Привет 日本語 한국어 🚀✨ ', 256) },
    { name: 'max256-mixed-multilingual-2', bytes: fitUtf8('Runelle: résumé, Zürich, 東京, 서울, القاهرة, 🔥𝄞𠀀! ', 256) },
    { name: 'max256-mixed-multilingual-3', bytes: fitUtf8('JSON/CSV/UTF-8 — €99.50 — naïve — 日本語 — 😀🚀 — ', 256) },
    { name: 'max256-tail-trunc-lead', bytes: Buffer.concat([utf8('A'.repeat(255)), hex('f0')]) },
    { name: 'max256-tail-surrogate', bytes: Buffer.concat([fitUtf8('café 東京 ', 253), hex('ed a0 80')]) },
    { name: 'max256-tail-above-max', bytes: Buffer.concat([fitUtf8('Hello 🚀 ', 252), hex('f4 90 80 80')]) },
    { name: 'max256-tail-lone-cont', bytes: Buffer.concat([fitUtf8('Привет мир! ', 255), hex('80')]) },
    { name: 'max256-head-invalid-ff', bytes: Buffer.concat([hex('ff'), utf8('A'.repeat(255))]) },
    { name: 'max256-mid-surrogate', bytes: Buffer.concat([utf8('A'.repeat(128)), hex('ed bf bf'), utf8('B'.repeat(125))]) },
  ];

  // Deterministic seeded mixed-Unicode valid + corrupted buffers -> 100 total docs
  const rnd = makeRng(0x614efb2d);
  for (let i = 0; i < 10; i++) {
    const targetBytes = 40 + (i * 20);
    const chunks = [];
    let total = 0;
    while (total + 4 <= targetBytes) {
      const pick = rnd() % 4;
      let cp;
      if (pick === 0) cp = 0x20 + (rnd() % 0x5f);
      else if (pick === 1) cp = 0x80 + (rnd() % 0x780);
      else if (pick === 2) {
        cp = 0x800 + (rnd() % 0xf800);
        if (cp >= 0xd800 && cp <= 0xdfff) cp = 0x20ac;
      } else {
        cp = 0x10000 + (rnd() % 0x100000);
      }
      const enc = Buffer.from(String.fromCodePoint(cp), 'utf8');
      if (total + enc.length > targetBytes) break;
      chunks.push(enc);
      total += enc.length;
    }
    cases.push({ name: `seeded-valid-${i}`, bytes: Buffer.concat(chunks) });
  }
  for (let i = 0; i < 5; i++) {
    const src = Buffer.from(cases[cases.length - 10 + i * 2].bytes);
    const bad = [0xc0, 0xf5, 0x80, 0xfe, 0xff][i];
    src[rnd() % src.length] = bad;
    cases.push({ name: `seeded-corrupt-${i}`, bytes: src });
  }

  for (const tc of cases) {
    if (tc.bytes.length > 256) {
      throw Error(`UTF-8 corpus vector ${tc.name} exceeds 256 bytes: ${tc.bytes.length}`);
    }
  }
  return cases;
}

// Repeat a valid UTF-8 string up to <= maxBytes without splitting any codepoint,
// padding remaining 1..3 bytes with ASCII '!' so buffer length is exact maxBytes.
function fitUtf8(phrase, maxBytes) {
  const parts = [];
  let len = 0;
  const chars = [...phrase];
  let idx = 0;
  while (len < maxBytes) {
    const b = Buffer.from(chars[idx % chars.length], 'utf8');
    if (len + b.length > maxBytes) {
      parts.push(Buffer.alloc(maxBytes - len, 0x21));
      break;
    }
    parts.push(b);
    len += b.length;
    idx++;
  }
  return Buffer.concat(parts);
}

function packMathBatch(ops) {
  const buf = Buffer.alloc(1 + ops.length * 13);
  buf[0] = ops.length;
  for (let i = 0; i < ops.length; i++) {
    const [op, a = 0, b = 0, c = 0] = ops[i];
    const at = 1 + i * 13;
    buf[at] = op & 0xff;
    buf.writeInt32LE(a | 0, at + 1);
    buf.writeInt32LE(b | 0, at + 5);
    buf.writeInt32LE(c | 0, at + 9);
  }
  return buf;
}

function buildMathCorpus() {
  const INT32_MIN = -2147483648;
  const INT32_MAX = 2147483647;
  const OP = {
    GCD: 0,
    POW: 1,
    ISQRT: 2,
    LCM: 3,
    FIXED_MUL: 4,
    DEC_WIDTH: 5,
    DEC_BYTE: 6,
    FMT_DEC: 7,
  };

  const cases = [
    // Op 0: gcd edge cases + Fibonacci worst-case + INT32_MIN overflow trap
    { name: 'gcd-zero-zero', bytes: packMathBatch([[OP.GCD, 0, 0]]) },
    { name: 'gcd-zero-pos', bytes: packMathBatch([[OP.GCD, 0, 42]]) },
    { name: 'gcd-neg-zero', bytes: packMathBatch([[OP.GCD, -42, 0]]) },
    { name: 'gcd-classic', bytes: packMathBatch([[OP.GCD, 48, 18]]) },
    { name: 'gcd-neg-pos', bytes: packMathBatch([[OP.GCD, -1071, 462]]) },
    { name: 'gcd-both-neg', bytes: packMathBatch([[OP.GCD, -1071, -462]]) },
    { name: 'gcd-fib46-45', bytes: packMathBatch([[OP.GCD, 1836311903, 1134903170]]) },
    { name: 'gcd-fib45-44-neg', bytes: packMathBatch([[OP.GCD, -1134903170, 701408733]]) },
    { name: 'gcd-intmax-adj', bytes: packMathBatch([[OP.GCD, INT32_MAX, INT32_MAX - 1]]) },
    { name: 'gcd-pow2-large', bytes: packMathBatch([[OP.GCD, 1073741824, 536870912]]) },
    { name: 'gcd-intmin-pow2-ok', bytes: packMathBatch([[OP.GCD, INT32_MIN, 1073741824]]) },
    { name: 'gcd-intmin-intmax-ok', bytes: packMathBatch([[OP.GCD, INT32_MIN, INT32_MAX]]) },
    { name: 'gcd-intmin-zero-ovf', bytes: packMathBatch([[OP.GCD, INT32_MIN, 0]]) },
    { name: 'gcd-intmin-intmin-ovf', bytes: packMathBatch([[OP.GCD, INT32_MIN, INT32_MIN]]) },

    // Op 1: pow edge cases + boundaries + Overflow & Division traps
    { name: 'pow-0-0', bytes: packMathBatch([[OP.POW, 0, 0]]) },
    { name: 'pow-0-5', bytes: packMathBatch([[OP.POW, 0, 5]]) },
    { name: 'pow-1-huge', bytes: packMathBatch([[OP.POW, 1, 1000000]]) },
    { name: 'pow-neg1-odd', bytes: packMathBatch([[OP.POW, -1, INT32_MAX]]) },
    { name: 'pow-neg1-even', bytes: packMathBatch([[OP.POW, -1, INT32_MAX - 1]]) },
    { name: 'pow-intmin-1', bytes: packMathBatch([[OP.POW, INT32_MIN, 1]]) },
    { name: 'pow-2-30', bytes: packMathBatch([[OP.POW, 2, 30]]) },
    { name: 'pow-neg2-31-intmin', bytes: packMathBatch([[OP.POW, -2, 31]]) },
    { name: 'pow-3-19', bytes: packMathBatch([[OP.POW, 3, 19]]) },
    { name: 'pow-10-9', bytes: packMathBatch([[OP.POW, 10, 9]]) },
    { name: 'pow-neg10-9', bytes: packMathBatch([[OP.POW, -10, 9]]) },
    { name: 'pow-46340-sq', bytes: packMathBatch([[OP.POW, 46340, 2]]) },
    { name: 'pow-2-31-ovf', bytes: packMathBatch([[OP.POW, 2, 31]]) },
    { name: 'pow-neg2-32-ovf', bytes: packMathBatch([[OP.POW, -2, 32]]) },
    { name: 'pow-3-20-ovf', bytes: packMathBatch([[OP.POW, 3, 20]]) },
    { name: 'pow-46341-sq-ovf', bytes: packMathBatch([[OP.POW, 46341, 2]]) },
    { name: 'pow-negexp-div', bytes: packMathBatch([[OP.POW, 2, -1]]) },
    { name: 'pow-negexp-0-div', bytes: packMathBatch([[OP.POW, 0, -5]]) },

    // Op 2: isqrt edge cases + binary search full range + Division traps
    { name: 'isqrt-0', bytes: packMathBatch([[OP.ISQRT, 0]]) },
    { name: 'isqrt-1', bytes: packMathBatch([[OP.ISQRT, 1]]) },
    { name: 'isqrt-2', bytes: packMathBatch([[OP.ISQRT, 2]]) },
    { name: 'isqrt-15', bytes: packMathBatch([[OP.ISQRT, 15]]) },
    { name: 'isqrt-16', bytes: packMathBatch([[OP.ISQRT, 16]]) },
    { name: 'isqrt-10000', bytes: packMathBatch([[OP.ISQRT, 10000]]) },
    { name: 'isqrt-1e9-minus1', bytes: packMathBatch([[OP.ISQRT, 999999999]]) },
    { name: 'isqrt-46340sq-minus1', bytes: packMathBatch([[OP.ISQRT, 2147395599]]) },
    { name: 'isqrt-46340sq', bytes: packMathBatch([[OP.ISQRT, 2147395600]]) },
    { name: 'isqrt-intmax', bytes: packMathBatch([[OP.ISQRT, INT32_MAX]]) },
    { name: 'isqrt-neg1-div', bytes: packMathBatch([[OP.ISQRT, -1]]) },
    { name: 'isqrt-intmin-div', bytes: packMathBatch([[OP.ISQRT, INT32_MIN]]) },

    // Op 3: lcm edge cases + Overflow traps
    { name: 'lcm-0-0', bytes: packMathBatch([[OP.LCM, 0, 0]]) },
    { name: 'lcm-0-pos', bytes: packMathBatch([[OP.LCM, 0, 12345]]) },
    { name: 'lcm-pos-0', bytes: packMathBatch([[OP.LCM, 12345, 0]]) },
    { name: 'lcm-12-18', bytes: packMathBatch([[OP.LCM, 12, 18]]) },
    { name: 'lcm-neg-12-18', bytes: packMathBatch([[OP.LCM, -12, 18]]) },
    { name: 'lcm-46340-46339', bytes: packMathBatch([[OP.LCM, 46340, 46339]]) },
    { name: 'lcm-1m-1p5m', bytes: packMathBatch([[OP.LCM, 1000000, 1500000]]) },
    { name: 'lcm-intmax-1', bytes: packMathBatch([[OP.LCM, INT32_MAX, 1]]) },
    { name: 'lcm-50k-50001-ovf', bytes: packMathBatch([[OP.LCM, 50000, 50001]]) },
    { name: 'lcm-intmin-2-ovf', bytes: packMathBatch([[OP.LCM, INT32_MIN, 2]]) },

    // Op 4: fixedMul across scales 0..9 + Overflow & preserved-fuel Limit traps
    { name: 'fixedMul-s0', bytes: packMathBatch([[OP.FIXED_MUL, 12345, 6789, 0]]) },
    { name: 'fixedMul-s2', bytes: packMathBatch([[OP.FIXED_MUL, 12345, 6789, 2]]) },
    { name: 'fixedMul-s4', bytes: packMathBatch([[OP.FIXED_MUL, 123456, 7890, 4]]) },
    { name: 'fixedMul-s6-neg', bytes: packMathBatch([[OP.FIXED_MUL, -50000, 40000, 6]]) },
    { name: 'fixedMul-s9-max', bytes: packMathBatch([[OP.FIXED_MUL, 46340, 46340, 9]]) },
    { name: 'fixedMul-s5-neg-neg', bytes: packMathBatch([[OP.FIXED_MUL, -46340, -46340, 5]]) },
    { name: 'fixedMul-zero-intmax', bytes: packMathBatch([[OP.FIXED_MUL, 0, INT32_MAX, 9]]) },
    { name: 'fixedMul-ovf', bytes: packMathBatch([[OP.FIXED_MUL, 100000, 100000, 4]]) },
    { name: 'fixedMul-intmin-neg1-ovf', bytes: packMathBatch([[OP.FIXED_MUL, INT32_MIN, -1, 0]]) },
    { name: 'fixedMul-scale-neg1-limit', bytes: packMathBatch([[OP.FIXED_MUL, 100, 200, -1]]) },
    { name: 'fixedMul-scale-10-limit', bytes: packMathBatch([[OP.FIXED_MUL, 100, 200, 10]]) },

    // Op 5: decimalWidth across full i32 range
    { name: 'decWidth-0', bytes: packMathBatch([[OP.DEC_WIDTH, 0]]) },
    { name: 'decWidth-9', bytes: packMathBatch([[OP.DEC_WIDTH, 9]]) },
    { name: 'decWidth-10', bytes: packMathBatch([[OP.DEC_WIDTH, 10]]) },
    { name: 'decWidth-neg1', bytes: packMathBatch([[OP.DEC_WIDTH, -1]]) },
    { name: 'decWidth-neg999999', bytes: packMathBatch([[OP.DEC_WIDTH, -999999]]) },
    { name: 'decWidth-intmax', bytes: packMathBatch([[OP.DEC_WIDTH, INT32_MAX]]) },
    { name: 'decWidth-intmin', bytes: packMathBatch([[OP.DEC_WIDTH, INT32_MIN]]) },

    // Op 6: decimalByte across sign, first/mid/last digits, and OOB (-1)
    { name: 'decByte-0-ok', bytes: packMathBatch([[OP.DEC_BYTE, 0, 0]]) },
    { name: 'decByte-0-oob-neg', bytes: packMathBatch([[OP.DEC_BYTE, 0, -1]]) },
    { name: 'decByte-0-oob-hi', bytes: packMathBatch([[OP.DEC_BYTE, 0, 1]]) },
    { name: 'decByte-intmax-0', bytes: packMathBatch([[OP.DEC_BYTE, INT32_MAX, 0]]) },
    { name: 'decByte-intmax-9', bytes: packMathBatch([[OP.DEC_BYTE, INT32_MAX, 9]]) },
    { name: 'decByte-intmin-sign', bytes: packMathBatch([[OP.DEC_BYTE, INT32_MIN, 0]]) },
    { name: 'decByte-intmin-d1', bytes: packMathBatch([[OP.DEC_BYTE, INT32_MIN, 1]]) },
    { name: 'decByte-intmin-d10', bytes: packMathBatch([[OP.DEC_BYTE, INT32_MIN, 10]]) },
    { name: 'decByte-intmin-oob', bytes: packMathBatch([[OP.DEC_BYTE, INT32_MIN, 11]]) },

    // Op 7: format_decimal (nested SROA FmtState repeat over decimalWidth + decimalByte)
    { name: 'fmtDec-0', bytes: packMathBatch([[OP.FMT_DEC, 0]]) },
    { name: 'fmtDec-neg7', bytes: packMathBatch([[OP.FMT_DEC, -7]]) },
    { name: 'fmtDec-12345', bytes: packMathBatch([[OP.FMT_DEC, 12345]]) },
    { name: 'fmtDec-neg987654', bytes: packMathBatch([[OP.FMT_DEC, -987654]]) },
    { name: 'fmtDec-intmax', bytes: packMathBatch([[OP.FMT_DEC, INT32_MAX]]) },
    { name: 'fmtDec-intmin', bytes: packMathBatch([[OP.FMT_DEC, INT32_MIN]]) },

    // Multi-op runtime batches (up to 16 ops / 209B frames) exercising nested multi-repeat
    {
      name: 'batch-4-arith',
      bytes: packMathBatch([
        [OP.GCD, 1071, 462],
        [OP.POW, 3, 12],
        [OP.ISQRT, 1000000000],
        [OP.LCM, 120, 450],
      ]),
    },
    {
      name: 'batch-6-mixed',
      bytes: packMathBatch([
        [OP.GCD, 1836311903, 1134903170],
        [OP.FIXED_MUL, 123456, 7890, 4],
        [OP.ISQRT, INT32_MAX],
        [OP.DEC_WIDTH, INT32_MIN],
        [OP.DEC_BYTE, INT32_MIN, 10],
        [OP.POW, -2, 31],
      ]),
    },
    {
      name: 'batch-8-all-ops',
      bytes: packMathBatch([
        [OP.GCD, 1836311903, 1134903170],
        [OP.POW, 2, 30],
        [OP.ISQRT, INT32_MAX],
        [OP.LCM, 46340, 46339],
        [OP.FIXED_MUL, 123456, 7890, 4],
        [OP.DEC_WIDTH, INT32_MIN],
        [OP.DEC_BYTE, INT32_MIN, 0],
        [OP.FMT_DEC, -12345],
      ]),
    },
    {
      name: 'batch-10-fixed-scales',
      bytes: packMathBatch([
        [OP.FIXED_MUL, 1000, 2000, 0],
        [OP.FIXED_MUL, 1000, 2000, 1],
        [OP.FIXED_MUL, 1000, 2000, 2],
        [OP.FIXED_MUL, 1000, 2000, 3],
        [OP.FIXED_MUL, 1000, 2000, 4],
        [OP.FIXED_MUL, 1000, 2000, 5],
        [OP.FIXED_MUL, 1000, 2000, 6],
        [OP.FIXED_MUL, 10000, 20000, 7],
        [OP.FIXED_MUL, 10000, 20000, 8],
        [OP.FIXED_MUL, 46340, 46340, 9],
      ]),
    },
    {
      name: 'batch-19-maxframe-248b',
      bytes: packMathBatch([
        [OP.FIXED_MUL, 1000, 2000, 0],
        [OP.FIXED_MUL, 1000, 2000, 1],
        [OP.FIXED_MUL, 1000, 2000, 2],
        [OP.FIXED_MUL, 1000, 2000, 3],
        [OP.FIXED_MUL, 1000, 2000, 4],
        [OP.FIXED_MUL, 1000, 2000, 5],
        [OP.FIXED_MUL, 1000, 2000, 6],
        [OP.FIXED_MUL, 10000, 20000, 7],
        [OP.FIXED_MUL, 10000, 20000, 8],
        [OP.FIXED_MUL, 46340, 46340, 9],
        [OP.DEC_WIDTH, 0],
        [OP.DEC_WIDTH, 42],
        [OP.DEC_WIDTH, -42],
        [OP.DEC_WIDTH, INT32_MAX],
        [OP.DEC_WIDTH, INT32_MIN],
        [OP.DEC_BYTE, INT32_MAX, 0],
        [OP.DEC_BYTE, INT32_MAX, 9],
        [OP.DEC_BYTE, INT32_MIN, 0],
        [OP.DEC_BYTE, INT32_MIN, 10],
      ]),
    },
    {
      name: 'batch-11-dec-bytes-intmin',
      bytes: packMathBatch(Array.from({ length: 11 }, (_, i) => [OP.DEC_BYTE, INT32_MIN, i])),
    },
    {
      name: 'batch-mid-ovf',
      bytes: packMathBatch([
        [OP.GCD, 84, 36],
        [OP.ISQRT, 144],
        [OP.POW, 2, 31],
        [OP.DEC_WIDTH, 123],
      ]),
    },
    {
      name: 'batch-mid-div',
      bytes: packMathBatch([
        [OP.LCM, 15, 25],
        [OP.FIXED_MUL, 500, 400, 2],
        [OP.ISQRT, -9],
        [OP.FMT_DEC, 99],
      ]),
    },
    {
      name: 'batch-mid-limit-scale',
      bytes: packMathBatch([
        [OP.POW, 5, 6],
        [OP.DEC_WIDTH, -42],
        [OP.FIXED_MUL, 10, 20, 10],
        [OP.GCD, 9, 6],
      ]),
    },
    {
      name: 'batch-12-fib-fuel-limit',
      bytes: packMathBatch(Array.from({ length: 12 }, () => [OP.GCD, 1836311903, 1134903170])),
    },
    {
      name: 'batch-4-fmt-fuel-limit',
      bytes: packMathBatch([
        [OP.FMT_DEC, INT32_MIN],
        [OP.FMT_DEC, INT32_MAX],
        [OP.FMT_DEC, -1234567890],
        [OP.FMT_DEC, 1987654321],
      ]),
    },

    // Structural / Bounds / Unknown-op cases
    { name: 'zero-ops', bytes: Buffer.from([0]) },
    { name: 'unknown-op-99', bytes: packMathBatch([[99, 1, 2, 3]]) },
    { name: 'empty-bounds', bytes: Buffer.alloc(0) },
    { name: 'trunc-1op-bounds', bytes: Buffer.from([1, 0, 1, 2]) },
    { name: 'trunc-3op-mid-bounds', bytes: Buffer.concat([packMathBatch([[OP.GCD, 12, 8], [OP.ISQRT, 81]]).subarray(0), Buffer.from([OP.POW, 2, 0])]) },
  ];

  // Fix trunc-3op-mid-bounds header count byte to 3
  cases[cases.length - 1].bytes[0] = 3;

  for (const tc of cases) {
    if (tc.bytes.length > 256) {
      throw Error(`Math corpus vector ${tc.name} exceeds 256 bytes: ${tc.bytes.length}`);
    }
  }
  return cases;
}

const CSV_CORPUS = buildCsvCorpus();
const UTF8_CORPUS = buildUtf8Corpus();
const MATH_CORPUS = buildMathCorpus();

const WORKLOAD_SPECS = {
  csv: {
    name: 'csv',
    label: `Streaming CSV (stdlib/csv.runelle, 12 frames, ${CSV_CORPUS.length} docs)`,
    entry: STREAMING_CSV_ENTRY,
    libs: [STDLIB_CSV],
    profileOpts: undefined,
    corpus: CSV_CORPUS,
  },
  utf8: {
    name: 'utf8',
    label: `Streaming UTF-8 Validator (stdlib/utf8.runelle, 6 frames, ${UTF8_CORPUS.length} docs)`,
    entry: STREAMING_UTF8_ENTRY,
    libs: [STDLIB_UTF8],
    profileOpts: undefined,
    corpus: UTF8_CORPUS,
  },
  math: {
    name: 'math',
    label: `Checked Math & Decimal (stdlib/math+signed, 35 frames, extended SROA, ${MATH_CORPUS.length} batches)`,
    entry: MATH_DECIMAL_ENTRY,
    libs: [STDLIB_MATH, STDLIB_SIGNED, STDLIB_DECIMAL, STDLIB_ASCII, STDLIB_BOUNDS, STDLIB_SCALAR],
    profileOpts: { profile: 'extended' },
    corpus: MATH_CORPUS,
  },
};

module.exports = {
  STDLIB_CSV,
  STDLIB_UTF8,
  STDLIB_MATH,
  STDLIB_SIGNED,
  STDLIB_DECIMAL,
  STDLIB_ASCII,
  STDLIB_BOUNDS,
  STDLIB_SCALAR,
  STREAMING_CSV_ENTRY,
  STREAMING_UTF8_ENTRY,
  MATH_DECIMAL_ENTRY,
  CSV_CORPUS,
  UTF8_CORPUS,
  MATH_CORPUS,
  WORKLOAD_SPECS,
  packMathBatch,
};
