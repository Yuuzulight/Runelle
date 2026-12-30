'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { profilePure } = require('../../../../tools/profiler');
const mb = require('..');
const { compileLinuxModuleBytesOptV3 } = require('../linux-x64-opt-v3');
const { STDLIB_SPECS } = require('../stdlib-proof');
const { WORKLOAD_SPECS } = require('./corpus');
const { ALL_COMPETITORS, ALL_WORKLOADS, runSuite } = require('./run');

const BENCH_DIR = __dirname;
const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function p95(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)];
}

test('bench-stdlib corpus structure, stdlib-proof entry alignment, and ELF/r13 invariants', () => {
  const proofCsv = STDLIB_SPECS.find(s => s.name === 'stdlib/csv.runelle');
  const proofUtf8 = STDLIB_SPECS.find(s => s.name === 'stdlib/utf8.runelle');
  assert.equal(WORKLOAD_SPECS.csv.entry, proofCsv.entry);
  assert.equal(WORKLOAD_SPECS.utf8.entry, proofUtf8.entry);

  assert(WORKLOAD_SPECS.csv.corpus.length >= 90);
  assert(WORKLOAD_SPECS.utf8.corpus.length >= 90);
  assert(WORKLOAD_SPECS.math.corpus.length >= 90);

  const expectedFrames = { csv: 12, utf8: 6, math: 35 };
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-bench-stdlib-elf-'));
  try {
    for (const wlName of ALL_WORKLOADS) {
      const spec = WORKLOAD_SPECS[wlName];
      const maxText = spec.profileOpts?.profile === 'extended' ? mb.MAX_TEXT_EXTENDED : mb.MAX_TEXT;
      const base = mb.compileLinuxModuleBytes(spec.entry, spec.libs, 'linux-x64', spec.profileOpts);
      const v3 = compileLinuxModuleBytesOptV3(spec.entry, spec.libs, 'linux-x64', spec.profileOpts || {});
      assert.equal(base.plan.frames.length, expectedFrames[wlName], `${wlName} frame count`);
      assert.equal(v3.plan.frames.length, expectedFrames[wlName], `${wlName} opt-v3 frame count`);
      assert(v3.text.length < base.text.length, `${wlName} opt-v3 .text must shrink vs base`);

      mb.validateElf(base.object, base.text, maxText);
      mb.validateElf(v3.object, v3.text, maxText);

      if (process.platform === 'linux' && process.arch === 'x64') {
        for (const [tag, obj] of [['base', base], ['v3', v3]]) {
          const oPath = path.join(cwd, `${wlName}-${tag}.o`);
          fs.writeFileSync(oPath, obj.object);
          const dis = execFileSync('objdump', ['-d', '-M', 'intel', oPath], { encoding: 'utf8' });
          mb.assertReadOnlyR13(dis);
        }
      }
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('bench-stdlib smoke run: 1 paired trial across all 7 competitors x 3 workloads achieves 100% bit-exact parity', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const res = runSuite({
    mode: 'quick',
    outPath: null,
    only: null,
    workloads: ALL_WORKLOADS,
    trials: 1,
    repsScale: 0.01,
    quiet: true,
  });

  for (const wlName of ALL_WORKLOADS) {
    const wl = res.workloads[wlName];
    assert(wl, `missing workload ${wlName}`);
    for (const comp of ALL_COMPETITORS) {
      assert.equal(wl.summary[comp].parity, `${wl.docCount}/${wl.docCount}`, `${wlName}/${comp} parity`);
      assert(wl.summary[comp].warm_batch_med_us > 0, `${wlName}/${comp} warm time`);
      assert(wl.summary[comp].rss_med_kb > 0, `${wlName}/${comp} rss`);
    }
  }
  // Confirm Workload 3 covers all 4 Runelle fault codes
  const fc = res.workloads.math.faultCounts;
  assert(fc.Overflow > 0 && fc.Division > 0 && fc.Limit > 0 && fc.Bounds > 0, 'math must exercise all 4 fault codes');
});

test('bench-stdlib edge-fuel boundary parity (0, used-1, used, used+1, 10001) across opt-v3, C, and Rust', () => {
  if (process.platform !== 'linux' || process.arch !== 'x64') return;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-bench-stdlib-edge-'));
  try {
    execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', path.join(BENCH_DIR, 'host_bench.c'), '-o', path.join(cwd, 'host.o')]);
    execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', path.join(BENCH_DIR, 'checked_stdlib.c'), '-o', path.join(cwd, 'c-gcc')]);
    execFileSync('rustc', ['-C', 'opt-level=3', '-C', 'overflow-checks=on', path.join(BENCH_DIR, 'checked_stdlib.rs'), '-o', path.join(cwd, 'rust')]);

    const picks = {
      csv: ['empty', 'quoted-mixed-ledger', 'unterm-quoted-text', 'bad-mid-quote', 'max256-early-nul', 'max256-valid-plain-limit'],
      utf8: ['empty', '3b-ed-max-valid', 'surrogate-d800', 'above-max-f4-90', 'max256-mixed-multilingual-1', 'max256-4b-u10ffff-limit'],
      math: [
        'gcd-fib46-45', 'gcd-intmin-zero-ovf', 'pow-neg2-31-intmin', 'pow-2-31-ovf',
        'pow-negexp-div', 'isqrt-intmax', 'isqrt-neg1-div', 'lcm-46340-46339',
        'fixedMul-s9-max', 'fixedMul-scale-10-limit', 'decWidth-intmin', 'decByte-intmin-d10',
        'fmtDec-intmin', 'batch-8-all-ops', 'batch-12-fib-fuel-limit', 'empty-bounds', 'trunc-1op-bounds',
      ],
    };

    for (const wlName of ALL_WORKLOADS) {
      const spec = WORKLOAD_SPECS[wlName];
      const v3 = compileLinuxModuleBytesOptV3(spec.entry, spec.libs, 'linux-x64', spec.profileOpts || {});
      const oPath = path.join(cwd, `${wlName}.o`);
      const v3Bin = path.join(cwd, `${wlName}-v3`);
      fs.writeFileSync(oPath, v3.object);
      execFileSync('gcc', [path.join(cwd, 'host.o'), oPath, '-Wl,-z,noexecstack', '-o', v3Bin]);

      const jobs = [];
      for (const name of picks[wlName]) {
        const tc = spec.corpus.find(c => c.name === name);
        assert(tc, `missing test vector ${wlName}/${name}`);
        const frame = mb.encodeFrame(tc.bytes);
        const full = profilePure(spec.entry, { sources: spec.libs, input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
        const u = full.fuel.used;
        for (const fuel of [...new Set([0, Math.max(0, u - 1), u, Math.min(10000, u + 1), 10001])]) {
          let wantRaw, wantRem;
          if (fuel > 10000) {
            wantRaw = FAULT_CODE.Limit;
            wantRem = 0n;
          } else {
            const p = profilePure(spec.entry, { sources: spec.libs, input: tc.bytes, maxFuel: fuel, maxTraceEvents: 0 });
            wantRaw = p.fault
              ? FAULT_CODE[p.fault.code]
              : BigInt(typeof p.value === 'boolean' ? (p.value ? 1 : 0) : p.value);
            wantRem = BigInt(p.fuel.remaining);
          }
          jobs.push({ label: `${wlName}/${name}@${fuel}`, fuel, frame, wantRaw, wantRem });
        }
      }

      const bp = path.join(cwd, `${wlName}.batch`);
      const batch = Buffer.alloc(4 + jobs.length * 268);
      batch.writeUInt32LE(jobs.length, 0);
      for (let i = 0; i < jobs.length; i++) {
        const at = 4 + i * 268;
        batch.writeUInt32LE(jobs[i].fuel >>> 0, at);
        Buffer.from(jobs[i].frame).copy(batch, at + 4);
      }
      fs.writeFileSync(bp, batch);

      for (const [tag, cmd, args] of [
        ['opt-v3', v3Bin, [bp, '1']],
        ['c-gcc', path.join(cwd, 'c-gcc'), [wlName, bp, '1']],
        ['rust', path.join(cwd, 'rust'), [wlName, bp, '1']],
      ]) {
        const dp = path.join(cwd, `${wlName}-${tag}.dump`);
        execFileSync(cmd, [...args, dp]);
        const d = fs.readFileSync(dp);
        assert.equal(d.length, jobs.length * 16);
        for (let i = 0; i < jobs.length; i++) {
          assert.equal(d.readBigInt64LE(i * 16), jobs[i].wantRaw, `${tag} ${jobs[i].label} raw`);
          assert.equal(d.readBigUInt64LE(i * 16 + 8), jobs[i].wantRem, `${tag} ${jobs[i].label} rem`);
        }
      }
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('saved results-stdlib-quick.json (7 trials) and results-stdlib-confirm.json (15 trials) are self-consistent with 100% parity', () => {
  for (const [file, mode, trials] of [
    ['results-stdlib-quick.json', 'quick', 7],
    ['results-stdlib-confirm.json', 'confirm', 15],
  ]) {
    const json = JSON.parse(fs.readFileSync(path.join(BENCH_DIR, file), 'utf8'));
    assert.equal(json.mode, mode);
    assert.equal(json.trials, trials);
    for (const wlName of ALL_WORKLOADS) {
      const wl = json.workloads[wlName];
      assert(wl, `${file}: missing ${wlName}`);
      assert.equal(wl.docCount, WORKLOAD_SPECS[wlName].corpus.length);
      const fuelSums = new Set();
      for (const comp of ALL_COMPETITORS) {
        const raw = wl.raw[comp];
        const sum = wl.summary[comp];
        assert.equal(raw.trials.length, trials, `${file} ${wlName}/${comp} trial count`);
        assert.equal(raw.parityPassed, trials * wl.docCount);
        assert.equal(raw.parityTotal, trials * wl.docCount);
        assert.equal(sum.parity, `${trials * wl.docCount}/${trials * wl.docCount}`);
        assert(Math.abs(sum.warm_batch_med_us - median(raw.trials.map(t => t.warm_batch_us))) < 1e-6);
        assert(Math.abs(sum.warm_batch_p95_us - p95(raw.trials.map(t => t.warm_batch_us))) < 1e-6);
        assert(Math.abs(sum.ns_per_doc_med - median(raw.trials.map(t => t.ns_per_doc))) < 1e-6);
        if (comp !== 'js') {
          for (const t of raw.trials) fuelSums.add(t.checksum);
        }
      }
      assert.equal(fuelSums.size, 1, `${file} ${wlName}: all fuel-tracking engines must share 1 exact cold checksum`);
    }
  }
});
