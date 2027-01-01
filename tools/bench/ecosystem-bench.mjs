#!/usr/bin/env node
'use strict';

// Ecosystem-wide 15-trial benchmark + ASan/UBSan C runtime & host bridge suite
// across Runelle 1.2 and all 6 sibling ecosystem apps (Elysia, Arcana, Sylphira,
// Aether, Folio, Mana).
//
// Usage:
//   node tools/bench/ecosystem-bench.mjs [--trials 15] [--out tools/bench/results-ecosystem-1.2.json]
//                                        [--workspace /home/antigravity/Yuuzulight] [--sanitizers-only] [--skip-sanitizers]

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RUNELLE_HOME = process.env.RUNELLE_HOME || path.join(os.homedir(), '.local', 'runelle');

const APPS = [
  {
    name: 'Elysia',
    key: 'elysia',
    stdlib: ['mem', 'buf', 'vec', 'str', 'io', 'blake3', 'crypto'],
    libs: ['util', 'storage', 'sync', 'peer', 'raft', 'sim'],
    runtimes: ['portable'],
    bridge: 'runtime/elysia_host_bridge.c',
    extraCflags: ['-I{APP}/include'],
    extraLdflags: ['-ldl', '-lm'],
    cliArgs: ['--version'],
    benchArgs: ['jepsen', '328', '200', '--mem'],
    sanTimeoutMs: 180000,
    ffiSmoke: {
      define: '-DELYSIA_FFI_STANDALONE',
      include: '-I{APP}/include',
      src: 'tests/ffi_smoke.c',
    },
  },
  {
    name: 'Arcana',
    key: 'arcana',
    stdlib: ['mem', 'buf', 'vec', 'str', 'hashmap', 'path', 'io', 'durable', 'event_loop', 'crypto', 'url_policy', 'sandbox', 'shm_ring'],
    libs: ['util', 'json_raw', 'policy', 'http_ws', 'broker', 'panel', 'server'],
    runtimes: ['portable', 'durable', 'eventloop', 'sandbox', 'synergy'],
    bridge: 'runtime/arcana_proc_bridge.c',
    extraCflags: [],
    extraLdflags: ['-ldl', '-lm'],
    cliArgs: ['--help'],
  },
  {
    name: 'Sylphira',
    key: 'sylphira',
    stdlib: ['mem', 'buf', 'vec', 'str', 'hashmap', 'path', 'io', 'audio_dsp', 'shm_ring', 'gui', 'gpu'],
    libs: ['util', 'json_raw', 'lipsync', 'avatar', 'springbone', 'mtoon', 'vrm', 'live2d', 'tracking', 'embed', 'host'],
    runtimes: ['portable', 'synergy', 'gui', 'cuda'],
    bridge: 'runtime/sylphira_host_bridge.c',
    extraCflags: [],
    extraLdflags: ['-ldl', '-lm'],
    cliArgs: ['--version'],
    cubismStub: true,
    ffiSmoke: {
      define: '-DSYLPHIRA_FFI_STANDALONE',
      include: '',
      src: 'tests/ffi_smoke.c',
    },
  },
  {
    name: 'Aether',
    key: 'aether',
    stdlib: ['mem', 'buf', 'vec', 'str', 'hashmap', 'path', 'io', 'sys64', 'gpu', 'png'],
    libs: ['util', 'json_raw', 'gguf', 'safetensors', 'quant', 'memory_tiers', 'schedulers', 'tokenizer', 'cuda_runner', 'lora', 'vision', 'transformer', 'sampler', 'server'],
    runtimes: ['portable', 'sys64', 'cuda'],
    bridge: 'runtime/aether_host_bridge.c',
    extraCflags: [],
    extraLdflags: ['-ldl', '-lm'],
    cliArgs: ['--version'],
  },
  {
    name: 'Folio',
    key: 'folio',
    stdlib: ['mem', 'buf', 'vec', 'str', 'hashmap', 'path', 'io', 'durable', 'crypto', 'url_policy', 'http', 'canvas2d', 'png', 'shm_ring', 'gui'],
    libs: ['util', 'json_raw', 'dom', 'css', 'layout', 'diagrams', 'paint', 'net_policy', 'js_vm', 'broker'],
    runtimes: ['portable', 'durable', 'agent-portable', 'synergy-shm', 'gui'],
    bridge: 'runtime/folio_host_bridge.c',
    extraCflags: [],
    extraLdflags: ['-ldl', '-lm'],
    cliArgs: ['--version'],
  },
  {
    name: 'Mana',
    key: 'mana',
    stdlib: ['mem', 'buf', 'vec', 'str', 'hashmap', 'path', 'io', 'durable', 'crypto', 'blake3', 'json_raw', 'shm_ring', 'proc_ipc', 'gui', 'audio_dsp'],
    libs: ['util', 'config', 'approval', 'memory', 'retriever', 'inference', 'browser', 'avatar', 'audio_voice', 'plugins', 'migrate', 'doctor', 'mcp', 'webui', 'server'],
    runtimes: ['portable', 'durable', 'synergy', 'gui'],
    bridge: 'runtime/mana_http_bridge.c',
    extraCflags: [],
    extraLdflags: ['-ldl', '-lm'],
    cliArgs: ['--version'],
  },
];

