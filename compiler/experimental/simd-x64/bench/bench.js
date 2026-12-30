'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildSimdElf } = require('../index');

const BENCH_DIR = __dirname;

const WORKLOADS = [
  { id: 'add_4096',   kernel: 'add',  n: 4096,  reps: 12000 },
  { id: 'add_16384',  kernel: 'add',  n: 16384, reps: 3000 },
  { id: 'sum_4096',   kernel: 'sum',  n: 4096,  reps: 16000 },
  { id: 'sum_16384',  kernel: 'sum',  n: 16384, reps: 4000 },
  { id: 'dot_4096',   kernel: 'dot',  n: 4096,  reps: 12000 },
  { id: 'dot_16384',  kernel: 'dot',  n: 16384, reps: 3000 },
  { id: 'json_4096',  kernel: 'json', n: 4096,  reps: 20000 },
  { id: 'json_16384', kernel: 'json', n: 16384, reps: 5000 },
];

const IMPLS = [
  'runelle-avx2',
  'gcc-O2',
  'gcc-O3-native',
  'clang-O2',
  'clang-O3-native',
  'rust-O3-checked',
];

function stats(values) {
  const s = [...values].sort((a, b) => a - b);
  const pick = p => {
    const idx = (s.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return s[lo] + (s[hi] - s[lo]) * (idx - lo);
  };
  return {
    median: pick(0.5),
    p25: pick(0.25),
    p75: pick(0.75),
    min: s[0],
    max: s[s.length - 1],
  };
}

function buildBinaries(buildDir) {
  const hostSrc = path.join(BENCH_DIR, 'host_simd_bench.c');
  const compCSrc = path.join(BENCH_DIR, 'competitors.c');
  const compRsSrc = path.join(BENCH_DIR, 'competitors.rs');

  const built = buildSimdElf();
  const runelleObj = path.join(buildDir, 'runelle_simd.o');
  fs.writeFileSync(runelleObj, built.object);

  const bins = {};
  const runelleBin = path.join(buildDir, 'bench_runelle_avx2');
  execFileSync('gcc', ['-O2', '-DUSE_RUNELLE_AVX2', hostSrc, runelleObj, '-o', runelleBin], { stdio: 'inherit' });
  bins['runelle-avx2'] = runelleBin;

  const cConfigs = [
    ['gcc-O2', 'gcc', ['-O2']],
    ['gcc-O3-native', 'gcc', ['-O3', '-march=native']],
    ['clang-O2', 'clang', ['-O2']],
    ['clang-O3-native', 'clang', ['-O3', '-march=native']],
  ];
  for (const [id, cc, flags] of cConfigs) {
    const obj = path.join(buildDir, `${id}.o`);
    const bin = path.join(buildDir, `bench_${id}`);
    execFileSync(cc, [...flags, '-c', compCSrc, '-o', obj], { stdio: 'inherit' });
    execFileSync('gcc', ['-O2', hostSrc, obj, '-o', bin], { stdio: 'inherit' });
    bins[id] = bin;
  }

  const rsLib = path.join(buildDir, 'librunelle_comp.a');
  const rsBin = path.join(buildDir, 'bench_rust_O3_checked');
  execFileSync('rustc', ['--edition=2024', '-C', 'opt-level=3', '-C', 'overflow-checks=on', compRsSrc, '-o', rsLib], { stdio: 'inherit' });
  execFileSync('gcc', ['-O2', hostSrc, rsLib, '-lpthread', '-ldl', '-lm', '-o', rsBin], { stdio: 'inherit' });
  bins['rust-O3-checked'] = rsBin;

  return { bins, codeSizes: { textBytes: built.text.length, elfBytes: built.object.length, symbols: built.symbols } };
}

function getEnvInfo() {
  const cpuModel = execFileSync('sh', ['-c', "lscpu | awk -F: '/Model name/ {gsub(/^ +/, \"\", $2); print $2; exit}'"], { encoding: 'utf8' }).trim();
  const gcc = execFileSync('gcc', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  const clang = execFileSync('clang', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  const rustc = execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim();
  const node = process.version;
  return { cpuModel, kernel: os.release(), arch: os.arch(), gcc, clang, rustc, node };
}

function runSuite(trials, outFile) {
  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-simd-bench-'));
  try {
    const env = getEnvInfo();
    const { bins, codeSizes } = buildBinaries(buildDir);
    const raw = {};
    const summary = {};
    for (const w of WORKLOADS) {
      raw[w.id] = Object.fromEntries(IMPLS.map(id => [id, []]));
    }

    // Rotated interleaved paired trials eliminate thermal/drift ordering bias.
    let parityChecks = 0;
    for (let t = 0; t < trials; t++) {
      for (let wi = 0; wi < WORKLOADS.length; wi++) {
        const w = WORKLOADS[wi];
        const rot = (t + wi) % IMPLS.length;
        const order = IMPLS.slice(rot).concat(IMPLS.slice(0, rot));
        let ref = null;
        for (const id of order) {
          const out = execFileSync(bins[id], [w.kernel, String(w.n), String(w.reps)], { encoding: 'utf8' }).trim();
          const rec = JSON.parse(out);
          if (!ref) {
            ref = rec;
          } else {
            if (rec.value !== ref.value || rec.fuel !== ref.fuel || rec.out_hash !== ref.out_hash) {
              throw new Error(
                `PARITY MISMATCH on ${w.id} trial ${t} ${id}: ` +
                `got (${rec.value}, ${rec.fuel}, ${rec.out_hash}) vs ref (${ref.value}, ${ref.fuel}, ${ref.out_hash})`
              );
            }
          }
          parityChecks++;
          const gbps = rec.bytes_total / rec.elapsed_ns; // bytes/ns == GB/s (1e9 B/s)
          raw[w.id][id].push({
            elapsed_ns: rec.elapsed_ns,
            gbps,
            rss_kb: rec.rss_kb,
            value: rec.value,
            fuel: rec.fuel,
            out_hash: rec.out_hash,
          });
        }
      }
      process.stdout.write(`trial ${t + 1}/${trials} ok\n`);
    }

    for (const w of WORKLOADS) {
      const implStats = {};
      for (const id of IMPLS) {
        const ns = stats(raw[w.id][id].map(r => r.elapsed_ns));
        const gbps = stats(raw[w.id][id].map(r => r.gbps));
        const rss = stats(raw[w.id][id].map(r => r.rss_kb));
        implStats[id] = {
          elapsed_ms_median: ns.median / 1e6,
          elapsed_ms_p25: ns.p25 / 1e6,
          elapsed_ms_p75: ns.p75 / 1e6,
          elapsed_ms_min: ns.min / 1e6,
          elapsed_ms_max: ns.max / 1e6,
          gbps_median: gbps.median,
          rss_kb_median: rss.median,
        };
      }
      const runelleMed = implStats['runelle-avx2'].elapsed_ms_median;
      const speedupsVsRunelle = {};
      for (const id of IMPLS) {
        if (id === 'runelle-avx2') continue;
        // >1.0x means Runelle AVX2 is faster
        speedupsVsRunelle[id] = implStats[id].elapsed_ms_median / runelleMed;
      }
      summary[w.id] = {
        kernel: w.kernel,
        n: w.n,
        reps: w.reps,
        value: raw[w.id]['runelle-avx2'][0].value,
        out_hash: raw[w.id]['runelle-avx2'][0].out_hash,
        impls: implStats,
        runelle_speedup_over: speedupsVsRunelle,
      };
    }

    const report = {
      timestamp: new Date().toISOString(),
      trials,
      parityChecks,
      env,
      codeSizes,
      impls: IMPLS,
      workloads: WORKLOADS,
      summary,
      raw,
    };

    fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
    console.log(`\nSaved ${outFile} (${trials} trials, ${parityChecks} parity checks, 0 mismatches)\n`);
    printTable(report);
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
}

function printTable(report) {
  console.log('| Workload | Runelle AVX2 | gcc -O2 | gcc -O3 -march=native | clang -O2 | clang -O3 -march=native | rustc -O3 checked |');
  console.log('|---|---:|---:|---:|---:|---:|---:|');
  for (const w of report.workloads) {
    const s = report.summary[w.id];
    const r = s.impls['runelle-avx2'];
    const cells = [
      `\`${w.id}\``,
      `${r.gbps_median.toFixed(2)} GB/s (${r.elapsed_ms_median.toFixed(2)} ms)`,
    ];
    for (const id of IMPLS.slice(1)) {
      const c = s.impls[id];
      const sp = s.runelle_speedup_over[id];
      cells.push(`${c.gbps_median.toFixed(2)} GB/s (${sp.toFixed(2)}x)`);
    }
    console.log(`| ${cells.join(' | ')} |`);
  }
}

const args = process.argv.slice(2);
const mode = args[0] || 'quick';
if (mode === 'quick') {
  runSuite(7, path.join(BENCH_DIR, 'results-simd-quick.json'));
} else if (mode === 'confirm') {
  runSuite(15, path.join(BENCH_DIR, 'results-simd-confirm.json'));
} else {
  const trials = Number(args[0]);
  if (!Number.isInteger(trials) || trials < 1) throw new Error('usage: node bench.js [quick|confirm|<N>]');
  runSuite(trials, path.join(BENCH_DIR, args[1] || 'results-simd-custom.json'));
}
