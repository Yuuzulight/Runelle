'use strict';

// Paired interleaved competitive benchmark suite across 3 real-world stdlib workloads:
//   Workloads:
//     1. csv  : Streaming CSV (stdlib/csv.runelle, 12 frames, strict default profile)
//     2. utf8 : Streaming UTF-8 Validator (stdlib/utf8.runelle, 6 frames, strict default profile)
//     3. math : Checked Integer Math & Decimal Formatting
//               (stdlib/math.runelle + stdlib/signed.runelle, 35 frames,
//                profile: 'extended' + flat-struct SROA + multi-repeat)
//
//   Competitors:
//     - runelle-x64-base   (baseline ELF64 from linux-x64.js linked into host_bench.c)
//     - runelle-x64-opt-v3 (optimizing ELF64 from linux-x64-opt-v3.js linked into host_bench.c)
//     - c-gcc              (checked C11 compiled with gcc -O2, PROT_READ frames)
//     - c-clang            (checked C11 compiled with clang -O2, PROT_READ frames)
//     - rust               (checked Rust compiled with rustc -C opt-level=3 -C overflow-checks=on, PROT_READ frames)
//     - wasm               (Direct Wasm via bindWasmModuleBytes.executeFrame in V8)
//     - js                 (Stock JS interpreter runelle/pure.js parse + evaluate)
//
// Usage:
//   node compiler/experimental/module-bytes/bench-stdlib/run.js --mode quick
//   node compiler/experimental/module-bytes/bench-stdlib/run.js --mode confirm --out results.json
//   node compiler/experimental/module-bytes/bench-stdlib/run.js --trials 1 --only opt-v3,c-gcc --workloads csv,utf8
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { profilePure } = require('../../../../tools/profiler');
const mb = require('..');
const { compileLinuxModuleBytesOptV3 } = require('../linux-x64-opt-v3');
const { WORKLOAD_SPECS } = require('./corpus');

const BENCH_DIR = __dirname;
const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};

const ALL_COMPETITORS = [
  'runelle-x64-base',
  'runelle-x64-opt-v3',
  'c-gcc',
  'c-clang',
  'rust',
  'wasm',
  'js',
];

const ALL_WORKLOADS = ['csv', 'utf8', 'math'];

const DEFAULT_REPS = {
  csv: {
    'runelle-x64-base': 2000,
    'runelle-x64-opt-v3': 2000,
    'c-gcc': 2000,
    'c-clang': 2000,
    'rust': 2000,
    'wasm': 200,
    'js': 10,
  },
  utf8: {
    'runelle-x64-base': 3000,
    'runelle-x64-opt-v3': 3000,
    'c-gcc': 3000,
    'c-clang': 3000,
    'rust': 3000,
    'wasm': 200,
    'js': 15,
  },
  math: {
    'runelle-x64-base': 4000,
    'runelle-x64-opt-v3': 4000,
    'c-gcc': 4000,
    'c-clang': 4000,
    'rust': 4000,
    'wasm': 200,
    'js': 20,
  },
};

function parseArgs(argv) {
  let mode = 'quick';
  let outPath = null;
  let only = null;
  let workloads = null;
  let trialsOverride = null;
  let repsScale = 1;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--mode' && argv[i + 1]) mode = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) outPath = argv[++i];
    else if (argv[i] === '--only' && argv[i + 1]) only = new Set(argv[++i].split(','));
    else if (argv[i] === '--workloads' && argv[i + 1]) workloads = argv[++i].split(',');
    else if (argv[i] === '--trials' && argv[i + 1]) trialsOverride = Number(argv[++i]);
    else if (argv[i] === '--reps-scale' && argv[i + 1]) repsScale = Number(argv[++i]);
    else throw Error('Unknown arg: ' + argv[i]);
  }
  if (!['quick', 'confirm'].includes(mode)) throw Error('Mode must be quick or confirm');
  if (trialsOverride !== null && (!Number.isInteger(trialsOverride) || trialsOverride <= 0)) {
    throw Error('Invalid --trials value');
  }
  if (!(repsScale > 0)) throw Error('Invalid --reps-scale value');
  return {
    mode,
    outPath,
    only,
    workloads: workloads || ALL_WORKLOADS,
    trials: trialsOverride ?? (mode === 'confirm' ? 15 : 7),
    repsScale,
  };
}

function sortedNums(arr) {
  return [...arr].sort((a, b) => a - b);
}

function median(arr) {
  const s = sortedNums(arr);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function p95(arr) {
  const s = sortedNums(arr);
  const idx = Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1);
  return s[idx];
}

