'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  if (p <= 0) return sorted[0];
  if (p >= 100) return sorted[sorted.length - 1];
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarizeSeries(values) {
  if (!Array.isArray(values) || !values.length) return null;
  return {
    n: values.length,
    minMs: Number(Math.min(...values).toFixed(6)),
    medianMs: Number(median(values).toFixed(6)),
    p95Ms: Number(percentile(values, 95).toFixed(6)),
    maxMs: Number(Math.max(...values).toFixed(6)),
  };
}

function ratePerSec(amount, ms) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || typeof ms !== 'number' || ms <= 0) {
    return null;
  }
  return Number((amount / (ms * 1e-3) / 1e9).toFixed(3));
}

function overheadPct(checkedMs, uncheckedMs) {
  if (typeof checkedMs !== 'number' || typeof uncheckedMs !== 'number' || uncheckedMs <= 0) {
    return null;
  }
  return Number((((checkedMs - uncheckedMs) / uncheckedMs) * 100).toFixed(2));
}

function ratio(num, den) {
  if (typeof num !== 'number' || typeof den !== 'number' || den <= 0) return null;
  return Number((num / den).toFixed(3));
}

function hasCudaToolchain() {
  const nvcc = spawnSync('nvcc', ['--version'], { encoding: 'utf8' });
  const smi = spawnSync('nvidia-smi', ['-L'], { encoding: 'utf8' });
  const okNvcc = nvcc.status === 0;
  const okSmi = smi.status === 0 && /GPU \d+:/.test(smi.stdout || '');
  return {
    ok: okNvcc && okSmi,
    nvccVersion: okNvcc ? (nvcc.stdout.match(/release [0-9.]+/)?.[0] || nvcc.stdout.trim()) : null,
    gpus: okSmi ? smi.stdout.trim().split('\n') : [],
  };
}

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return !r.error && r.status === 0;
}

function parsePtxasLog(text) {
  if (!text || typeof text !== 'string') return [];
  const entries = [];
  const byKey = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const start = line.match(/Compiling entry function '([^']+)'(?:\s+for\s+'([^']+)')?/);
    if (start) {
      const entry = start[1];
      const arch = start[2] || '';
      const key = `${entry}@${arch}`;
      if (byKey.has(key)) {
        current = byKey.get(key);
      } else {
        current = { entry, registers: null, smemBytes: 0, stackFrameBytes: 0, spillStoresBytes: 0, spillLoadsBytes: 0, cmemBytes: null };
        byKey.set(key, current);
        entries.push(current);
      }
      continue;
    }
    if (!current) continue;
    const frame = line.match(/(\d+)\s+bytes stack frame,\s+(\d+)\s+bytes spill stores,\s+(\d+)\s+bytes spill loads/);
    if (frame) {
      current.stackFrameBytes = Number(frame[1]);
      current.spillStoresBytes = Number(frame[2]);
      current.spillLoadsBytes = Number(frame[3]);
      continue;
    }
    const used = line.match(/Used\s+(\d+)\s+registers/);
    if (used) {
      current.registers = Number(used[1]);
      const smem = line.match(/(\d+)\s+bytes smem/);
      if (smem) current.smemBytes = Number(smem[1]);
      const cmem = line.match(/(\d+)\s+bytes cmem\[0\]/);
      if (cmem) current.cmemBytes = Number(cmem[1]);
    }
  }
  return entries;
}

