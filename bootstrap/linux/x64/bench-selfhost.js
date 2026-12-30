'use strict';

// 15-trial paired interleaved benchmark comparing 100% self-hosted
// runellec3-compiled Streaming JSON and Parcel (zero Node/Rust/GNU as in
// compilation!) against gcc -O2, clang -O2, and rustc -O3 overflow-checks=on.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const MODULE_BYTES_DIR = path.join(REPO_ROOT, 'compiler', 'experimental', 'module-bytes');
const BENCH_DIR = path.join(MODULE_BYTES_DIR, 'bench');
const { profilePure } = require(path.join(REPO_ROOT, 'tools', 'profiler'));
const {
  STDLIB_JSON_PATH,
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
} = require(path.join(MODULE_BYTES_DIR, 'json-corpus'));
const { validateElf, assertReadOnlyR13 } = require(path.join(MODULE_BYTES_DIR, 'linux-object-check'));

const FAULT_CODE = {
  Overflow: 2147483648n,
  Division: 2147483649n,
  Limit: 2147483650n,
  Bounds: 2147483651n,
};
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const sha = b => createHash('sha256').update(b).digest('hex');

function sortedNums(arr) { return [...arr].sort((a, b) => a - b); }
function median(arr) {
  const s = sortedNums(arr);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function p95(arr) {
  const s = sortedNums(arr);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)];
}
function encFrame(bytes) {
  const b = Buffer.alloc(264);
  b.writeUInt32LE(1, 0);
  b.writeUInt32LE(bytes.length, 4);
  Buffer.from(bytes).copy(b, 8);
  return b;
}
function writeBatch(filePath, jobs) {
  const buf = Buffer.alloc(4 + jobs.length * 268);
  buf.writeUInt32LE(jobs.length, 0);
  for (let i = 0; i < jobs.length; i++) {
    buf.writeUInt32LE(jobs[i].fuel >>> 0, 4 + i * 268);
    encFrame(jobs[i].bytes).copy(buf, 8 + i * 268);
  }
  fs.writeFileSync(filePath, buf);
}
function verifyDump(dumpPath, jobs, label) {
  const buf = fs.readFileSync(dumpPath);
  assert.equal(buf.length, jobs.length * 16, label + ' dump length mismatch');
  for (let i = 0; i < jobs.length; i++) {
    const val = buf.readBigInt64LE(i * 16);
    const rem = buf.readBigUInt64LE(i * 16 + 8);
    assert.equal(val, jobs[i].wantVal, `${label} result mismatch at ${jobs[i].name}: got ${val}, want ${jobs[i].wantVal}`);
    assert.equal(rem, jobs[i].wantRem, `${label} fuel mismatch at ${jobs[i].name}: got ${rem}, want ${jobs[i].wantRem}`);
  }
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

function bootstrapRunellec3(cwd) {
  const boot = path.join(REPO_ROOT, 'bootstrap');
  const env = { ...CLEAN_ENV, TMPDIR: cwd };
  const entrySrc = fs.readFileSync(path.join(boot, 'darwin', 'entry.S'), 'utf8').replace(/^\.endmacro$/gm, '.endm');
  fs.writeFileSync(path.join(cwd, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(cwd, 'runtime.c'), fs.readFileSync(path.join(boot, 'darwin', 'runtime.c')));
  execFileSync('cc', ['-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', 'entry.o'], { cwd, env });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', 'runtime.o'], { cwd, env });
  const snapSrc = fs.readFileSync(path.join(boot, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(boot, 'darwin', 'compiler-f8228236.runelle'));
  fs.writeFileSync(path.join(cwd, 'seed.js'), fs.readFileSync(path.join(boot, 'seed.js')));
  fs.writeFileSync(path.join(cwd, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd });
  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(cwd, name + '.raw'), raw);
    execFileSync('as', ['--64', '-o', name + '.o'], {
      cwd, env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
    });
    execFileSync('cc', ['runtime.o', 'entry.o', name + '.o', '-Wl,-z,noexecstack', '-o', name], { cwd, env });
    return path.join(cwd, name);
  };
  const runExe = (exe, input) => {
    const r = spawnSync(exe, [], { cwd, env, input, maxBuffer: 16 << 20 });
    assert.equal(r.status, 0, exe + ' exited ' + r.status);
    return r.stdout;
  };
  const s0 = wrapLink('s0', fs.readFileSync(path.join(cwd, 'seed.bin')));
  const hist = wrapLink('hist', runExe(s0, histSrc));
  const s1 = wrapLink('s1', runExe(hist, snapSrc));
  const s3 = wrapLink('s3', runExe(s1, snapSrc));
  const rcSrc = fs.readFileSync(path.join(__dirname, 'runellec.runelle'));
  const rc1 = wrapLink('rc1', runExe(s3, rcSrc));
  const rc2Obj = runExe(rc1, rcSrc);
  fs.writeFileSync(path.join(cwd, 'rc2.o'), rc2Obj);
  execFileSync('cc', ['runtime.o', 'entry.o', 'rc2.o', '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd, env });
  const rc3Obj = runExe(path.join(cwd, 'rc2'), rcSrc);
  fs.writeFileSync(path.join(cwd, 'rc3.o'), rc3Obj);
  execFileSync('cc', ['runtime.o', 'entry.o', 'rc3.o', '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd, env });
  assert(rc2Obj.equals(rc3Obj), 'rc2.o !== rc3.o');
  return {
    runellec3: path.join(cwd, 'rc3'),
    runtimeObj: path.join(cwd, 'runtime.o'),
    entryObj: path.join(cwd, 'entry.o'),
    runellecSrcBytes: rcSrc.length,
    runellecSrcSha256: sha(rcSrc),
    runellecObjBytes: rc3Obj.length,
    runellecObjSha256: sha(rc3Obj),
    runellecExeSha256: sha(fs.readFileSync(path.join(cwd, 'rc3'))),
  };
}

function main() {
  const trials = 15;
  const outArg = process.argv.indexOf('--out');
  const outPath = outArg >= 0 && process.argv[outArg + 1]
    ? path.resolve(process.argv[outArg + 1])
    : path.join(__dirname, 'results-selfhost-bench.json');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-selfhost-bench-'));
  const cleanEnv = { ...CLEAN_ENV, TMPDIR: cwd };
  const hostEnv = { ...process.env, LC_ALL: 'C', TMPDIR: cwd };
  const driver = path.join(__dirname, 'runellec-build.sh');

  try {
    const toolchain = getToolchain();
    const boot = bootstrapRunellec3(cwd);
    console.log(`=== Self-Hosted runellec3 15-Trial Paired Benchmark ===`);
    console.log(`CPU: ${toolchain.cpu} | Kernel: ${toolchain.kernel} | ${toolchain.arch}`);
    console.log(`runellec.runelle: ${boot.runellecSrcBytes} B | rc3.o: ${boot.runellecObjBytes} B (${boot.runellecObjSha256.slice(0, 16)}...)`);

    const hostO = path.join(cwd, 'host_bench.o');
    execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', '-c', path.join(BENCH_DIR, 'host_bench.c'), '-o', hostO], { env: hostEnv });

    // Build Streaming JSON & Parcel using pure POSIX runellec-build.sh + runellec3 (PATH=/usr/bin:/bin).
    const jsonEntryPath = path.join(cwd, 'json_entry.runelle');
    fs.writeFileSync(jsonEntryPath, STREAMING_JSON_ENTRY);
    const jsonObjPath = path.join(cwd, 'json-selfhost.o');
    execFileSync('/bin/sh', [driver, '--runellec', boot.runellec3, '--lib', STDLIB_JSON_PATH, '--in', jsonEntryPath, '--emit-obj', jsonObjPath], { cwd, env: cleanEnv });
    const jsonObj = fs.readFileSync(jsonObjPath);
    validateElf(jsonObj, jsonObj.subarray(496));
    const jsonDis = execFileSync('objdump', ['-d', '-M', 'intel', jsonObjPath], { encoding: 'utf8', env: cleanEnv });
    assertReadOnlyR13(jsonDis);
    assert(!/\bidiv\b/.test(jsonDis), 'json-selfhost.o must contain zero idiv');
    const jsonBin = path.join(cwd, 'json-selfhost');
    execFileSync('gcc', [hostO, jsonObjPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', jsonBin], { env: hostEnv });

    const parcelLibPaths = SYNTHETIC_PARCEL.libs.map((src, i) => {
      const p = path.join(cwd, `parcel_lib_${i}.runelle`);
      fs.writeFileSync(p, src);
      return p;
    });
    const parcelEntryPath = path.join(cwd, 'parcel_entry.runelle');
    fs.writeFileSync(parcelEntryPath, SYNTHETIC_PARCEL.entry);
    const parcelObjPath = path.join(cwd, 'parcel-selfhost.o');
    execFileSync('/bin/sh', [
      driver, '--runellec', boot.runellec3,
      ...parcelLibPaths.flatMap(p => ['--lib', p]),
      '--in', parcelEntryPath, '--emit-obj', parcelObjPath,
    ], { cwd, env: cleanEnv });
    const parcelObj = fs.readFileSync(parcelObjPath);
    validateElf(parcelObj, parcelObj.subarray(496));
    const parcelDis = execFileSync('objdump', ['-d', '-M', 'intel', parcelObjPath], { encoding: 'utf8', env: cleanEnv });
    assertReadOnlyR13(parcelDis);
    assert(!/\bidiv\b/.test(parcelDis), 'parcel-selfhost.o must contain zero idiv');
    const parcelBin = path.join(cwd, 'parcel-selfhost');
    execFileSync('gcc', [hostO, parcelObjPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', parcelBin], { env: hostEnv });

    // Build GCC, Clang, and Rust checked baselines.
    const cGcc = path.join(cwd, 'c-gcc');
    const cClang = path.join(cwd, 'c-clang');
    const rustBin = path.join(cwd, 'rust');
    execFileSync('gcc', ['-std=c11', '-Wall', '-Werror', '-O2', path.join(BENCH_DIR, 'checked_json_parcel.c'), '-o', cGcc], { env: hostEnv });
    execFileSync('clang', ['-std=c11', '-Wall', '-Werror', '-O2', path.join(BENCH_DIR, 'checked_json_parcel.c'), '-o', cClang], { env: hostEnv });
    execFileSync('rustc', ['-C', 'opt-level=3', '-C', 'overflow-checks=on', path.join(BENCH_DIR, 'checked_json_parcel.rs'), '-o', rustBin], { env: hostEnv });

    const jsonJobs = JSON_CORPUS.map(tc => {
      const p = profilePure(STREAMING_JSON_ENTRY, { sources: [STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
      return { name: tc.name, bytes: tc.bytes, fuel: 10000, wantVal: p.fault ? FAULT_CODE[p.fault.code] : BigInt(p.value ? 1 : 0), wantRem: BigInt(p.fuel.remaining) };
    });
    const pInputs = [];
    for (let n = 0; n <= 256; n++) pInputs.push(new Uint8Array(n).fill(255));
    const sample = Uint8Array.of(13, 34, 7);
    for (let i = 0; i < 3; i++) for (let b = 0; b <= 255; b++) { const c = sample.slice(); c[i] = b; pInputs.push(c); }
    const parcelJobs = pInputs.map((bytes, i) => {
      const p = profilePure(SYNTHETIC_PARCEL.entry, { sources: SYNTHETIC_PARCEL.libs, input: bytes, maxFuel: 10000, maxTraceEvents: 0 });
      assert.equal(p.fault, undefined);
      return { name: 'parcel-' + i, bytes, fuel: 10000, wantVal: BigInt(p.value), wantRem: BigInt(p.fuel.remaining) };
    });

    const report = {
      schema: 'runelle.selfhost-bench.v1',
      timestamp: new Date().toISOString(),
      trials,
      toolchain,
      compiler: boot,
      workloads: {},
    };

    for (const w of [
      { name: 'json', label: 'Streaming JSON (stdlib/json.runelle, 103 docs)', jobs: jsonJobs, reps: 2000, selfBin: jsonBin, textBytes: jsonObj.length - 496 },
      { name: 'parcel', label: 'Parcel/Bytes (5-frame graph, 1025 vectors)', jobs: parcelJobs, reps: 1000, selfBin: parcelBin, textBytes: parcelObj.length - 496 },
    ]) {
      const batchPath = path.join(cwd, `${w.name}.bin`);
      writeBatch(batchPath, w.jobs);
      const comps = [
        { key: 'runellec3-selfhost', exe: w.selfBin, prefix: [] },
        { key: 'c-gcc', exe: cGcc, prefix: [w.name] },
        { key: 'c-clang', exe: cClang, prefix: [w.name] },
        { key: 'rust', exe: rustBin, prefix: [w.name] },
      ];
      const raw = Object.fromEntries(comps.map(c => [c.key, []]));
      // Paired interleaved trials with rotated execution order.
      for (let t = 0; t < trials; t++) {
        const order = comps.map((_, i) => comps[(i + t) % comps.length]);
        for (const c of order) {
          const dumpPath = t === 0 ? path.join(cwd, `${w.name}-${c.key}.dump`) : null;
          const args = [...c.prefix, batchPath, String(w.reps), ...(dumpPath ? [dumpPath] : [])];
          const res = JSON.parse(execFileSync(c.exe, args, { encoding: 'utf8', env: hostEnv }));
          if (dumpPath) verifyDump(dumpPath, w.jobs, `${w.name}:${c.key}`);
          raw[c.key].push(res);
        }
      }
      const checksums = new Set(comps.flatMap(c => raw[c.key].map(r => r.checksum)));
      assert.equal(checksums.size, 1, `${w.name} checksum mismatch across competitors: ${[...checksums]}`);

      const summary = {};
      for (const c of comps) {
        const arr = raw[c.key];
        const coldUs = arr.map(r => r.cold_ns / 1000);
        const warmBatchUs = arr.map(r => r.warm_ns / w.reps / 1000);
        const nsPerDoc = arr.map(r => r.warm_ns / (w.reps * r.count));
        const rssKb = arr.map(r => r.rss_kb);
        summary[c.key] = {
          reps: w.reps,
          cold_med_us: median(coldUs),
          cold_p95_us: p95(coldUs),
          warm_batch_med_us: median(warmBatchUs),
          warm_batch_p95_us: p95(warmBatchUs),
          ns_per_doc_med: median(nsPerDoc),
          ns_per_doc_p95: p95(nsPerDoc),
          rss_med_kb: median(rssKb),
          rss_max_kb: Math.max(...rssKb),
          parity: `${trials * w.jobs.length}/${trials * w.jobs.length}`,
          checksum: arr[0].checksum,
        };
      }
      const selfNs = summary['runellec3-selfhost'].ns_per_doc_med;
      const ratios = {
        vs_gcc: selfNs / summary['c-gcc'].ns_per_doc_med,
        vs_clang: selfNs / summary['c-clang'].ns_per_doc_med,
        vs_rust: selfNs / summary['rust'].ns_per_doc_med,
      };
      report.workloads[w.name] = { label: w.label, docCount: w.jobs.length, textBytes: w.textBytes, zeroIdiv: true, summary, ratios, raw };

      console.log(`\n--- ${w.label} (text=${w.textBytes} B, zero idiv, checksum=${[...checksums][0]}) ---`);
      for (const c of comps) {
        const s = summary[c.key];
        console.log(`  ${c.key.padEnd(20)} med=${s.ns_per_doc_med.toFixed(1).padStart(6)} ns/doc  p95=${s.ns_per_doc_p95.toFixed(1).padStart(6)} ns/doc  cold=${s.cold_med_us.toFixed(1).padStart(6)} us  rss=${s.rss_med_kb} KB  parity=${s.parity}`);
      }
      console.log(`  ratios: runellec3/gcc=${ratios.vs_gcc.toFixed(2)}x  runellec3/clang=${ratios.vs_clang.toFixed(2)}x  runellec3/rust=${ratios.vs_rust.toFixed(2)}x`);
    }

    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
    console.log(`\nSaved benchmark report to ${outPath}`);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

main();