function getToolchain() {
  const grab = (cmd, args) => {
    try { return execFileSync(cmd, args, { encoding: 'utf8' }).trim().split('\n')[0]; }
    catch { return 'unavailable'; }
  };
  return {
    node: process.version,
    gcc: grab('gcc', ['--version']),
    clang: grab('clang', ['--version']),
    rustc: grab('rustc', ['--version']),
    as: grab('as', ['--version']),
    ld: grab('ld', ['--version']),
    cpu: fs.readFileSync('/proc/cpuinfo', 'utf8').match(/^model name\s*:\s*(.+)$/m)?.[1] || os.cpus()[0]?.model || 'unknown',
    kernel: os.release(),
    arch: process.platform + '-' + process.arch,
  };
}

function writeBatch(filePath, jobs) {
  const buf = Buffer.alloc(4 + jobs.length * 268);
  buf.writeUInt32LE(jobs.length, 0);
  for (let i = 0; i < jobs.length; i++) {
    const at = 4 + i * 268;
    buf.writeUInt32LE(jobs[i].fuel >>> 0, at);
    Buffer.from(jobs[i].frame).copy(buf, at + 4);
  }
  fs.writeFileSync(filePath, buf);
}

function buildJobs(spec) {
  return spec.corpus.map(tc => {
    const frame = mb.encodeFrame(tc.bytes);
    const p = profilePure(spec.entry, {
      sources: spec.libs,
      input: tc.bytes,
      maxFuel: 10000,
      maxTraceEvents: 0,
    });
    let wantRaw;
    if (p.fault) {
      wantRaw = FAULT_CODE[p.fault.code];
      assert(wantRaw !== undefined, `Unexpected fault ${p.fault.code} on ${spec.name}/${tc.name}`);
    } else if (typeof p.value === 'boolean') {
      wantRaw = BigInt(p.value ? 1 : 0);
    } else {
      wantRaw = BigInt(p.value);
    }
    return {
      label: tc.name,
      bytes: tc.bytes,
      frame,
      fuel: 10000,
      wantRaw,
      wantRem: BigInt(p.fuel.remaining),
      usedFuel: p.fuel.used,
      fault: p.fault ? p.fault.code : null,
    };
  });
}

function verifyDump(dumpPath, jobs, hasFuel, label) {
  const buf = fs.readFileSync(dumpPath);
  const stride = hasFuel ? 16 : 8;
  assert.equal(buf.length, jobs.length * stride, label + ' dump length mismatch');
  for (let i = 0; i < jobs.length; i++) {
    const raw = buf.readBigInt64LE(i * stride);
    assert.equal(
      raw,
      jobs[i].wantRaw,
      `${label} result mismatch at ${jobs[i].label}: got ${raw}, want ${jobs[i].wantRaw}`
    );
    if (hasFuel) {
      const rem = buf.readBigUInt64LE(i * stride + 8);
      assert.equal(
        rem,
        jobs[i].wantRem,
        `${label} fuel mismatch at ${jobs[i].label}: got ${rem}, want ${jobs[i].wantRem}`
      );
    }
  }
}

