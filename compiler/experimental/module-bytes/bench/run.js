'use strict';

// Paired interleaved benchmark suite for module-bytes Priority 5:
//   Workloads:
//     1. streaming-json (stdlib/json.runelle, 31 reachable frames, 103 runtime docs)
//     2. parcel         (5-frame graph, full 1,025 runtime 0..256B vectors)
//   Competitors:
//     - runelle-x64-base (baseline ELF64 linked into host_bench.c)
//     - runelle-x64-opt  (opt-in optimizing ELF64 linked into host_bench.c)
//     - c-gcc            (checked C11 compiled with gcc -O2)
//     - c-clang          (checked C11 compiled with clang -O2)
//     - rust             (checked Rust compiled with rustc -C opt-level=3 -C overflow-checks=on)
//     - wasm             (Direct Wasm via bindWasmModuleBytes.executeFrame in V8)
//     - js               (Stock JS interpreter runelle/pure.js parse + evaluate)
//
// Usage:
//   node compiler/experimental/module-bytes/bench/run.js --mode quick
//   node compiler/experimental/module-bytes/bench/run.js --mode confirm [--out results.json]
//   node compiler/experimental/module-bytes/bench/run.js --mode quick --only base,opt
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { profilePure } = require('../../../../tools/profiler');
const mb = require('..');
const { compileLinuxModuleBytesOpt } = require('../linux-x64-opt');
const { compileLinuxModuleBytesOptV2 } = require('../linux-x64-opt-v2');
const { compileLinuxModuleBytesOptV3 } = require('../linux-x64-opt-v3');
const {
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
} = require('../json-corpus');

const BENCH_DIR = __dirname;
const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};

function parseArgs(argv) {
  let mode = 'quick';
  let outPath = null;
  let only = null;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--mode' && argv[i + 1]) mode = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) outPath = argv[++i];
    else if (argv[i] === '--only' && argv[i + 1]) only = new Set(argv[++i].split(','));
    else throw Error('Unknown arg: ' + argv[i]);
  }
  if (!['quick', 'confirm'].includes(mode)) throw Error('Mode must be quick or confirm');
  return { mode, outPath, only, trials: mode === 'confirm' ? 15 : 7 };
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

function buildJsonJobs() {
  const jobs = [];
  for (const tc of JSON_CORPUS) {
    const frame = mb.encodeFrame(tc.bytes);
    const p = profilePure(STREAMING_JSON_ENTRY, {
      sources: [STDLIB_JSON],
      input: tc.bytes,
      maxFuel: 10000,
      maxTraceEvents: 0,
    });
    const wantRaw = p.fault ? FAULT_CODE[p.fault.code] : BigInt(p.value ? 1 : 0);
    jobs.push({
      label: tc.name,
      bytes: tc.bytes,
      frame,
      fuel: 10000,
      wantRaw,
      wantRem: BigInt(p.fuel.remaining),
    });
  }
  return jobs;
}

function buildParcelJobs() {
  const inputs = [];
  for (let n = 0; n <= 256; n++) inputs.push(new Uint8Array(n).fill(255));
  const sample = Uint8Array.of(13, 34, 7);
  for (let i = 0; i < 3; i++) {
    for (let b = 0; b <= 255; b++) {
      const copy = sample.slice();
      copy[i] = b;
      inputs.push(copy);
    }
  }
  assert.equal(inputs.length, 1025);
  return inputs.map((bytes, idx) => {
    const p = profilePure(SYNTHETIC_PARCEL.entry, {
      sources: SYNTHETIC_PARCEL.libs,
      input: bytes,
      maxFuel: 10000,
      maxTraceEvents: 0,
    });
    assert.equal(p.fault, undefined, 'parcel fault at ' + idx);
    return {
      label: 'parcel-' + idx,
      bytes,
      frame: mb.encodeFrame(bytes),
      fuel: 10000,
      wantRaw: BigInt(p.value),
      wantRem: BigInt(p.fuel.remaining),
    };
  });
}

