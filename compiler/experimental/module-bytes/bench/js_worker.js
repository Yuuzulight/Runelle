'use strict';

const fs = require('node:fs');
const { performance } = require('node:perf_hooks');
const { parse, evaluate } = require('../../../../runelle/pure');
const mb = require('..');
const { STDLIB_JSON, STREAMING_JSON_ENTRY, SYNTHETIC_PARCEL } = require('../json-corpus');

const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};

function mix64(h, res) {
  return BigInt.asUintN(64, h ^ BigInt.asUintN(64, res + 0x9e3779b97f4a7c15n + (h << 6n) + (h >> 2n)));
}

const [, , workload, batchPath, repsArg, dumpPath] = process.argv;
const reps = Number(repsArg);
if (!['json', 'parcel'].includes(workload) || !batchPath || !Number.isInteger(reps) || reps <= 0) {
  process.exit(2);
}

const buf = fs.readFileSync(batchPath);
const count = buf.readUInt32LE(0);
const jobs = new Array(count);
for (let i = 0; i < count; i++) {
  const at = 4 + i * 268;
  const frame = new Uint8Array(buf.buffer.slice(buf.byteOffset + at + 4, buf.byteOffset + at + 268));
  const owner = mb.openFrame(frame);
  jobs[i] = { fuel: buf.readUInt32LE(at), bytes: owner.slice() };
}

const entry = workload === 'json' ? STREAMING_JSON_ENTRY : SYNTHETIC_PARCEL.entry;
const libs = workload === 'json' ? [STDLIB_JSON] : SYNTHETIC_PARCEL.libs;

const out = Buffer.alloc(count * 8);
const t0 = performance.now();
const prog = parse(entry, libs);
let checksum = 0n;
for (let i = 0; i < count; i++) {
  let raw;
  try {
    raw = BigInt(evaluate(prog.root, [], jobs[i].bytes));
  } catch (e) {
    const code = e?.detail?.code;
    if (!FAULT_CODE[code]) throw e;
    raw = FAULT_CODE[code];
  }
  out.writeBigInt64LE(raw, i * 8);
  checksum = mix64(checksum, raw);
}
const cold_ns = Math.round((performance.now() - t0) * 1e6);

let warmSum = 0n;
const w0 = performance.now();
for (let rep = 0; rep < reps; rep++) {
  for (let i = 0; i < count; i++) {
    let raw;
    try {
      raw = BigInt(evaluate(prog.root, [], jobs[i].bytes));
    } catch (e) {
      const code = e?.detail?.code;
      if (!FAULT_CODE[code]) throw e;
      raw = FAULT_CODE[code];
    }
    warmSum = mix64(warmSum, raw);
  }
}
const warm_ns = Math.round((performance.now() - w0) * 1e6);

if (dumpPath) fs.writeFileSync(dumpPath, out);
const rss_kb = process.resourceUsage().maxRSS;
console.log(JSON.stringify({
  cold_ns,
  warm_ns,
  reps,
  count,
  checksum: checksum.toString(16).padStart(16, '0'),
  warm_checksum: warmSum.toString(16).padStart(16, '0'),
  rss_kb,
}));