function runSuite(config) {
  const { mode, outPath, only, workloads: wlNames, trials, repsScale, quiet } = config;
  const log = quiet ? () => {} : (...args) => console.log(...args);
  const toolchain = getToolchain();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-p8-stdlib-bench-'));
  const opts = { cwd, env: { ...process.env, LC_ALL: 'C' }, timeout: 180000, maxBuffer: 16 * 1024 * 1024 };

  try {
    log(`=== Runelle Stdlib Paired Competitive Benchmark (${mode}, ${trials} paired trials) ===`);
    log(`CPU: ${toolchain.cpu} | Kernel: ${toolchain.kernel} | ${toolchain.arch}`);
    log(`Node: ${toolchain.node} | GCC: ${toolchain.gcc} | Clang: ${toolchain.clang} | Rust: ${toolchain.rustc}`);

    const competitors = only
      ? ALL_COMPETITORS.filter(c => only.has(c) || only.has(c.replace('runelle-x64-', '')))
      : ALL_COMPETITORS;

    // Compile host harness & C/Rust competitors
    const hostO = path.join(cwd, 'host_bench.o');
    execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', path.join(BENCH_DIR, 'host_bench.c'), '-o', hostO], opts);

    const bins = {};
    if (competitors.includes('c-gcc')) {
      bins['c-gcc'] = path.join(cwd, 'c-gcc');
      execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', path.join(BENCH_DIR, 'checked_stdlib.c'), '-o', bins['c-gcc']], opts);
    }
    if (competitors.includes('c-clang')) {
      bins['c-clang'] = path.join(cwd, 'c-clang');
      execFileSync('clang', ['-std=c11', '-Wall', '-Werror', '-O2', path.join(BENCH_DIR, 'checked_stdlib.c'), '-o', bins['c-clang']], opts);
    }
    if (competitors.includes('rust')) {
      bins['rust'] = path.join(cwd, 'rust');
      execFileSync('rustc', ['-C', 'opt-level=3', '-C', 'overflow-checks=on', path.join(BENCH_DIR, 'checked_stdlib.rs'), '-o', bins['rust']], opts);
    }

    const linkObj = (name, obj, text, maxText) => {
      mb.validateElf(obj, text, maxText);
      const oPath = path.join(cwd, name + '.o');
      const binPath = path.join(cwd, name);
      fs.writeFileSync(oPath, obj);
      const disasm = execFileSync('objdump', ['-d', '-M', 'intel', oPath], { ...opts, encoding: 'utf8' });
      mb.assertReadOnlyR13(disasm);
      execFileSync('gcc', [hostO, oPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', binPath], opts);
      return binPath;
    };

    const results = { mode, trials, toolchain, workloads: {} };

    for (const wlName of wlNames) {
      const spec = WORKLOAD_SPECS[wlName];
      if (!spec) throw Error('Unknown workload: ' + wlName);
      const maxText = spec.profileOpts?.profile === 'extended' ? mb.MAX_TEXT_EXTENDED : mb.MAX_TEXT;

      const baseElf = mb.compileLinuxModuleBytes(spec.entry, spec.libs, 'linux-x64', spec.profileOpts);
      const optV3Elf = compileLinuxModuleBytesOptV3(spec.entry, spec.libs, 'linux-x64', spec.profileOpts || {});
      const wasmMod = mb.bindWasmModuleBytes(spec.entry, spec.libs, spec.profileOpts);

      bins[wlName + '-base'] = linkObj(wlName + '-base', baseElf.object, baseElf.text, maxText);
      bins[wlName + '-opt-v3'] = linkObj(wlName + '-opt-v3', optV3Elf.object, optV3Elf.text, maxText);

      const jobs = buildJobs(spec);
      const batchPath = path.join(cwd, wlName + '.batch');
      writeBatch(batchPath, jobs);
      const dumpPath = path.join(cwd, wlName + '.dump');

      const repsFor = {};
      for (const comp of competitors) {
        repsFor[comp] = Math.max(1, Math.round(DEFAULT_REPS[wlName][comp] * repsScale));
      }

      const textBytes = {
        base: baseElf.text.length,
        optV3: optV3Elf.text.length,
        optV3Code: optV3Elf.codeEnd,
        wasm: wasmMod.bytes.length,
      };

      const faultCounts = { Overflow: 0, Division: 0, Limit: 0, Bounds: 0 };
      let totalInputBytes = 0;
      let totalFuel = 0;
      for (const j of jobs) {
        totalInputBytes += j.bytes.length;
        totalFuel += j.usedFuel;
        if (j.fault) faultCounts[j.fault]++;
      }

      const data = {};
      for (const comp of competitors) {
        data[comp] = { trials: [], parityPassed: 0, parityTotal: 0 };
      }

      log(`\n--- Workload: ${spec.label} ---`);
      log(
        `Frames: ${baseElf.plan.frames.length} | Profile: ${spec.profileOpts?.profile || 'default'} | ` +
        `.text: base=${textBytes.base}B, opt-v3=${textBytes.optV3}B (code=${textBytes.optV3Code}B, ` +
        `${(textBytes.base / textBytes.optV3).toFixed(2)}x smaller), wasm=${textBytes.wasm}B`
      );
      log(
        `Corpus: ${jobs.length} docs (${totalInputBytes}B total, ${totalFuel} total fuel, ` +
        `faults: Overflow=${faultCounts.Overflow}, Division=${faultCounts.Division}, ` +
        `Limit=${faultCounts.Limit}, Bounds=${faultCounts.Bounds})`
      );

      for (let t = 0; t < trials; t++) {
        // Rotate competitor order on every trial to cancel thermal/cache/OS drift.
        for (let idx = 0; idx < competitors.length; idx++) {
          const comp = competitors[(idx + t) % competitors.length];
          const reps = repsFor[comp];
          let stdout;
          let hasFuel = true;
          if (comp === 'runelle-x64-base') {
            stdout = execFileSync(bins[wlName + '-base'], [batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'runelle-x64-opt-v3') {
            stdout = execFileSync(bins[wlName + '-opt-v3'], [batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'c-gcc') {
            stdout = execFileSync(bins['c-gcc'], [wlName, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'c-clang') {
            stdout = execFileSync(bins['c-clang'], [wlName, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'rust') {
            stdout = execFileSync(bins['rust'], [wlName, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'wasm') {
            stdout = execFileSync(process.execPath, [path.join(BENCH_DIR, 'wasm_worker.js'), wlName, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'js') {
            hasFuel = false;
            stdout = execFileSync(process.execPath, [path.join(BENCH_DIR, 'js_worker.js'), wlName, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          }
          verifyDump(dumpPath, jobs, hasFuel, `${wlName}/${comp}/t${t}`);
          const rec = JSON.parse(stdout.trim());
          data[comp].trials.push({
            cold_us: rec.cold_ns / 1000,
            warm_ms: rec.warm_ns / 1e6,
            warm_batch_us: (rec.warm_ns / 1000) / reps,
            ns_per_doc: rec.warm_ns / (reps * jobs.length),
            rss_kb: rec.rss_kb,
            reps,
            checksum: rec.checksum,
            warm_checksum: rec.warm_checksum,
          });
          data[comp].parityPassed += jobs.length;
          data[comp].parityTotal += jobs.length;
        }
      }

      // Cross-check deterministic cold checksum equality across all fuel-tracking native/C/Rust/Wasm competitors
      const fuelComps = competitors.filter(c => c !== 'js');
      if (fuelComps.length > 1) {
        const refSum = data[fuelComps[0]].trials[0].checksum;
        for (const comp of fuelComps) {
          for (let t = 0; t < trials; t++) {
            assert.equal(
              data[comp].trials[t].checksum,
              refSum,
              `${wlName}/${comp}/t${t} cold checksum drift`
            );
          }
        }
      }

      const summary = {};
      log('\n| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |');
      log('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
      for (const comp of competitors) {
        const ts = data[comp].trials;
        const s = {
          reps: repsFor[comp],
          cold_med_us: median(ts.map(x => x.cold_us)),
          cold_p95_us: p95(ts.map(x => x.cold_us)),
          warm_batch_med_us: median(ts.map(x => x.warm_batch_us)),
          warm_batch_p95_us: p95(ts.map(x => x.warm_batch_us)),
          ns_per_doc_med: median(ts.map(x => x.ns_per_doc)),
          ns_per_doc_p95: p95(ts.map(x => x.ns_per_doc)),
          rss_med_kb: median(ts.map(x => x.rss_kb)),
          rss_max_kb: Math.max(...ts.map(x => x.rss_kb)),
          parity: `${data[comp].parityPassed}/${data[comp].parityTotal}`,
        };
        summary[comp] = s;
        log(
          `| ${comp} | ${s.reps} | ${s.cold_med_us.toFixed(1)} | ${s.cold_p95_us.toFixed(1)} | ` +
          `${s.warm_batch_med_us.toFixed(2)} | ${s.warm_batch_p95_us.toFixed(2)} | ` +
          `${s.ns_per_doc_med.toFixed(1)} | ${s.rss_med_kb.toFixed(0)} | ${s.parity} |`
        );
      }

      const ratios = {};
      const pairedSpeedup = (a, b) => {
        if (!data[a] || !data[b]) return null;
        const rs = [];
        let wins = 0;
        for (let t = 0; t < trials; t++) {
          const r = data[b].trials[t].warm_batch_us / data[a].trials[t].warm_batch_us;
          rs.push(r);
          if (r > 1) wins++;
        }
        return { median: median(rs), min: Math.min(...rs), max: Math.max(...rs), wins, trials };
      };
      log('\nPaired warm speedups (>1.00x means LEFT is faster than RIGHT):');
      const pairs = [
        ['runelle-x64-opt-v3', 'runelle-x64-base'],
        ['runelle-x64-opt-v3', 'c-gcc'],
        ['runelle-x64-opt-v3', 'c-clang'],
        ['runelle-x64-opt-v3', 'rust'],
        ['runelle-x64-opt-v3', 'wasm'],
        ['runelle-x64-opt-v3', 'js'],
        ['runelle-x64-base', 'c-gcc'],
        ['runelle-x64-base', 'c-clang'],
        ['runelle-x64-base', 'rust'],
        ['runelle-x64-base', 'wasm'],
        ['runelle-x64-base', 'js'],
      ];
      for (const [a, b] of pairs) {
        const sp = pairedSpeedup(a, b);
        if (!sp) continue;
        ratios[`${a}_vs_${b}`] = sp;
        log(`  ${a} vs ${b}: median ${sp.median.toFixed(3)}x (min ${sp.min.toFixed(3)}x, max ${sp.max.toFixed(3)}x, wins ${sp.wins}/${sp.trials})`);
      }

      results.workloads[wlName] = {
        label: spec.label,
        profile: spec.profileOpts?.profile || 'default',
        frames: baseElf.plan.frames.length,
        docCount: jobs.length,
        totalInputBytes,
        totalFuel,
        faultCounts,
        textBytes,
        summary,
        ratios,
        raw: data,
      };
    }

    if (outPath) {
      fs.writeFileSync(outPath, JSON.stringify(results, null, 2) + '\n');
      log('\nWrote raw results to ' + outPath);
    }
    return results;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

if (require.main === module) {
  runSuite(parseArgs(process.argv));
}

module.exports = {
  ALL_COMPETITORS,
  ALL_WORKLOADS,
  DEFAULT_REPS,
  buildJobs,
  runSuite,
};
