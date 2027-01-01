#!/usr/bin/env node
'use strict';

// One-command RTX 5080 (sm_120 CUDA + Vulkan SPIR-V 1.0) ecosystem qualification kit.
// Covers:
//   - Runelle core 14-kernel PTX 8.0+ suite (12 library incl. aq4_matvec_f32 & fwht256_f32 + 2 @gpu)
//   - Runelle core Vulkan SPIR-V 1.0 compute shaders (validated via spirv-val when installed)
//   - Aether runelle/src/gpu_kernels.runelle (3 library + 6 @gpu kernels)
//   - Sylphira runelle/src/gpu_mtoon.runelle (2 @gpu shader/extrusion kernels)
//   - Host oracle C++17 verification (verify_ptx_driver.cu -DRUNELLE_HOST_TEST -DRUNELLE_HOST_ORACLE_TEST)
//   - Optional ptxas cubin assembly and live CUDA driver execution (verify_ptx_driver.cu) when GPU present.

const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_WORKSPACE = path.resolve(REPO_ROOT, '..');
const VERIFY_DRIVER_CU = path.join(REPO_ROOT, 'compiler', 'cuda-kit', 'verify_ptx_driver.cu');
const RUNELLE_HOME = process.env.RUNELLE_HOME || path.join(os.homedir(), '.local', 'runelle');

const CORE_14_KERNELS_RUNELLE = `program
kernel fn add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn mul_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn row_sum_i32(rows: u32, cols: u32, data: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_i32(batches: i32, m: i32, k: i32, n: i32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_f32(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn add_i32_vec4(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_f32_tiled(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn rmsnorm_f32(rows: u32, cols: u32, x: *const u32, weight: *const u32, eps_bits: u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn softmax_f32(rows: u32, cols: u32, x: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn q8_matvec_f32(rows: u32, cols: u32, w_q8: *const i8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn aq4_matvec_f32(rows: u32, cols: u32, w_q4: *const u8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn fwht256_f32(rows: u32, x: *const u32, out: *mut LaneF32) -> i32 { return 0 }

@gpu kernel fn user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  let id = tid()
  geis scale > 0
  let x = load_i32(a, id, n)
  let scaled = x * scale
  if id >= 0 && (x & 1) == 0 {
    return (scaled / denom) + ((x << 1) ^ 3) - (scaled % denom)
  } else {
    return (scaled / denom) - (x >> 1)
  }
}

@gpu incantation art user_loop_sum(data: *const i32, n: Int, limit: Int) -> Int {
  bind id = tid()
  geis limit >= 0
  bind mut acc = 0
  bind mut i = 0
  while i < limit {
    if i >= n {
      break
    }
    bind v = load_i32(data, i, n)
    if v == 0 {
      set i = i + 1
      continue
    }
    set acc = acc + v
    set i = i + 1
  }
  return acc + id
}
`;

const CORE_SPIRV_KERNELS_RUNELLE = `program
kernel fn add_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn mul_i32(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn row_sum_i32(rows: u32, cols: u32, data: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_i32(batches: i32, m: i32, k: i32, n: i32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_f32(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn add_i32_vec4(count: u32, a: *const i32, b: *const i32, out: *mut LaneI32) -> i32 { return 0 }
kernel fn matmul_f32_tiled(batches: i32, m: i32, k: i32, n: i32, a: *const u32, b: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn rmsnorm_f32(rows: u32, cols: u32, x: *const u32, weight: *const u32, eps_bits: u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn softmax_f32(rows: u32, cols: u32, x: *const u32, out: *mut LaneF32) -> i32 { return 0 }
kernel fn q8_matvec_f32(rows: u32, cols: u32, w_q8: *const i8, row_scales: *const u32, x_f32: *const u32, out: *mut LaneF32) -> i32 { return 0 }

@gpu kernel fn user_affine_div(a: *const i32, n: Int, denom: Int, scale: Int) -> Int {
  let id = tid()
  geis scale > 0
  let x = load_i32(a, id, n)
  let scaled = x * scale
  if id >= 0 && (x & 1) == 0 {
    return (scaled / denom) + ((x << 1) ^ 3) - (scaled % denom)
  } else {
    return (scaled / denom) - (x >> 1)
  }
}

@gpu incantation art user_loop_sum(data: *const i32, n: Int, limit: Int) -> Int {
  bind id = tid()
  geis limit >= 0
  bind mut acc = 0
  bind mut i = 0
  while i < limit {
    if i >= n {
      break
    }
    bind v = load_i32(data, i, n)
    if v == 0 {
      set i = i + 1
      continue
    }
    set acc = acc + v
    set i = i + 1
  }
  return acc + id
}
`;