const CORE_RUNTIMES = [
  'portable', 'sys64', 'scalar', 'synergy', 'ecosys',
  'cli', 'agent-portable', 'durable', 'eventloop', 'sandbox', 'gui', 'cuda',
];

function parseArgs(argv) {
  const opts = {
    trials: 15,
    warmup: 2,
    workspace: path.resolve(REPO_ROOT, '..'),
    outPath: path.join(__dirname, 'results-ecosystem-1.2.json'),
    sanitizersOnly: false,
    skipSanitizers: false,
    detectLeaks: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--trials') opts.trials = Number(argv[++i]);
    else if (a === '--warmup') opts.warmup = Number(argv[++i]);
    else if (a === '--workspace') opts.workspace = path.resolve(argv[++i]);
    else if (a === '--out') opts.outPath = path.resolve(argv[++i]);
    else if (a === '--sanitizers-only') opts.sanitizersOnly = true;
    else if (a === '--skip-sanitizers') opts.skipSanitizers = true;
    else if (a === '--no-leak-detect') opts.detectLeaks = false;
    else throw new Error(`Unknown flag: ${a}`);
  }
  return opts;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  const median = n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = sorted.reduce((s, x) => s + x, 0) / n;
  const p95Idx = Math.min(n - 1, Math.ceil(n * 0.95) - 1);
  return {
    trials: n,
    minMs: Number(sorted[0].toFixed(3)),
    medianMs: Number(median.toFixed(3)),
    meanMs: Number(mean.toFixed(3)),
    p95Ms: Number(sorted[p95Idx].toFixed(3)),
    maxMs: Number(sorted[n - 1].toFixed(3)),
  };
}

function measureCmd(exe, args, trials, warmup, env) {
  for (let i = 0; i < warmup; i++) {
    const r = spawnSync(exe, args, { env, stdio: 'ignore' });
    if (r.status !== 0) {
      throw new Error(`Warmup failed for ${exe} ${args.join(' ')} (exit ${r.status})`);
    }
  }
  const times = [];
  for (let i = 0; i < trials; i++) {
    const t0 = process.hrtime.bigint();
    const r = spawnSync(exe, args, { env, stdio: 'ignore' });
    const t1 = process.hrtime.bigint();
    if (r.status !== 0) {
      throw new Error(`Trial ${i} failed for ${exe} ${args.join(' ')} (exit ${r.status})`);
    }
    times.push(Number(t1 - t0) / 1e6);
  }
  return stats(times);
}

function measureRssKiB(exe, args, env) {
  if (!fs.existsSync('/usr/bin/time')) return null;
  const r = spawnSync('/usr/bin/time', ['-f', '%M', exe, ...args], { env, encoding: 'utf8' });
  if (r.status !== 0) return null;
  const lines = (r.stderr || '').trim().split(/\r?\n/);
  const val = Number(lines[lines.length - 1]);
  return Number.isFinite(val) ? val : null;
}

function combineRunelle(appRoot, app, entryRel, outFile) {
  const chunks = [];
  for (const m of app.stdlib) {
    chunks.push(fs.readFileSync(path.join(STDLIB_DIR, `${m}.runelle`), 'utf8'));
    chunks.push('\n');
  }
  for (const l of app.libs) {
    chunks.push(fs.readFileSync(path.join(appRoot, 'runelle', 'src', `${l}.runelle`), 'utf8'));
    chunks.push('\n');
  }
  chunks.push(fs.readFileSync(path.join(appRoot, 'runelle', entryRel), 'utf8'));
  chunks.push('\n');
  fs.writeFileSync(outFile, chunks.join(''));
}