function verifyDump(dumpPath, jobs, hasFuel, label) {
  const buf = fs.readFileSync(dumpPath);
  const stride = hasFuel ? 16 : 8;
  assert.equal(buf.length, jobs.length * stride, label + ' dump length mismatch');
  for (let i = 0; i < jobs.length; i++) {
    const raw = buf.readBigInt64LE(i * stride);
    assert.equal(raw, jobs[i].wantRaw, `${label} result mismatch at ${jobs[i].label}: got ${raw}, want ${jobs[i].wantRaw}`);
    if (hasFuel) {
      const rem = buf.readBigUInt64LE(i * stride + 8);
      assert.equal(rem, jobs[i].wantRem, `${label} fuel mismatch at ${jobs[i].label}: got ${rem}, want ${jobs[i].wantRem}`);
    }
  }
}

function main() {
  const { mode, outPath, only, trials } = parseArgs(process.argv);
  const toolchain = getToolchain();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-p5-bench-'));
  const opts = { cwd, env: { ...process.env, LC_ALL: 'C' }, timeout: 120000, maxBuffer: 16 * 1024 * 1024 };

  try {
    console.log(`=== Runelle module-bytes P5 Paired Benchmark (${mode}, ${trials} paired trials) ===`);
    console.log(`CPU: ${toolchain.cpu} | Kernel: ${toolchain.kernel} | ${toolchain.arch}`);
    console.log(`Node: ${toolchain.node} | GCC: ${toolchain.gcc} | Clang: ${toolchain.clang} | Rust: ${toolchain.rustc}`);

    // Compile host harness & C/Rust competitors
    const hostO = path.join(cwd, 'host_bench.o');
    execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', path.join(BENCH_DIR, 'host_bench.c'), '-o', hostO], opts);

    const jsonBaseElf = mb.compileLinuxModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'linux-x64');
    const jsonOptElf = compileLinuxModuleBytesOpt(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'linux-x64');
    const jsonOptV2Elf = compileLinuxModuleBytesOptV2(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'linux-x64');
    const jsonOptV3Elf = compileLinuxModuleBytesOptV3(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'linux-x64');
    const parcelBaseElf = mb.compileLinuxModuleBytes(SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, 'linux-x64');
    const parcelOptElf = compileLinuxModuleBytesOpt(SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, 'linux-x64');
    const parcelOptV2Elf = compileLinuxModuleBytesOptV2(SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, 'linux-x64');
    const parcelOptV3Elf = compileLinuxModuleBytesOptV3(SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs, 'linux-x64');

    const linkObj = (name, obj) => {
      const oPath = path.join(cwd, name + '.o');
      const binPath = path.join(cwd, name);
      fs.writeFileSync(oPath, obj);
      execFileSync('gcc', [hostO, oPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', binPath], opts);
      return binPath;
    };

    const bins = {
      'json-base': linkObj('json-base', jsonBaseElf.object),
      'json-opt': linkObj('json-opt', jsonOptElf.object),
      'json-opt-v2': linkObj('json-opt-v2', jsonOptV2Elf.object),
      'json-opt-v3': linkObj('json-opt-v3', jsonOptV3Elf.object),
      'parcel-base': linkObj('parcel-base', parcelBaseElf.object),
      'parcel-opt': linkObj('parcel-opt', parcelOptElf.object),
      'parcel-opt-v2': linkObj('parcel-opt-v2', parcelOptV2Elf.object),
      'parcel-opt-v3': linkObj('parcel-opt-v3', parcelOptV3Elf.object),
      'c-gcc': path.join(cwd, 'c-gcc'),
      'c-clang': path.join(cwd, 'c-clang'),
      'rust': path.join(cwd, 'rust'),
    };
    execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', path.join(BENCH_DIR, 'checked_json_parcel.c'), '-o', bins['c-gcc']], opts);
    execFileSync('clang', ['-std=c11', '-Wall', '-Werror', '-O2', path.join(BENCH_DIR, 'checked_json_parcel.c'), '-o', bins['c-clang']], opts);
    execFileSync('rustc', ['-C', 'opt-level=3', '-C', 'overflow-checks=on', path.join(BENCH_DIR, 'checked_json_parcel.rs'), '-o', bins['rust']], opts);

    const workloads = [
      {
        name: 'json',
        label: 'Streaming JSON (31 frames, 103 docs)',
        jobs: buildJsonJobs(),
        reps: {
          'runelle-x64-base': 2000,
          'runelle-x64-opt': 2000,
          'runelle-x64-opt-v2': 2000,
          'runelle-x64-opt-v3': 2000,
          'c-gcc': 2000,
          'c-clang': 2000,
          'rust': 2000,
          'wasm': 200,
          'js': 10,
        },
        textBytes: {
          base: jsonBaseElf.text.length,
          opt: jsonOptElf.text.length,
          optV2: jsonOptV2Elf.text.length,
          optV3: jsonOptV3Elf.text.length,
          optV3Code: jsonOptV3Elf.codeEnd,
        },
      },
      {
        name: 'parcel',
        label: 'Parcel/Bytes (5 frames, 1025 vectors)',
        jobs: buildParcelJobs(),
        reps: {
          'runelle-x64-base': 1000,
          'runelle-x64-opt': 1000,
          'runelle-x64-opt-v2': 1000,
          'runelle-x64-opt-v3': 1000,
          'c-gcc': 1000,
          'c-clang': 1000,
          'rust': 1000,
          'wasm': 20,
          'js': 20,
        },
        textBytes: {
          base: parcelBaseElf.text.length,
          opt: parcelOptElf.text.length,
          optV2: parcelOptV2Elf.text.length,
          optV3: parcelOptV3Elf.text.length,
          optV3Code: parcelOptV3Elf.codeEnd,
        },
      },
    ];

    const allCompetitors = [
      'runelle-x64-base',
      'runelle-x64-opt',
      'runelle-x64-opt-v2',
      'runelle-x64-opt-v3',
      'c-gcc',
      'c-clang',
      'rust',
      'wasm',
      'js',
    ];
    const competitors = only ? allCompetitors.filter(c => only.has(c) || only.has(c.replace('runelle-x64-', ''))) : allCompetitors;

    const results = { mode, trials, toolchain, workloads: {} };

    for (const wl of workloads) {
      const batchPath = path.join(cwd, wl.name + '.batch');
      writeBatch(batchPath, wl.jobs);
      const dumpPath = path.join(cwd, wl.name + '.dump');

      const data = {};
      for (const comp of competitors) data[comp] = { trials: [], parityPassed: 0, parityTotal: 0 };

      console.log(`\n--- Workload: ${wl.label} ---`);
      console.log(`.text sizes: base=${wl.textBytes.base}B, opt=${wl.textBytes.opt}B (${(wl.textBytes.base / wl.textBytes.opt).toFixed(2)}x smaller), opt-v2=${wl.textBytes.optV2}B (${(wl.textBytes.base / wl.textBytes.optV2).toFixed(2)}x smaller), opt-v3=${wl.textBytes.optV3}B (code=${wl.textBytes.optV3Code}B, ${(wl.textBytes.base / wl.textBytes.optV3).toFixed(2)}x smaller)`);

      for (let t = 0; t < trials; t++) {
        // Rotate competitor order on every trial to cancel drift/cache bias.
        for (let idx = 0; idx < competitors.length; idx++) {
          const comp = competitors[(idx + t) % competitors.length];
          const reps = wl.reps[comp];
          let stdout;
          let hasFuel = true;
          if (comp === 'runelle-x64-base') {
            stdout = execFileSync(bins[wl.name + '-base'], [batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'runelle-x64-opt') {
            stdout = execFileSync(bins[wl.name + '-opt'], [batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'runelle-x64-opt-v2') {
            stdout = execFileSync(bins[wl.name + '-opt-v2'], [batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'runelle-x64-opt-v3') {
            stdout = execFileSync(bins[wl.name + '-opt-v3'], [batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'c-gcc') {
            stdout = execFileSync(bins['c-gcc'], [wl.name, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'c-clang') {
            stdout = execFileSync(bins['c-clang'], [wl.name, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'rust') {
            stdout = execFileSync(bins['rust'], [wl.name, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'wasm') {
            stdout = execFileSync(process.execPath, [path.join(BENCH_DIR, 'wasm_worker.js'), wl.name, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          } else if (comp === 'js') {
            hasFuel = false;
            stdout = execFileSync(process.execPath, [path.join(BENCH_DIR, 'js_worker.js'), wl.name, batchPath, String(reps), dumpPath], { ...opts, encoding: 'utf8' });
          }
          verifyDump(dumpPath, wl.jobs, hasFuel, `${wl.name}/${comp}/t${t}`);
          const rec = JSON.parse(stdout.trim());
          data[comp].trials.push({
            cold_us: rec.cold_ns / 1000,
            warm_ms: rec.warm_ns / 1e6,
            warm_batch_us: (rec.warm_ns / 1000) / reps,
            ns_per_doc: rec.warm_ns / (reps * wl.jobs.length),
            rss_kb: rec.rss_kb,
            reps,
            checksum: rec.checksum,
            warm_checksum: rec.warm_checksum,
          });
          data[comp].parityPassed += wl.jobs.length;
          data[comp].parityTotal += wl.jobs.length;
        }
      }

      // Summaries
      const summary = {};
      console.log('\n| Competitor | Reps | Cold med (µs) | Cold p95 (µs) | Warm batch med (µs) | Warm batch p95 (µs) | ns/doc med | Peak RSS med (KB) | Parity |');
      console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
      for (const comp of competitors) {
        const ts = data[comp].trials;
        const s = {
          reps: wl.reps[comp],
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
        console.log(
          `| ${comp} | ${s.reps} | ${s.cold_med_us.toFixed(1)} | ${s.cold_p95_us.toFixed(1)} | ` +
          `${s.warm_batch_med_us.toFixed(2)} | ${s.warm_batch_p95_us.toFixed(2)} | ` +
          `${s.ns_per_doc_med.toFixed(1)} | ${s.rss_med_kb.toFixed(0)} | ${s.parity} |`
        );
      }

      // Paired ratios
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
      console.log('\nPaired warm speedups (>1.00x means LEFT is faster than RIGHT):');
      const pairs = [
        ['runelle-x64-opt-v3', 'runelle-x64-opt-v2'],
        ['runelle-x64-opt-v3', 'runelle-x64-opt'],
        ['runelle-x64-opt-v3', 'runelle-x64-base'],
        ['runelle-x64-opt-v3', 'c-gcc'],
        ['runelle-x64-opt-v3', 'c-clang'],
        ['runelle-x64-opt-v3', 'rust'],
        ['runelle-x64-opt-v3', 'wasm'],
        ['runelle-x64-opt-v3', 'js'],
        ['runelle-x64-opt-v2', 'runelle-x64-opt'],
        ['runelle-x64-opt-v2', 'runelle-x64-base'],
        ['runelle-x64-opt-v2', 'c-gcc'],
        ['runelle-x64-opt-v2', 'c-clang'],
        ['runelle-x64-opt-v2', 'rust'],
        ['runelle-x64-opt-v2', 'wasm'],
        ['runelle-x64-opt-v2', 'js'],
        ['runelle-x64-opt', 'runelle-x64-base'],
        ['runelle-x64-opt', 'c-gcc'],
        ['runelle-x64-opt', 'c-clang'],
        ['runelle-x64-opt', 'rust'],
        ['runelle-x64-opt', 'wasm'],
        ['runelle-x64-opt', 'js'],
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
        console.log(`  ${a} vs ${b}: median ${sp.median.toFixed(3)}x (min ${sp.min.toFixed(3)}x, max ${sp.max.toFixed(3)}x, wins ${sp.wins}/${sp.trials})`);
      }

      results.workloads[wl.name] = {
        label: wl.label,
        docCount: wl.jobs.length,
        textBytes: wl.textBytes,
        summary,
        ratios,
        raw: data,
      };
    }

    if (outPath) {
      fs.writeFileSync(outPath, JSON.stringify(results, null, 2) + '\n');
      console.log('\nWrote raw results to ' + outPath);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

main();