function parseArgs(argv) {
  const opts = {
    mode: 'quick',
    trials: null,
    seed: 20261230,
    hostOnly: false,
    replayCheck: false,
    includeUnchecked: false,
    noCompetitors: false,
    bin: null,
    cppBin: null,
    rustBin: null,
    ptxasLog: null,
    out: null,
    report: null,
  };
  for (let i = 0; i < argv.length; ++i) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i];
    else if (a === '--trials' && argv[i + 1]) opts.trials = Number(argv[++i]);
    else if (a === '--seed' && argv[i + 1]) opts.seed = Number(argv[++i]);
    else if (a === '--host-only') opts.hostOnly = true;
    else if (a === '--replay-check') opts.replayCheck = true;
    else if (a === '--include-unchecked') opts.includeUnchecked = true;
    else if (a === '--no-competitors') opts.noCompetitors = true;
    else if (a === '--bin' && argv[i + 1]) opts.bin = argv[++i];
    else if (a === '--cpp-bin' && argv[i + 1]) opts.cppBin = argv[++i];
    else if (a === '--rust-bin' && argv[i + 1]) opts.rustBin = argv[++i];
    else if (a === '--ptxas-log' && argv[i + 1]) opts.ptxasLog = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--report' && argv[i + 1]) opts.report = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (opts.mode !== 'quick' && opts.mode !== 'confirm') {
    throw new Error('Invalid --mode (expected quick or confirm)');
  }
  if (opts.trials === null) {
    opts.trials = opts.mode === 'confirm' ? 15 : 6;
  }
  if (opts.mode === 'quick' && (opts.trials < 5 || opts.trials > 7)) {
    throw new Error('Quick mode requires 5-7 paired trials');
  }
  if (opts.mode === 'confirm' && opts.trials < 12) {
    throw new Error('Confirm mode requires at least 12 paired trials');
  }
  if (!Number.isSafeInteger(opts.seed) || opts.seed < 0) {
    throw new Error('Invalid --seed');
  }
  return opts;
}

function buildHostBinary(outDir) {
  const exe = path.join(outDir, 'kit_bench_host');
  const src = path.join(__dirname, 'kit_bench.cu');
  const build = spawnSync('g++', [
    '-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-ffp-contract=off',
    '-DRUNELLE_HOST_TEST', '-x', 'c++', src, '-x', 'none', '-o', exe,
  ], { encoding: 'utf8' });
  if (build.status !== 0) {
    throw new Error('Host benchmark build failed:\n' + (build.stderr || build.stdout));
  }
  return exe;
}

function buildCppCompetitor(outDir) {
  if (!hasCommand('g++')) return null;
  const exe = path.join(outDir, 'competitors_cpu_cpp');
  const src = path.join(__dirname, 'competitors_cpu.cpp');
  const build = spawnSync('g++', [
    '-std=c++17', '-O3', '-march=native', '-ffp-contract=off',
    '-Wall', '-Wextra', '-Werror', src, '-o', exe,
  ], { encoding: 'utf8' });
  if (build.status !== 0) {
    throw new Error('C++ CPU competitor build failed:\n' + (build.stderr || build.stdout));
  }
  return exe;
}

function buildRustCompetitor(outDir) {
  if (!hasCommand('rustc')) return null;
  const exe = path.join(outDir, 'competitors_cpu_rs');
  const src = path.join(__dirname, 'competitors_cpu.rs');
  const build = spawnSync('rustc', [
    '-C', 'opt-level=3', '-C', 'overflow-checks=on', '-D', 'warnings',
    src, '-o', exe,
  ], { encoding: 'utf8' });
  if (build.status !== 0) {
    throw new Error('Rust CPU competitor build failed:\n' + (build.stderr || build.stdout));
  }
  return exe;
}

function runJsonBinary(exe, args) {
  const res = spawnSync(exe, args, { encoding: 'utf8', timeout: 180000 });
  if (res.status !== 0) {
    const err = new Error(`Benchmark binary failed (${exe}, exit ${res.status}): ${res.stderr || res.stdout}`);
    err.exitCode = res.status || 1;
    err.stderrText = res.stderr || '';
    throw err;
  }
  return JSON.parse(res.stdout);
}

function summarizeCompetitorMap(rawCompetitors) {
  const meta = {};
  const byKernel = {};
  for (const [id, raw] of Object.entries(rawCompetitors)) {
    if (!raw) {
      meta[id] = { available: false };
      continue;
    }
    meta[id] = {
      available: true,
      compiler: raw.compiler || null,
      flags: raw.flags || null,
      selfCheckPassed: Boolean(raw.selfCheckPassed),
      peakRssKb: raw.peakRssKb ?? -1,
    };
    byKernel[id] = new Map();
    for (const b of raw.benchmarks) {
      byKernel[id].set(b.kernel, b);
    }
  }
  return { meta, byKernel };
}