function parseArgs(argv) {
  const opts = {
    checkOnly: false,
    skipCuda: false,
    requireGpu: false,
    workspace: DEFAULT_WORKSPACE,
    archs: ['sm_80', 'sm_120'],
    cudaArch: process.env.CUDA_ARCH || 'sm_120',
    outPath: '',
    jsonStdout: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') opts.checkOnly = true;
    else if (a === '--skip-cuda') opts.skipCuda = true;
    else if (a === '--require-gpu') opts.requireGpu = true;
    else if (a === '--json') opts.jsonStdout = true;
    else if (a === '--workspace') opts.workspace = path.resolve(argv[++i]);
    else if (a === '--cuda-arch') opts.cudaArch = argv[++i];
    else if (a === '--archs') opts.archs = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--out') opts.outPath = path.resolve(argv[++i]);
    else if (a === '-h' || a === '--help') {
      console.log(`Usage: node tools/gpu/rtx5080-ecosystem-qualify.js [options]
Options:
  --check             Probe compilers, spirv-val, ptxas, nvcc, and nvidia-smi
  --skip-cuda         Skip live CUDA dispatch even if a GPU is present
  --require-gpu       Exit non-zero if live CUDA verification did not run
  --workspace <dir>   Ecosystem root containing Aether/ and Sylphira/ (default: parent of Runelle)
  --archs <list>      Comma-separated PTX architectures (default: sm_80,sm_120)
  --cuda-arch <arch>  Target CUDA arch for cubin/live execution (default: sm_120)
  --out <file>        Write JSON qualification report to <file>
  --json              Print JSON report to stdout`);
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  for (const arch of [...opts.archs, opts.cudaArch]) {
    if (!/^sm_[0-9]{2,3}[a-z]?$/.test(arch)) {
      throw new Error(`Invalid CUDA architecture: ${arch}`);
    }
  }
  return opts;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hasCmd(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return !r.error && r.status === 0;
}

function firstLine(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  const text = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
  return text.split(/\r?\n/)[0] || 'ok';
}

function resolveTool(name) {
  const candidate = path.join(RUNELLE_HOME, 'bin', name);
  if (fs.existsSync(candidate)) return candidate;
  return name;
}

function extractPtxEntries(ptxText) {
  const entries = [];
  const re = /\.visible\s+\.entry\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  let m;
  while ((m = re.exec(ptxText)) !== null) entries.push(m[1]);
  return entries;
}

function validatePtx(ptxText, arch, minEntries) {
  if (!/\.version\s+8\./.test(ptxText)) {
    throw new Error(`PTX missing .version 8.x header for ${arch}`);
  }
  if (!new RegExp(`\\.target\\s+${arch}\\b`).test(ptxText)) {
    throw new Error(`PTX missing .target ${arch}`);
  }
  if (!/\.address_size\s+64\b/.test(ptxText)) {
    throw new Error(`PTX missing .address_size 64`);
  }
  const entries = extractPtxEntries(ptxText);
  if (entries.length < minEntries) {
    throw new Error(`PTX for ${arch} has ${entries.length} entries, expected >= ${minEntries}`);
  }
  return entries;
}

function validateSpirvHeader(spvBuf) {
  if (spvBuf.length < 20 || spvBuf.length % 4 !== 0) {
    throw new Error(`Invalid SPIR-V length: ${spvBuf.length}`);
  }
  const magic = spvBuf.readUInt32LE(0);
  if (magic !== 0x07230203) {
    throw new Error(`Invalid SPIR-V magic: 0x${magic.toString(16)}`);
  }
  const version = spvBuf.readUInt32LE(4);
  const major = (version >>> 16) & 0xff;
  const minor = (version >>> 8) & 0xff;
  const bound = spvBuf.readUInt32LE(12);
  if (bound <= 1) throw new Error(`Invalid SPIR-V ID bound: ${bound}`);
  return { version: `${major}.${minor}`, words: spvBuf.length / 4, bound };
}

function runPtxAndSpirvSuite(tmp, tools, suite, archs) {
  const result = {
    id: suite.id,
    source: suite.srcPath,
    ptx: {},
    spirv: null,
  };

  for (const arch of archs) {
    const ptxPath = path.join(tmp, `${suite.id}_${arch}.ptx`);
    const ptxBuf = execFileSync(tools.ptxBin, ['--arch', arch, suite.srcPath], {
      maxBuffer: 16 * 1024 * 1024,
    });
    fs.writeFileSync(ptxPath, ptxBuf);
    const ptxText = ptxBuf.toString('utf8');
    const entries = validatePtx(ptxText, arch, suite.minPtxEntries);
    const rec = {
      bytes: ptxBuf.length,
      sha256: sha256(ptxBuf),
      entryCount: entries.length,
      entries,
      ptxasVerified: false,
      cubinBytes: 0,
    };
    if (tools.hasPtxas) {
      const cubinPath = path.join(tmp, `${suite.id}_${arch}.cubin`);
      execFileSync('ptxas', [`-arch=${arch}`, ptxPath, '-o', cubinPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      rec.ptxasVerified = true;
      rec.cubinBytes = fs.statSync(cubinPath).size;
    }
    result.ptx[arch] = rec;
  }

  const spvSrc = suite.spvSrcPath || suite.srcPath;
  const spvPath = path.join(tmp, `${suite.id}.spv`);
  execFileSync(tools.spirvBin, ['--local-size', '64', '-o', spvPath, spvSrc], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const spvBuf = fs.readFileSync(spvPath);
  const hdr = validateSpirvHeader(spvBuf);
  let spirvValPassed = null;
  let spirvValNote = 'spirv-val not installed';
  if (tools.hasSpirvVal) {
    const vr = spawnSync('spirv-val', ['--target-env', 'vulkan1.0', spvPath], { encoding: 'utf8' });
    if (vr.status !== 0) {
      throw new Error(`spirv-val failed for ${suite.id}: ${vr.stderr || vr.stdout}`);
    }
    spirvValPassed = true;
    spirvValNote = 'vulkan1.0 OK';
  }
  result.spirv = {
    source: spvSrc,
    bytes: spvBuf.length,
    sha256: sha256(spvBuf),
    ...hdr,
    spirvValPassed,
    spirvValNote,
  };
  return result;
}

function runHostOracleTest(tmp) {
  const cxx = hasCmd('g++') ? 'g++' : hasCmd('clang++') ? 'clang++' : null;
  if (!cxx) return { ran: false, reason: 'No g++/clang++ found' };
  const bin = path.join(tmp, 'verify_ptx_oracles');
  execFileSync(cxx, [
    '-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-ffp-contract=off',
    '-DRUNELLE_HOST_TEST', '-DRUNELLE_HOST_ORACLE_TEST',
    '-x', 'c++', VERIFY_DRIVER_CU, '-o', bin,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const out = execFileSync(bin, [], { encoding: 'utf8' }).trim();
  if (!/Host oracle check passed/.test(out)) {
    throw new Error(`Unexpected host oracle output: ${out}`);
  }
  return { ran: true, compiler: cxx, summary: out };
}

function probeGpu() {
  if (!hasCmd('nvidia-smi', ['-L'])) return { present: false, device: null };
  const line = firstLine('nvidia-smi', ['--query-gpu=name,compute_cap,driver_version', '--format=csv,noheader']);
  return { present: Boolean(line), device: line };
}

function runLiveCudaVerification(tmp, tools, opts, corePtxPath) {
  if (opts.skipCuda) return { ran: false, reason: 'Skipped via --skip-cuda' };
  if (!tools.gpu.present) return { ran: false, reason: 'No NVIDIA CUDA GPU detected via nvidia-smi' };
  if (!tools.hasNvcc || !tools.hasPtxas) {
    return { ran: false, reason: 'CUDA Toolkit (nvcc/ptxas) not installed' };
  }
  const cubinPath = path.join(tmp, `core_14_${opts.cudaArch}.cubin`);
  execFileSync('ptxas', [`-arch=${opts.cudaArch}`, '-v', corePtxPath, '-o', cubinPath], {
    stdio: 'inherit',
  });
  const nvccDir = path.dirname(execFileSync('which', ['nvcc'], { encoding: 'utf8' }).trim());
  const stubDir = path.resolve(nvccDir, '../lib64/stubs');
  const libArgs = fs.existsSync(stubDir) ? [`-L${stubDir}`] : [];
  const driverBin = path.join(tmp, 'verify_ptx_driver');
  execFileSync('nvcc', [
    '-std=c++17', '-O2', '-Xcompiler', '-Wall,-Wextra,-ffp-contract=off',
    VERIFY_DRIVER_CU, ...libArgs, '-lcuda', '-o', driverBin,
  ], { stdio: 'inherit' });
  const out = execFileSync(driverBin, [corePtxPath], { encoding: 'utf8' }).trim();
  if (!/Pure-Runelle PTX GPU check passed/.test(out)) {
    throw new Error(`Live CUDA verification failed: ${out}`);
  }
  return { ran: true, device: tools.gpu.device, arch: opts.cudaArch, summary: out };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tools = {
    ptxBin: resolveTool('runellec-ptx'),
    spirvBin: resolveTool('runellec-spirv'),
    hasSpirvVal: hasCmd('spirv-val'),
    hasPtxas: hasCmd('ptxas'),
    hasNvcc: hasCmd('nvcc'),
    gpu: probeGpu(),
  };

  if (opts.checkOnly) {
    const info = {
      schema: 'runelle.rtx5080-ecosystem-qualify.check.v1',
      runelleHome: RUNELLE_HOME,
      ptxBin: tools.ptxBin,
      ptxExists: fs.existsSync(tools.ptxBin) || hasCmd(tools.ptxBin, ['--help']),
      spirvBin: tools.spirvBin,
      spirvExists: fs.existsSync(tools.spirvBin) || hasCmd(tools.spirvBin, ['--help']),
      spirvVal: tools.hasSpirvVal ? firstLine('spirv-val') : null,
      ptxas: tools.hasPtxas ? firstLine('ptxas') : null,
      nvcc: tools.hasNvcc ? firstLine('nvcc') : null,
      gpu: tools.gpu,
    };
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-rtx5080-eco-'));
  try {
    const corePtxSrc = path.join(tmp, 'runelle_core_14.runelle');
    const coreSpvSrc = path.join(tmp, 'runelle_core_spirv.runelle');
    fs.writeFileSync(corePtxSrc, CORE_14_KERNELS_RUNELLE);
    fs.writeFileSync(coreSpvSrc, CORE_SPIRV_KERNELS_RUNELLE);

    const suites = [
      { id: 'runelle_core_14', srcPath: corePtxSrc, spvSrcPath: coreSpvSrc, minPtxEntries: 14 },
    ];

    const aetherGpu = path.join(opts.workspace, 'Aether', 'runelle', 'src', 'gpu_kernels.runelle');
    if (fs.existsSync(aetherGpu)) {
      suites.push({ id: 'aether_gpu_kernels', srcPath: aetherGpu, spvSrcPath: aetherGpu, minPtxEntries: 9 });
    }
    const sylphiraGpu = path.join(opts.workspace, 'Sylphira', 'runelle', 'src', 'gpu_mtoon.runelle');
    if (fs.existsSync(sylphiraGpu)) {
      suites.push({ id: 'sylphira_gpu_mtoon', srcPath: sylphiraGpu, spvSrcPath: sylphiraGpu, minPtxEntries: 2 });
    }

    const suiteResults = suites.map(s => runPtxAndSpirvSuite(tmp, tools, s, opts.archs));
    const corePtxTarget = opts.archs.includes(opts.cudaArch) ? opts.cudaArch : opts.archs[0];
    const corePtxPath = path.join(tmp, `runelle_core_14_${corePtxTarget}.ptx`);
    const hostOracle = runHostOracleTest(tmp);
    const liveCuda = runLiveCudaVerification(tmp, tools, opts, corePtxPath);

    if (opts.requireGpu && !liveCuda.ran) {
      throw new Error(`--require-gpu specified but live CUDA did not run: ${liveCuda.reason}`);
    }

    const report = {
      schema: 'runelle.rtx5080-ecosystem-qualify.v1',
      timestamp: new Date().toISOString(),
      archs: opts.archs,
      cudaArch: opts.cudaArch,
      tools: {
        spirvVal: tools.hasSpirvVal,
        ptxas: tools.hasPtxas,
        nvcc: tools.hasNvcc,
        gpu: tools.gpu,
      },
      hostOracle,
      liveCuda,
      gpuVerified: Boolean(liveCuda.ran),
      suites: suiteResults,
    };

    const jsonText = JSON.stringify(report, null, 2);
    if (opts.outPath) {
      fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
      fs.writeFileSync(opts.outPath, jsonText + '\n');
    }
    if (opts.jsonStdout) {
      console.log(jsonText);
    } else {
      console.log(`RTX 5080 Ecosystem Qualification Summary (gpuVerified=${report.gpuVerified})`);
      for (const s of suiteResults) {
        const ptxDesc = opts.archs
          .map(a => `${a}:${s.ptx[a].entryCount}e/${s.ptx[a].bytes}B${s.ptx[a].ptxasVerified ? '+cubin' : ''}`)
          .join(' ');
        console.log(`  [OK] ${s.id}: PTX[${ptxDesc}] SPIR-V[${s.spirv.version}/${s.spirv.bytes}B/${s.spirv.spirvValNote}]`);
      }
      console.log(`  [OK] hostOracle: ${hostOracle.ran ? hostOracle.summary : hostOracle.reason}`);
      console.log(`  [${liveCuda.ran ? 'OK' : 'SKIP'}] liveCuda: ${liveCuda.ran ? liveCuda.summary : liveCuda.reason}`);
      if (opts.outPath) console.log(`  wrote report: ${opts.outPath}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