function compileSanitized(cc, src, outObj, extraFlags = []) {
  const args = [
    '-std=c11', '-O1', '-g', '-fno-omit-frame-pointer',
    '-fsanitize=address,undefined',
    '-Wall', '-Wextra', '-Werror',
    ...extraFlags,
    '-c', src, '-o', outObj,
  ];
  const r = spawnSync(cc, args, { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`Sanitized compile failed for ${path.basename(src)}:\n${r.stderr || r.stdout}`);
  }
}

function runSanitizerSuite(opts) {
  const cc = 'gcc';
  const rc4 = path.join(RUNELLE_HOME, 'bin', 'rc4opt_3');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-eco-asan-'));
  const results = {
    compiler: cc,
    flags: ['-std=c11', '-O1', '-g', '-fno-omit-frame-pointer', '-fsanitize=address,undefined', '-Wall', '-Wextra', '-Werror'],
    detectLeaks: opts.detectLeaks,
    runtimesCompiled: [],
    apps: {},
  };
  const asanEnv = {
    ...process.env,
    ASAN_OPTIONS: `halt_on_error=1:abort_on_error=1:detect_leaks=${opts.detectLeaks ? 1 : 0}`,
    UBSAN_OPTIONS: 'halt_on_error=1:print_stacktrace=1',
  };

  try {
    const rtObjs = {};
    for (const rt of CORE_RUNTIMES) {
      const src = path.join(STAGE4_DIR, `runtime-stage4-${rt}.c`);
      const obj = path.join(tmp, `rt_${rt}.o`);
      const extra = rt === 'ecosys' ? ['-pthread'] : [];
      compileSanitized(cc, src, obj, extra);
      rtObjs[rt] = obj;
      results.runtimesCompiled.push(rt);
    }
    const synShmObj = path.join(tmp, 'rt_synergy_shm.o');
    compileSanitized(cc, path.join(STAGE4_DIR, 'runtime-stage4-synergy.c'), synShmObj, ['-DR4_SYNERGY_SHM_ONLY']);
    rtObjs['synergy-shm'] = synShmObj;
    results.runtimesCompiled.push('synergy-shm');

    // Run each sibling app's unit_test & standalone FFI smoke under ASan + UBSan
    for (const app of APPS) {
      const appRoot = path.join(opts.workspace, app.name);
      if (!fs.existsSync(path.join(appRoot, 'runelle'))) {
        results.apps[app.key] = { skipped: true, reason: 'repo not present' };
        continue;
      }
      const appRes = { compileOk: false, unitTest: null, ffiSmoke: null };
      const extraFlags = app.extraCflags.map(f => f.replaceAll('{APP}', appRoot));
      const bridgeSrc = path.join(appRoot, 'runelle', app.bridge);
      const bridgeObj = path.join(tmp, `br_${app.key}.o`);
      compileSanitized(cc, bridgeSrc, bridgeObj, extraFlags);
      appRes.compileOk = true;

      // Compile unit_test.runelle via rc4opt_3 and link against ASan/UBSan runtimes + bridge
      const combPath = path.join(tmp, `${app.key}_unit.runelle`);
      const progObj = path.join(tmp, `${app.key}_unit.o`);
      combineRunelle(appRoot, app, 'tests/unit_test.runelle', combPath);
      const cr = spawnSync(rc4, [], { input: fs.readFileSync(combPath), maxBuffer: 64 * 1024 * 1024 });
      if (cr.status !== 0) {
        appRes.unitTest = { ok: false, stage: 'rc4opt_3', error: (cr.stderr || '').toString().slice(0, 500) };
      } else {
        fs.writeFileSync(progObj, cr.stdout);
        const exe = path.join(tmp, `${app.key}_unit_asan`);
        const linkObjs = [...app.runtimes.map(r => rtObjs[r]), bridgeObj, progObj];
        const lr = spawnSync(cc, [
          '-fsanitize=address,undefined', '-fno-omit-frame-pointer',
          ...linkObjs, '-Wl,-z,noexecstack', ...app.extraLdflags, '-o', exe,
        ], { encoding: 'utf8' });
        if (lr.status !== 0) {
          appRes.unitTest = { ok: false, stage: 'link', error: (lr.stderr || lr.stdout).slice(0, 800) };
        } else {
          const runEnv = { ...asanEnv };
          if (app.cubismStub) {
            const stubSrc = path.join(appRoot, 'runelle', 'tests', 'cubism_core_stub.c');
            const stubSo = path.join(tmp, 'liblive2dcubismcore.so');
            const sr = spawnSync(cc, ['-std=c11', '-O1', '-shared', '-fPIC', '-Wall', '-Wextra', '-Werror', stubSrc, '-lm', '-o', stubSo], { encoding: 'utf8' });
            if (sr.status !== 0) {
              throw new Error(`Cubism stub build failed: ${sr.stderr || sr.stdout}`);
            }
            const mocPath = path.join(tmp, 'hero.moc3');
            const moc = Buffer.alloc(64);
            moc.write('MOC3', 0, 'ascii');
            moc[4] = 5;
            fs.writeFileSync(mocPath, moc);
            runEnv.SYLPHIRA_CUBISM_CORE_PATH = stubSo;
            runEnv.SYLPHIRA_TEST_MOC_PATH = mocPath;
          }
          const sanTimeout = app.sanTimeoutMs || 30000;
          const rr = spawnSync(exe, [], { env: runEnv, encoding: 'utf8', timeout: sanTimeout });
          let leakCount = 0;
          let leakSummary = null;
          if (rr.status !== 0 && opts.detectLeaks && /LeakSanitizer/.test(rr.stderr || '')) {
            const m = (rr.stderr || '').match(/SUMMARY: AddressSanitizer:[^\n]*/);
            leakSummary = m ? m[0] : 'LeakSanitizer reported allocations';
            leakCount = 1;
            // Re-run with detect_leaks=0 to distinguish real UB/ASan memory errors from unfreed process-exit handles
            const rrNoLeak = spawnSync(exe, [], {
              env: { ...runEnv, ASAN_OPTIONS: 'halt_on_error=1:abort_on_error=1:detect_leaks=0' },
              encoding: 'utf8', timeout: sanTimeout,
            });
            appRes.unitTest = {
              ok: rrNoLeak.status === 0,
              memUbClean: rrNoLeak.status === 0,
              leakClean: false,
              leakSummary,
              exitCode: rrNoLeak.status,
              stderrTail: rrNoLeak.status === 0 ? '' : (rrNoLeak.stderr || '').slice(-800),
            };
          } else {
            appRes.unitTest = {
              ok: rr.status === 0,
              memUbClean: rr.status === 0,
              leakClean: rr.status === 0 && opts.detectLeaks && leakCount === 0,
              leakSummary,
              exitCode: rr.status,
              stderrTail: rr.status === 0 ? '' : (rr.stderr || '').slice(-800),
            };
          }
        }
      }

      if (app.ffiSmoke) {
        const smokeSrc = path.join(appRoot, 'runelle', app.ffiSmoke.src);
        const incFlag = app.ffiSmoke.include ? [app.ffiSmoke.include.replaceAll('{APP}', appRoot)] : [];
        const smokeExe = path.join(tmp, `${app.key}_ffi_asan`);
        const lr = spawnSync(cc, [
          '-std=c11', '-O1', '-g', '-fno-omit-frame-pointer',
          '-fsanitize=address,undefined', '-Wall', '-Wextra', '-Werror',
          app.ffiSmoke.define, ...incFlag,
          bridgeSrc, smokeSrc, ...app.extraLdflags, '-o', smokeExe,
        ], { encoding: 'utf8' });
        if (lr.status !== 0) {
          appRes.ffiSmoke = { ok: false, stage: 'compile', error: (lr.stderr || lr.stdout).slice(0, 800) };
        } else {
          const rr = spawnSync(smokeExe, [], { env: asanEnv, encoding: 'utf8', timeout: 15000 });
          let leakSummary = null;
          if (rr.status !== 0 && opts.detectLeaks && /LeakSanitizer/.test(rr.stderr || '')) {
            const m = (rr.stderr || '').match(/SUMMARY: AddressSanitizer:[^\n]*/);
            leakSummary = m ? m[0] : 'LeakSanitizer reported allocations';
            const rr2 = spawnSync(smokeExe, [], {
              env: { ...asanEnv, ASAN_OPTIONS: 'halt_on_error=1:abort_on_error=1:detect_leaks=0' },
              encoding: 'utf8', timeout: 15000,
            });
            appRes.ffiSmoke = { ok: rr2.status === 0, memUbClean: rr2.status === 0, leakClean: false, leakSummary, exitCode: rr2.status };
          } else {
            appRes.ffiSmoke = {
              ok: rr.status === 0,
              memUbClean: rr.status === 0,
              leakClean: rr.status === 0 && opts.detectLeaks,
              leakSummary,
              exitCode: rr.status,
              stderrTail: rr.status === 0 ? '' : (rr.stderr || '').slice(-800),
            };
          }
        }
      }

      results.apps[app.key] = appRes;
    }

    return results;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runBenchmarks(opts) {
  const results = {};
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-eco-bench-'));
  try {
    let sylEnv = { ...process.env };
    const sylStub = path.join(opts.workspace, 'Sylphira', 'runelle', 'tests', 'cubism_core_stub.c');
    if (fs.existsSync(sylStub)) {
      const stubSo = path.join(tmp, 'liblive2dcubismcore.so');
      execFileSync('gcc', ['-std=c11', '-O2', '-shared', '-fPIC', sylStub, '-lm', '-o', stubSo]);
      const mocPath = path.join(tmp, 'hero.moc3');
      const moc = Buffer.alloc(64);
      moc.write('MOC3', 0, 'ascii');
      moc[4] = 5;
      fs.writeFileSync(mocPath, moc);
      sylEnv = { ...process.env, SYLPHIRA_CUBISM_CORE_PATH: stubSo, SYLPHIRA_TEST_MOC_PATH: mocPath };
    }

    for (const app of APPS) {
      const appRoot = path.join(opts.workspace, app.name);
      const bin = path.join(appRoot, 'runelle', 'target', app.key);
      const testBin = path.join(appRoot, 'runelle', 'target', `${app.key}_unit_test`);
      if (!fs.existsSync(bin) || !fs.existsSync(testBin)) {
        results[app.key] = { skipped: true, reason: 'missing built binary in runelle/target/' };
        continue;
      }
      const env = app.cubismStub ? sylEnv : process.env;
      const benchTarget = app.benchArgs ? bin : testBin;
      const benchArgs = app.benchArgs || [];
      results[app.key] = {
        binaryBytes: fs.statSync(bin).size,
        unitTestBytes: fs.statSync(testBin).size,
        startup: measureCmd(bin, app.cliArgs, opts.trials, opts.warmup, env),
        startupPeakRssKiB: measureRssKiB(bin, app.cliArgs, env),
        unitTest: measureCmd(benchTarget, benchArgs, opts.trials, opts.warmup, env),
        unitTestPeakRssKiB: measureRssKiB(benchTarget, benchArgs, env),
        benchCommand: app.benchArgs ? `${app.key} ${benchArgs.join(' ')}` : `${app.key}_unit_test`,
      };
    }
    return results;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const report = {
    schema: 'runelle.ecosystem-bench.v1',
    timestamp: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
    trials: opts.trials,
    warmup: opts.warmup,
    benchmarks: opts.sanitizersOnly ? null : runBenchmarks(opts),
    sanitizers: opts.skipSanitizers ? null : runSanitizerSuite(opts),
  };

  fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
  fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');

  if (report.benchmarks) {
    console.log(`=== Ecosystem Benchmarks (${opts.trials} trials) ===`);
    for (const [k, v] of Object.entries(report.benchmarks)) {
      if (v.skipped) console.log(`  [SKIP] ${k}: ${v.reason}`);
      else {
        console.log(`  [OK] ${k}: bin=${v.binaryBytes}B startup=${v.startup.medianMs}ms unit=${v.unitTest.medianMs}ms (p95=${v.unitTest.p95Ms}ms) rss=${v.unitTestPeakRssKiB ?? 'n/a'}KiB`);
      }
    }
  }
  if (report.sanitizers) {
    console.log(`=== ASan/UBSan Suite (${report.sanitizers.runtimesCompiled.length} C11 runtimes compiled -Werror) ===`);
    for (const [k, v] of Object.entries(report.sanitizers.apps)) {
      if (v.skipped) console.log(`  [SKIP] ${k}: ${v.reason}`);
      else {
        const ut = v.unitTest;
        const fsRes = v.ffiSmoke;
        console.log(`  [${ut && ut.memUbClean ? 'OK' : 'FAIL'}] ${k} unit_test: memUb=${ut?.memUbClean} leakClean=${ut?.leakClean}${ut?.leakSummary ? ` (${ut.leakSummary})` : ''}${ut?.stderrTail ? ` err=${ut.stderrTail}` : ''}`);
        if (fsRes) {
          console.log(`  [${fsRes.memUbClean ? 'OK' : 'FAIL'}] ${k} ffi_smoke: memUb=${fsRes.memUbClean} leakClean=${fsRes.leakClean}${fsRes.leakSummary ? ` (${fsRes.leakSummary})` : ''}`);
        }
      }
    }
  }
  console.log(`wrote ${opts.outPath}`);
}

main();