function summarizeReport(raw, extraMeta = {}, rawCompetitors = {}) {
  const { meta: competitorMeta, byKernel } = summarizeCompetitorMap(rawCompetitors);
  const hashByKernel = new Map();
  const benches = raw.benchmarks.map(b => {
    hashByKernel.set(b.kernel, b.replayHash);
    const cpuWarm = summarizeSeries(b.cpuWarmMs);
    const gpuWarmE2e = b.gpuWarmE2eMs ? summarizeSeries(b.gpuWarmE2eMs) : null;
    const gpuWarmKernel = b.gpuWarmKernelMs ? summarizeSeries(b.gpuWarmKernelMs) : null;
    const algoBytes = b.algoBytes ?? null;
    const checkedBytes = b.checkedBytes ?? null;
    const ops = b.ops ?? null;
    const throughputUnit = b.throughputUnit || null;

    const competitors = {};
    for (const id of Object.keys(competitorMeta)) {
      const cb = byKernel[id]?.get(b.kernel);
      if (!cb) {
        competitors[id] = { available: false };
        continue;
      }
      const warm = summarizeSeries(cb.warmMs);
      const hashMatch = cb.replayHash === b.replayHash;
      if (!hashMatch) {
        throw new Error(`Replay hash mismatch for ${b.kernel}: cpu-oracle=${b.replayHash} vs ${id}=${cb.replayHash}`);
      }
      competitors[id] = {
        available: true,
        coldMs: cb.coldMs,
        warm,
        replayHash: cb.replayHash,
        hashMatch,
        algoBandwidthGBs: warm ? ratePerSec(algoBytes, warm.medianMs) : null,
        throughputGops: warm ? ratePerSec(ops, warm.medianMs) : null,
      };
    }

    let unchecked = { available: false };
    if (b.unchecked) {
      const uncE2e = summarizeSeries(b.unchecked.gpuWarmE2eMs);
      const uncKernel = summarizeSeries(b.unchecked.gpuWarmKernelMs);
      unchecked = {
        available: true,
        fmaUsed: Boolean(b.unchecked.fmaUsed),
        matchedChecked: Boolean(b.unchecked.matchedChecked),
        peakVramBytes: b.unchecked.peakVramBytes ?? 0,
        gpuColdMs: b.unchecked.gpuColdMs ?? null,
        gpuWarmE2e: uncE2e,
        gpuWarmKernel: uncKernel,
        algoBandwidthGBs: uncKernel ? ratePerSec(algoBytes, uncKernel.medianMs) : null,
        throughputGops: uncKernel ? ratePerSec(ops, uncKernel.medianMs) : null,
        overheadKernelPct: (gpuWarmKernel && uncKernel) ? overheadPct(gpuWarmKernel.medianMs, uncKernel.medianMs) : null,
        overheadE2ePct: (gpuWarmE2e && uncE2e) ? overheadPct(gpuWarmE2e.medianMs, uncE2e.medianMs) : null,
      };
    }

    const cppWarm = competitors['cpu-cpp']?.warm || null;
    const rustWarm = competitors['cpu-rust']?.warm || null;

    return {
      kernel: b.kernel,
      shape: b.shape,
      elements: b.elements,
      algoBytes,
      checkedBytes,
      ops,
      throughputUnit,
      replayHash: b.replayHash,
      peakVramBytes: b.peakVramBytes,
      cpuColdMs: b.cpuColdMs,
      cpuWarm,
      cpuAlgoBandwidthGBs: cpuWarm ? ratePerSec(algoBytes, cpuWarm.medianMs) : null,
      cpuThroughputGops: cpuWarm ? ratePerSec(ops, cpuWarm.medianMs) : null,
      competitors,
      gpuColdMs: b.gpuColdMs ?? null,
      gpuWarmE2e,
      gpuWarmKernel,
      checkedAlgoBandwidthGBs: gpuWarmKernel ? ratePerSec(algoBytes, gpuWarmKernel.medianMs) : null,
      checkedWireBandwidthGBs: gpuWarmKernel ? ratePerSec(checkedBytes, gpuWarmKernel.medianMs) : null,
      checkedThroughputGops: gpuWarmKernel ? ratePerSec(ops, gpuWarmKernel.medianMs) : null,
      unchecked,
      speedupE2e: (cpuWarm && gpuWarmE2e) ? ratio(cpuWarm.medianMs, gpuWarmE2e.medianMs) : null,
      speedupKernel: (cpuWarm && gpuWarmKernel) ? ratio(cpuWarm.medianMs, gpuWarmKernel.medianMs) : null,
      speedupVsCppKernel: (cppWarm && gpuWarmKernel) ? ratio(cppWarm.medianMs, gpuWarmKernel.medianMs) : null,
      speedupVsRustKernel: (rustWarm && gpuWarmKernel) ? ratio(rustWarm.medianMs, gpuWarmKernel.medianMs) : null,
      speedupVsCppE2e: (cppWarm && gpuWarmE2e) ? ratio(cppWarm.medianMs, gpuWarmE2e.medianMs) : null,
      speedupVsRustE2e: (rustWarm && gpuWarmE2e) ? ratio(rustWarm.medianMs, gpuWarmE2e.medianMs) : null,
    };
  });

  if (hashByKernel.has('add_i32') && hashByKernel.has('add_i32_vec4') &&
      hashByKernel.get('add_i32') !== hashByKernel.get('add_i32_vec4')) {
    throw new Error('Replay hash mismatch between add_i32 and add_i32_vec4');
  }
  if (hashByKernel.has('matmul_i32') && hashByKernel.has('matmul_i32_tiled') &&
      hashByKernel.get('matmul_i32') !== hashByKernel.get('matmul_i32_tiled')) {
    throw new Error('Replay hash mismatch between matmul_i32 and matmul_i32_tiled');
  }
  if (hashByKernel.has('matmul_f32') && hashByKernel.has('matmul_f32_tiled') &&
      hashByKernel.get('matmul_f32') !== hashByKernel.get('matmul_f32_tiled')) {
    throw new Error('Replay hash mismatch between matmul_f32 and matmul_f32_tiled');
  }

  return {
    target: raw.target,
    gpuVerified: raw.gpuVerified,
    includeUnchecked: Boolean(raw.includeUnchecked),
    uncheckedNote: raw.uncheckedNote || null,
    mode: raw.mode,
    trials: raw.trials,
    seed: raw.seed,
    device: raw.device,
    arch: raw.arch,
    cudaRuntime: raw.cudaRuntime,
    cudaDriver: raw.cudaDriver,
    peakRssKb: raw.peakRssKb,
    competitorMeta,
    ...extraMeta,
    benchmarks: benches,
  };
}

