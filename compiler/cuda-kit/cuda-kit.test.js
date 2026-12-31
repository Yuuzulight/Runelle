'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { exact } = require('../../tools/float32-dot/exact');
const { dot: refF32Dot } = require('../../tools/float32-dot');
const { KERNELS, runJob, emitStandaloneCuda, validateBatchedMatmulShape } = require('./index');
const { summarizeSeries, renderMarkdownReport, parsePtxasLog, median, percentile, hasCudaToolchain } = require('./bench-rtx5080');

const kitDir = __dirname;
const HAS_GPP = spawnSync('g++', ['--version'], { encoding: 'utf8' }).status === 0;
const HAS_BASH = process.platform !== 'win32' && spawnSync('bash', ['--version'], { encoding: 'utf8' }).status === 0;
const gppFlags = ['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-ffp-contract=off', '-DRUNELLE_HOST_TEST'];
const minI32 = -2147483648;
const maxI32 = 2147483647;

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30000, ...opts });
  if (r.error) throw r.error;
  return r;
}

function compileAndRunHost(source, { expectFail = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-cuda-kit-test-'));
  try {
    const exe = path.join(dir, 'host_bin');
    const build = run('g++', [...gppFlags, '-x', 'c++', '-', '-o', exe], { input: source });
    assert.equal(build.status, 0, build.stderr);
    const res = run(exe, []);
    if (expectFail) {
      assert.equal(res.status, 1, 'Expected host check failure');
      assert.match(res.stderr, expectFail);
    } else {
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /Host check passed/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('kit_verify.cu compiles cleanly with g++ -Werror and passes all CPU-oracle checks', { skip: !HAS_GPP }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-cuda-kit-verify-'));
  try {
    const exe = path.join(dir, 'kit_verify_host');
    const build = run('g++', [...gppFlags, '-x', 'c++', path.join(kitDir, 'kit_verify.cu'), '-x', 'none', '-o', exe]);
    assert.equal(build.status, 0, build.stderr);
    const res = run(exe, []);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^Host check passed \(\d+ checks\)\n$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('JS kit matches frozen cuda-add, cuda-row-sum, and float32-dot (+ exact BigInt oracle)', () => {
  // 1. i32 add
  const addReq = JSON.stringify(['add', ['i32', [2, 3], [5, 10, -3, maxI32, minI32, -7]], ['i32', [2, 3], [2, -7, 5, -1, 1, 7]]]);
  const addJob = runJob(addReq);
  assert.deepEqual(addJob.expected, [7, 3, 2, maxI32 - 1, minI32 + 1, 0]);
  compileAndRunHost(emitStandaloneCuda(addJob));

  // 2. i32 row-sum
  const rowReq = JSON.stringify(['row-sum', ['i32', [2, 3], [1, -2, 3, -4, 5, 6]]]);
  const rowJob = runJob(rowReq);
  assert.deepEqual(rowJob.expected, [2, 7]);
  compileAndRunHost(emitStandaloneCuda(rowJob));

  // 3. f32 dot (exact binary32 + BigInt oracle + subnormal + non-fused FMA counterexample)
  const f32Pairs = [
    ['bf800000', '3f800000'],
    ['3f800001', '3f7ffffe'],
    ['00000003', '3f000000'],
  ];
  const f32A = f32Pairs.map(p => p[0]);
  const f32B = f32Pairs.map(p => p[1]);
  const dotReq = JSON.stringify(['f32-dot', ['f32', [3], f32A], ['f32', [3], f32B]]);
  const dotJob = runJob(dotReq);
  const exactHex = (exact(f32Pairs) >>> 0).toString(16).padStart(8, '0');
  const refHex = (refF32Dot(f32Pairs.map(p => p.join(' ')).join('\n')) >>> 0).toString(16).padStart(8, '0');
  assert.equal(dotJob.expected[0], exactHex);
  assert.equal(dotJob.expected[0], refHex);
  assert.equal(dotJob.expected[0], '00000002');
  if (HAS_GPP) compileAndRunHost(emitStandaloneCuda(dotJob));
});

test('batched matmul (i32 and f32) verifies strict non-broadcast shapes and host emission', () => {
  // i32 3D batched matmul
  const mmI32Req = JSON.stringify([
    'matmul',
    ['i32', [2, 2, 3], [1, 2, 3, 4, 5, 6, -1, 0, 2, 3, -2, 1]],
    ['i32', [2, 3, 2], [7, 8, 9, 10, 11, 12, 2, -1, 0, 4, 1, 3]],
  ]);
  const mmI32Job = runJob(mmI32Req);
  assert.deepEqual(mmI32Job.shape, [2, 2, 2]);
  assert.deepEqual(mmI32Job.expected, [58, 64, 139, 154, 0, 7, 7, -8]);
  if (HAS_GPP) compileAndRunHost(emitStandaloneCuda(mmI32Job));

  // f32 2D matmul including subnormal & -0.0 canonicalization
  const mmF32Req = JSON.stringify([
    'matmul',
    ['f32', [1, 2], ['00000003', '80000000']],
    ['f32', [2, 2], ['3f000000', '3f800000', '3f800000', '3f800000']],
  ]);
  const mmF32Job = runJob(mmF32Req);
  assert.deepEqual(mmF32Job.shape, [1, 2]);
  assert.deepEqual(mmF32Job.expected, ['00000002', '00000003']);
  if (HAS_GPP) compileAndRunHost(emitStandaloneCuda(mmF32Job));

  // Strict non-broadcast & bounds rejection
  assert.throws(() => validateBatchedMatmulShape([2, 2, 3], [1, 3, 2]), /ShapeMismatch/);
  assert.throws(() => validateBatchedMatmulShape([2, 2, 3], [3, 3, 2]), /ShapeMismatch/);
  assert.throws(() => validateBatchedMatmulShape([2, 2, 3], [2, 4, 2]), /ShapeMismatch/);
  assert.throws(() => validateBatchedMatmulShape([2, 2, 3], [3, 2]), /ShapeMismatch/);
  assert.throws(() => validateBatchedMatmulShape([4], [4]), /ShapeMismatch/);
  assert.throws(() => validateBatchedMatmulShape([1, 1, 1, 1, 1], [1, 1, 1, 1, 1]), /RankLimit/);
  assert.throws(() => validateBatchedMatmulShape([65, 2], [2, 64]), /ElementLimit/);
});

test('JS generator rejects overflow, NaN, Inf, decimal rounding, and bad profile flags', () => {
  const cases = [
    JSON.stringify(['add', ['i32', [1], [maxI32]], ['i32', [1], [1]]]),
    JSON.stringify(['add', ['i32', [1], [minI32]], ['i32', [1], [-1]]]),
    JSON.stringify(['row-sum', ['i32', [1, 3], [maxI32, 1, -1]]]),
    JSON.stringify(['f32-dot', ['f32', [1], ['7fc01234']], ['f32', [1], ['3f800000']]]),
    JSON.stringify(['f32-dot', ['f32', [1], ['7f800000']], ['f32', [1], ['3f800000']]]),
    JSON.stringify(['f32-dot', ['f32', [2], ['7f7fffff', 'ff7fffff']], ['f32', [2], ['40000000', '3f800000']]]),
    JSON.stringify(['matmul', ['i32', [1, 1], [minI32]], ['i32', [1, 1], [-1]]]),
    JSON.stringify(['matmul', ['f32', [1, 1], ['ff800001']], ['f32', [1, 1], ['3f800000']]]),
    '["add",["i32",[1],[1.0]],["i32",[1],[0]]]',
    '["row-sum",["i32",[1,1],[1e0]]]',
    JSON.stringify(['f32-dot', ['f32', [1], ['1.5']], ['f32', [1], ['1.0']]]),
  ];
  for (const input of cases) {
    assert.throws(() => runJob(input));
    const r = run(process.execPath, [kitDir, '--emit-cuda', '--allow-cuda-source'], { input });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
  }
  const badFlags = run(process.execPath, [kitDir, '--emit-cuda'], { input: '[]' });
  assert.equal(badFlags.status, 1);
  assert.equal(badFlags.stdout, '');
  assert.match(badFlags.stderr, /UnsupportedProfile/);
});

test('emitted standalone host harness catches corrupt reference and missing zero write', { skip: !HAS_GPP }, () => {
  const job = runJob(JSON.stringify(['add', ['i32', [1], [-7]], ['i32', [1], [7]]]));
  const src = emitStandaloneCuda(job);
  compileAndRunHost(
    src.replace('EXPECTED[] = { 0 }', 'EXPECTED[] = { 1 }'),
    { expectFail: /Mismatch or fault/ }
  );
  compileAndRunHost(
    src.replace('if (idx >= count) return;', 'if (idx == 0 || idx >= count) return;'),
    { expectFail: /Mismatch or fault/ }
  );
});

test('benchmark stats helpers, GPU-less refusal, and host-only dry run', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
  assert.deepEqual(summarizeSeries([1, 2, 3, 4, 5]), {
    n: 5, minMs: 1, medianMs: 3, p95Ms: 5, maxMs: 5,
  });

  if (!HAS_BASH || !HAS_GPP) return;

  const checkRes = run('bash', [path.join(kitDir, 'run-rtx5080.sh'), '--check']);
  assert.equal(checkRes.status, 0, checkRes.stderr);

  const cuda = hasCudaToolchain();
  if (!cuda.ok) {
    assert.match(checkRes.stdout, /UNVERIFIED: no NVIDIA GPU \/ nvcc present/);
    const refuseBench = run(process.execPath, [path.join(kitDir, 'bench-rtx5080.js'), '--mode', 'quick']);
    assert.equal(refuseBench.status, 2);
    assert.match(refuseBench.stderr, /UNVERIFIED: no NVIDIA GPU \/ nvcc present/);
    assert.equal(refuseBench.stdout, '');

    const refuseRunner = run('bash', [path.join(kitDir, 'run-rtx5080.sh'), '--mode', 'quick']);
    assert.equal(refuseRunner.status, 2);
    assert.match(refuseRunner.stderr, /UNVERIFIED: no NVIDIA GPU \/ nvcc present/);
  }

  // Host-only dry run executes real C++17 CPU oracle, C++ -O3, Rust competitors, and deterministic replay check.
  const dry = run(process.execPath, [
    path.join(kitDir, 'bench-rtx5080.js'), '--host-only', '--mode', 'quick', '--trials', '5', '--replay-check',
  ]);
  assert.equal(dry.status, 0, dry.stderr);
  const report = JSON.parse(dry.stdout);
  assert.equal(report.target, 'host-only');
  assert.equal(report.gpuVerified, false);
  assert.equal(report.replayDeterministic, true);
  assert.equal(report.benchmarks.length, 8);
  const byName = new Map(report.benchmarks.map(b => [b.kernel, b]));
  assert.equal(byName.get('add_i32_vec4').replayHash, byName.get('add_i32').replayHash);
  assert.equal(byName.get('matmul_i32_tiled').replayHash, byName.get('matmul_i32').replayHash);
  assert.equal(byName.get('matmul_f32_tiled').replayHash, byName.get('matmul_f32').replayHash);
  for (const b of report.benchmarks) {
    assert.equal(b.cpuWarm.n, 5);
    assert.equal(b.gpuColdMs, null);
    assert.equal(b.gpuWarmE2e, null);
    assert.match(b.replayHash, /^[0-9a-f]{16}$/);
    if (report.competitorMeta['cpu-cpp']?.available) {
      assert.equal(b.competitors['cpu-cpp'].hashMatch, true);
      assert.equal(b.competitors['cpu-cpp'].replayHash, b.replayHash);
    }
    if (report.competitorMeta['cpu-rust']?.available) {
      assert.equal(b.competitors['cpu-rust'].hashMatch, true);
      assert.equal(b.competitors['cpu-rust'].replayHash, b.replayHash);
    }
  }
});

test('KERNELS metadata and standalone emission for add_i32_vec4, matmul_i32_tiled, and matmul_f32_tiled', () => {
  assert.equal(KERNELS.length, 8);
  const listCli = run(process.execPath, [kitDir, '--list-kernels']);
  assert.equal(listCli.status, 0, listCli.stderr);
  assert.equal(JSON.parse(listCli.stdout).length, 8);

  // vec4 add with non-multiple-of-4 length (7) exercises 1 vec4 + 3 scalar tail
  const addReq = JSON.stringify([
    'add',
    ['i32', [7], [maxI32, minI32, -7, 100, 1, 2, 3]],
    ['i32', [7], [-1, 1, 7, -200, 4, 5, 6]],
  ]);
  const addJob = runJob(addReq);
  const vec4Src = emitStandaloneCuda(addJob, { kernel: 'add_i32_vec4' });
  assert.match(vec4Src, /kernel_add_i32_vec4/);
  if (HAS_GPP) compileAndRunHost(vec4Src);
  const vec4Cli = run(process.execPath, [kitDir, '--emit-cuda', '--allow-cuda-source', '--kernel', 'add_i32_vec4'], { input: addReq });
  assert.equal(vec4Cli.status, 0, vec4Cli.stderr);
  assert.match(vec4Cli.stdout, /kernel_add_i32_vec4/);

  // tiled i32 matmul with batched 3D shape
  const mmReq = JSON.stringify([
    'matmul',
    ['i32', [2, 2, 3], [1, 2, 3, 4, 5, 6, -1, 0, 2, 3, -2, 1]],
    ['i32', [2, 3, 2], [7, 8, 9, 10, 11, 12, 2, -1, 0, 4, 1, 3]],
  ]);
  const mmJob = runJob(mmReq);
  const tiledSrc = emitStandaloneCuda(mmJob, { kernel: 'matmul_i32_tiled' });
  assert.match(tiledSrc, /kernel_matmul_i32_tiled/);
  if (HAS_GPP) compileAndRunHost(tiledSrc);

  // tiled f32 matmul with subnormal & -0.0 canonicalization
  const mmF32Req = JSON.stringify([
    'matmul',
    ['f32', [1, 2], ['00000003', '80000000']],
    ['f32', [2, 2], ['3f000000', '3f800000', '3f800000', '3f800000']],
  ]);
  const mmF32Job = runJob(mmF32Req);
  const tiledF32Src = emitStandaloneCuda(mmF32Job, { kernel: 'matmul_f32_tiled' });
  assert.match(tiledF32Src, /kernel_matmul_f32_tiled/);
  if (HAS_GPP) compileAndRunHost(tiledF32Src);

  // mismatched kernel selectors must be rejected
  assert.throws(() => emitStandaloneCuda(addJob, { kernel: 'matmul_i32_tiled' }), /UnsupportedProfile/);
  assert.throws(() => emitStandaloneCuda(addJob, { kernel: 'matmul_f32_tiled' }), /UnsupportedProfile/);
  assert.throws(() => emitStandaloneCuda(mmJob, { kernel: 'matmul_f32_tiled' }), /UnsupportedProfile/);
});

test('PTXAS parser deduplication, Markdown renderer, and home-rtx5080-all.sh turnkey modes', () => {
  const samplePtxas = [
    "ptxas info    : Compiling entry function '_ZN16runelle_cuda_kit23kernel_matmul_i32_tiledEiiiiPKiS1_PNS_7LaneI32E' for 'sm_120'",
    'ptxas info    : Function properties for _ZN16runelle_cuda_kit23kernel_matmul_i32_tiledEiiiiPKiS1_PNS_7LaneI32E',
    '    0 bytes stack frame, 0 bytes spill stores, 0 bytes spill loads',
    'ptxas info    : Used 42 registers, 2048 bytes smem, 392 bytes cmem[0]',
    "ptxas info    : Compiling entry function '_ZN16runelle_cuda_kit23kernel_matmul_i32_tiledEiiiiPKiS1_PNS_7LaneI32E' for 'sm_120'",
    'ptxas info    : Function properties for _ZN16runelle_cuda_kit23kernel_matmul_i32_tiledEiiiiPKiS1_PNS_7LaneI32E',
    '    0 bytes stack frame, 0 bytes spill stores, 0 bytes spill loads',
    'ptxas info    : Used 42 registers, 2048 bytes smem, 392 bytes cmem[0]',
    "ptxas info    : Compiling entry function '_ZN16runelle_cuda_kit23kernel_matmul_f32_tiledEiiiiPKjS1_PNS_7LaneF32E' for 'sm_120'",
    'ptxas info    : Function properties for _ZN16runelle_cuda_kit23kernel_matmul_f32_tiledEiiiiPKjS1_PNS_7LaneF32E',
    '    0 bytes stack frame, 0 bytes spill stores, 0 bytes spill loads',
    'ptxas info    : Used 38 registers, 2048 bytes smem, 392 bytes cmem[0]',
  ].join('\n');
  const parsed = parsePtxasLog(samplePtxas);
  assert.equal(parsed.length, 2, 'duplicate PTXAS entries for same entry+arch must be deduplicated');
  assert.equal(parsed[0].registers, 42);
  assert.equal(parsed[0].smemBytes, 2048);
  assert.equal(parsed[0].spillStoresBytes, 0);
  assert.equal(parsed[1].entry, '_ZN16runelle_cuda_kit23kernel_matmul_f32_tiledEiiiiPKjS1_PNS_7LaneF32E');
  assert.equal(parsed[1].registers, 38);

  if (!HAS_BASH || !HAS_GPP) return;

  const checkAll = run('bash', [path.join(kitDir, 'home-rtx5080-all.sh'), '--check']);
  assert.equal(checkAll.status, 0, checkAll.stderr);
  const cuda = hasCudaToolchain();
  if (!cuda.ok) {
    assert.match(checkAll.stdout, /UNVERIFIED: no NVIDIA GPU \/ nvcc present/);
    const refuseQuick = run('bash', [path.join(kitDir, 'home-rtx5080-all.sh'), '--mode', 'quick']);
    assert.equal(refuseQuick.status, 2);
    assert.match(refuseQuick.stderr, /UNVERIFIED: no NVIDIA GPU \/ nvcc present/);
    const refuseConfirm = run('bash', [path.join(kitDir, 'home-rtx5080-all.sh'), '--mode', 'confirm']);
    assert.equal(refuseConfirm.status, 2);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-home-all-test-'));
  try {
    const outJson = path.join(tmpDir, 'out.json');
    const outMd = path.join(tmpDir, 'report.md');
    const hostAll = run('bash', [
      path.join(kitDir, 'home-rtx5080-all.sh'), '--host-only', '--mode', 'quick', '--out', outJson, '--report', outMd,
    ], { timeout: 60000 });
    assert.equal(hostAll.status, 0, hostAll.stderr);
    const json = JSON.parse(fs.readFileSync(outJson, 'utf8'));
    assert.equal(json.gpuVerified, false);
    assert.equal(json.replayDeterministic, true);
    assert.equal(json.benchmarks.length, 8);
    const md = fs.readFileSync(outMd, 'utf8');
    assert.match(md, /UNVERIFIED/);
    assert.match(md, /add_i32_vec4/);
    assert.match(md, /matmul_i32_tiled/);
    assert.match(md, /matmul_f32_tiled/);
    const rendered = renderMarkdownReport({ ...json, ptxas: parsed });
    assert.match(rendered, /PTXAS Register/);
    assert.match(rendered, /2048/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