function fmtNum(v, digits = 3, suffix = '') {
  return (typeof v === 'number' && Number.isFinite(v)) ? `${v.toFixed(digits)}${suffix}` : 'n/a';
}

function renderMarkdownReport(report) {
  const lines = [];
  lines.push('# Runelle RTX 5080 Unified GPU Suite Report');
  lines.push('');
  if (report.gpuVerified) {
    lines.push(`- **GPU Verification Status:** VERIFIED on \`${report.device}\` (\`${report.arch}\`, CUDA runtime ${report.cudaRuntime}, driver ${report.cudaDriver})`);
  } else {
    lines.push('- **GPU Verification Status:** `UNVERIFIED` (`gpuVerified: false` — host-only CPU run; no NVIDIA GPU / `nvcc` executed)');
  }
  lines.push(`- **Mode / Trials / Seed:** \`${report.mode}\` / \`${report.trials}\` / \`${report.seed}\``);
  lines.push(`- **Replay Determinism:** ${report.replayDeterministic === true ? 'PASS' : report.replayDeterministic === false ? 'FAIL' : 'not run'}`);
  lines.push(`- **Generated At:** ${report.generatedAt || new Date().toISOString()}`);
  lines.push(`- **Peak RSS (kit_bench):** ${report.peakRssKb >= 0 ? `${report.peakRssKb} KiB` : 'n/a'}`);
  lines.push('');

  lines.push('## Competitors');
  lines.push('');
  lines.push('| Competitor | Available | Compiler / Flags | Self-Check |');
  lines.push('| --- | --- | --- | --- |');
  lines.push('| `cpu-oracle` | yes | `kit_bench` C++17 host oracle (`-ffp-contract=off`) | yes |');
  for (const [id, m] of Object.entries(report.competitorMeta || {})) {
    lines.push(`| \`${id}\` | ${m.available ? 'yes' : 'no'} | ${m.available ? `\`${m.compiler || ''}\` \`${m.flags || ''}\`` : 'unavailable'} | ${m.available ? (m.selfCheckPassed ? 'yes' : 'no') : 'n/a'} |`);
  }
  lines.push(`| \`cuda-checked\` | ${report.gpuVerified ? 'yes' : 'UNVERIFIED'} | \`--fmad=false --ftz=false --prec-div=true --prec-sqrt=true\` | ${report.gpuVerified ? 'yes' : 'n/a'} |`);
  lines.push(`| \`cuda-unchecked\` | ${report.includeUnchecked ? 'yes' : (report.gpuVerified ? 'skipped' : 'UNVERIFIED')} | wrapping i32 / \`fmaf\` f32 baseline | n/a |`);
  lines.push('');

  lines.push('## Benchmark Summary (Median Warm Timings)');
  lines.push('');
  if (report.gpuVerified) {
    lines.push('| Kernel | Shape | Replay Hash | Oracle (ms) | C++ -O3 (ms) | Rust (ms) | CUDA Chk Kernel (ms) | CUDA Unchk Kernel (ms) | Check Overhead | Throughput | Algo / Wire BW | vs C++ | vs Rust |');
    lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const b of report.benchmarks) {
      const cppMs = b.competitors?.['cpu-cpp']?.warm?.medianMs;
      const rustMs = b.competitors?.['cpu-rust']?.warm?.medianMs;
      const gChk = b.gpuWarmKernel?.medianMs;
      const gUnc = b.unchecked?.gpuWarmKernel?.medianMs;
      const ov = b.unchecked?.overheadKernelPct;
      const tp = b.checkedThroughputGops != null ? `${b.checkedThroughputGops.toFixed(3)} ${b.throughputUnit}` : 'n/a';
      const bw = (b.checkedAlgoBandwidthGBs != null && b.checkedWireBandwidthGBs != null)
        ? `${b.checkedAlgoBandwidthGBs.toFixed(2)} / ${b.checkedWireBandwidthGBs.toFixed(2)} GB/s`
        : 'n/a';
      lines.push(
        `| \`${b.kernel}\` | \`${b.shape}\` | \`${b.replayHash}\` | ${fmtNum(b.cpuWarm?.medianMs, 4)} | ${fmtNum(cppMs, 4)} | ${fmtNum(rustMs, 4)} | ${fmtNum(gChk, 4)} | ${fmtNum(gUnc, 4)} | ${ov != null ? `${ov.toFixed(2)}%` : 'n/a'} | ${tp} | ${bw} | ${fmtNum(b.speedupVsCppKernel, 2, 'x')} | ${fmtNum(b.speedupVsRustKernel, 2, 'x')} |`
      );
    }
    if (report.uncheckedNote) {
      lines.push('');
      lines.push(`> **Unchecked baseline note:** ${report.uncheckedNote}`);
    }
  } else {
    lines.push('| Kernel | Shape | Replay Hash | Oracle (ms) | C++ -O3 (ms) | C++ Rate | Rust (ms) | Rust Rate | GPU Status |');
    lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const b of report.benchmarks) {
      const cpp = b.competitors?.['cpu-cpp'];
      const rust = b.competitors?.['cpu-rust'];
      const cppRate = cpp?.throughputGops != null ? `${cpp.throughputGops.toFixed(3)} ${b.throughputUnit}` : 'n/a';
      const rustRate = rust?.throughputGops != null ? `${rust.throughputGops.toFixed(3)} ${b.throughputUnit}` : 'n/a';
      lines.push(
        `| \`${b.kernel}\` | \`${b.shape}\` | \`${b.replayHash}\` | ${fmtNum(b.cpuWarm?.medianMs, 4)} | ${fmtNum(cpp?.warm?.medianMs, 4)} | ${cppRate} | ${fmtNum(rust?.warm?.medianMs, 4)} | ${rustRate} | UNVERIFIED |`
      );
    }
  }

  if (Array.isArray(report.ptxas) && report.ptxas.length > 0) {
    lines.push('');
    lines.push('## PTXAS Register / Shared-Memory / Spill Report');
    lines.push('');
    lines.push('| Entry Function | Registers | Shared Mem (B) | Stack Frame (B) | Spill Stores (B) | Spill Loads (B) |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const p of report.ptxas) {
      lines.push(`| \`${p.entry}\` | ${p.registers ?? 'n/a'} | ${p.smemBytes} | ${p.stackFrameBytes} | ${p.spillStoresBytes} | ${p.spillLoadsBytes} |`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.hostOnly && !opts.bin) {
    const env = hasCudaToolchain();
    if (!env.ok) {
      console.error('UNVERIFIED: no NVIDIA GPU / nvcc present');
      process.exitCode = 2;
      return;
    }
  }

  let tmpDir = null;
  try {
    const needsTmp = !opts.bin || (!opts.noCompetitors && (!opts.cppBin || !opts.rustBin));
    if (needsTmp) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-cuda-bench-'));
    }
    const exe = opts.bin || buildHostBinary(tmpDir);
    const runArgs = ['--mode', opts.mode, '--trials', String(opts.trials), '--seed', String(opts.seed)];
    if (opts.includeUnchecked) runArgs.push('--include-unchecked');

    const raw1 = runJsonBinary(exe, runArgs);
    let replayDeterministic = null;
    if (opts.replayCheck) {
      const raw2 = runJsonBinary(exe, runArgs);
      replayDeterministic = raw1.benchmarks.every((b, idx) => b.replayHash === raw2.benchmarks[idx].replayHash);
      if (!replayDeterministic) {
        console.error('Replay hash mismatch between identical runs!');
        process.exitCode = 1;
        return;
      }
    }

    const rawCompetitors = {};
    if (!opts.noCompetitors) {
      const compArgs = ['--mode', opts.mode, '--trials', String(opts.trials), '--seed', String(opts.seed)];
      const cppExe = opts.cppBin || buildCppCompetitor(tmpDir);
      rawCompetitors['cpu-cpp'] = cppExe ? runJsonBinary(cppExe, compArgs) : null;
      const rustExe = opts.rustBin || buildRustCompetitor(tmpDir);
      rawCompetitors['cpu-rust'] = rustExe ? runJsonBinary(rustExe, compArgs) : null;
    }

    let ptxas = [];
    if (opts.ptxasLog && fs.existsSync(opts.ptxasLog)) {
      ptxas = parsePtxasLog(fs.readFileSync(opts.ptxasLog, 'utf8'));
    }

    const report = summarizeReport(raw1, {
      replayDeterministic,
      ptxas,
      generatedAt: new Date().toISOString(),
    }, rawCompetitors);

    const jsonText = JSON.stringify(report, null, 2) + '\n';
    if (opts.out) fs.writeFileSync(opts.out, jsonText);
    if (opts.report) fs.writeFileSync(opts.report, renderMarkdownReport(report));
    process.stdout.write(jsonText);
  } finally {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = {
  summarizeSeries,
  summarizeReport,
  renderMarkdownReport,
  parsePtxasLog,
  hasCudaToolchain,
  median,
  percentile,
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    if (err.stderrText) process.stderr.write(err.stderrText);
    console.error(err.message);
    process.exitCode = err.exitCode || 1;
  }
}
