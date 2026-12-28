'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '../../..');

function buildToolEnv(baseEnv = process.env) {
  const home = os.homedir();
  const extraDirs = [
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.local', 'share', 'runelle-tools'),
    path.join(home, '.local', 'bin'),
    path.dirname(process.execPath),
  ];
  const current = (baseEnv.PATH || '').split(path.delimiter).filter(Boolean);
  const merged = [];
  for (const dir of [...extraDirs, ...current]) {
    if (!merged.includes(dir) && fs.existsSync(dir)) merged.push(dir);
  }
  return { ...baseEnv, PATH: merged.join(path.delimiter) };
}

function captureCommand(cmd, args, env) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', env, timeout: 10000 });
  if (res.error || res.signal !== null || res.status !== 0) return null;
  return (res.stdout || res.stderr || '').trim();
}

function captureFirstLine(cmd, args, env) {
  const text = captureCommand(cmd, args, env);
  if (!text) return 'unavailable';
  return text.split(/\r?\n/)[0] || 'unavailable';
}

function detectMacModel(env) {
  const profiler = captureCommand('/usr/sbin/system_profiler', ['SPHardwareDataType'], env);
  if (profiler) {
    const match = /^\s*Model Name:\s*(.+?)\s*$/m.exec(profiler);
    if (match && match[1]) return match[1];
  }
  const hwModel = captureFirstLine('sysctl', ['-n', 'hw.model'], env);
  if (hwModel && hwModel !== 'unavailable') return hwModel;
  return 'Mac';
}

function detectPlatformInfo(env) {
  const nodePlatform = process.platform;
  const nodeArch = process.arch;
  if (nodePlatform !== 'darwin') {
    const machine = os.arch();
    return {
      platform: `${nodePlatform} (${machine})`,
      node_platform: nodePlatform,
      node_arch: nodeArch,
      arch: machine,
      mac_model: null,
      os_version: `${os.type()} ${os.release()}`,
      is_apple_silicon_arm64: false,
    };
  }

  const osProduct = captureFirstLine('sw_vers', ['-productVersion'], env);
  const osBuild = captureFirstLine('sw_vers', ['-buildVersion'], env);
  const unameArch = captureFirstLine('uname', ['-m'], env);
  const macModel = detectMacModel(env);
  const isAppleSiliconArm64 = nodeArch === 'arm64' && unameArch === 'arm64';

  let platform;
  if (isAppleSiliconArm64) {
    platform = `Apple Silicon macOS (${macModel}, arm64)`;
  } else if (nodeArch === 'x64' && unameArch === 'x86_64') {
    platform = `Intel macOS (${macModel}, x86_64)`;
  } else {
    platform = `macOS (${macModel}, host=${unameArch}, node=${nodeArch})`;
  }

  return {
    platform,
    node_platform: nodePlatform,
    node_arch: nodeArch,
    arch: unameArch,
    mac_model: macModel,
    os_version: `macOS ${osProduct} (${osBuild})`,
    is_apple_silicon_arm64: isAppleSiliconArm64,
  };
}

function assertSupportedDarwinArm64Host(manifest) {
  if (manifest.node_platform !== 'darwin') {
    throw new Error(
      `This arm64 macOS benchmark harness requires darwin, got process.platform=${manifest.node_platform}`
    );
  }
  if (!manifest.is_apple_silicon_arm64) {
    throw new Error(
      `This arm64 macOS benchmark harness requires native arm64 (no Rosetta/x86_64), got node=${manifest.node_arch} uname=${manifest.arch}`
    );
  }
}

function resolveExecutable(name, env) {
  const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep searching
    }
  }
  return null;
}

function collectEnvironment(env = buildToolEnv()) {
  const host = detectPlatformInfo(env);
  const commitSha = captureFirstLine('git', ['rev-parse', 'HEAD'], env);
  const cpuBrand =
    host.node_platform === 'darwin'
      ? captureFirstLine('sysctl', ['-n', 'machdep.cpu.brand_string'], env)
      : os.cpus()[0]?.model || 'unknown';
  const memBytesRaw =
    host.node_platform === 'darwin'
      ? captureFirstLine('sysctl', ['-n', 'hw.memsize'], env)
      : String(os.totalmem());
  const loadAvgRaw =
    host.node_platform === 'darwin' ? captureFirstLine('sysctl', ['-n', 'vm.loadavg'], env) : '';
  const powerRaw =
    host.node_platform === 'darwin' ? captureFirstLine('pmset', ['-g', 'batt'], env) : '';

  const loadMatch = /\{\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\}/.exec(loadAvgRaw);
  const loadAvg = loadMatch
    ? { m1: Number(loadMatch[1]), m5: Number(loadMatch[2]), m15: Number(loadMatch[3]) }
    : { m1: os.loadavg()[0], m5: os.loadavg()[1], m15: os.loadavg()[2] };

  let powerState = 'unknown';
  if (powerRaw.includes('AC Power')) powerState = 'AC Power';
  else if (powerRaw.includes('Battery Power')) powerState = 'Battery Power';

  const tools = {
    node: process.version,
    python3: captureFirstLine('python3', ['--version'], env),
    clang: captureFirstLine('clang', ['--version'], env),
    rustc: captureFirstLine('rustc', ['--version'], env),
    cargo: captureFirstLine('cargo', ['--version'], env),
    wasmtime: captureFirstLine('wasmtime', ['--version'], env),
  };

  return {
    platform: host.platform,
    node_platform: host.node_platform,
    node_arch: host.node_arch,
    arch: host.arch,
    mac_model: host.mac_model,
    is_apple_silicon_arm64: host.is_apple_silicon_arm64,
    commit_sha: commitSha,
    run_timestamp_utc: new Date().toISOString(),
    os_version: host.os_version,
    cpu_brand: cpuBrand,
    memory_gib: Number.isFinite(Number(memBytesRaw))
      ? Number((Number(memBytesRaw) / 1024 ** 3).toFixed(2))
      : null,
    power_state: powerState,
    load_avg: loadAvg,
    tool_versions: tools,
  };
}

function parseTimeLOutput(stderrText) {
  const rssMatch = /^\s*(\d+)\s+maximum resident set size\s*$/m.exec(stderrText);
  const peakRssBytes = rssMatch ? Number(rssMatch[1]) : null;
  const footprintMatch = /^\s*(\d+)\s+peak memory footprint\s*$/m.exec(stderrText);
  const peakFootprintBytes = footprintMatch ? Number(footprintMatch[1]) : null;

  // Strip the trailing /usr/bin/time -l report block so workload stderr stays clean.
  const blockIdx = stderrText.search(/^\s*\d+\.\d+\s+real\s+\d+\.\d+\s+user\s+\d+\.\d+\s+sys\s*$/m);
  const cleanStderr = blockIdx >= 0 ? stderrText.slice(0, blockIdx) : stderrText;
  return { peakRssBytes, peakFootprintBytes, cleanStderr };
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// Measures full end-to-end child process execution (spawn + VM/runtime startup + workload).
// When useTimeL is true, wraps the child with macOS /usr/bin/time -l to collect peak RSS bytes.
function runMeasured(cmd, args, options = {}) {
  const { cwd = REPO_ROOT, env = buildToolEnv(), timeout = 120000, useTimeL = true } = options;
  const spawnCmd = useTimeL ? '/usr/bin/time' : cmd;
  const spawnArgs = useTimeL ? ['-l', cmd, ...args] : args;

  const start = process.hrtime.bigint();
  const proc = spawnSync(spawnCmd, spawnArgs, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  const end = process.hrtime.bigint();
  const wallMs = Number(end - start) / 1e6;

  if (proc.error) {
    throw proc.error;
  }

  const rawStderr = proc.stderr || '';
  const { peakRssBytes, peakFootprintBytes, cleanStderr } = useTimeL
    ? parseTimeLOutput(rawStderr)
    : { peakRssBytes: null, peakFootprintBytes: null, cleanStderr: rawStderr };

  const stdout = proc.stdout || '';
  return {
    exitCode: proc.status === null ? -1 : proc.status,
    signal: proc.signal || null,
    stdout,
    stderr: cleanStderr,
    rawStderr,
    wallMs,
    peakRssBytes,
    peakFootprintBytes,
    outputSha256: sha256(stdout),
    measurementScope: 'process_end_to_end',
    timeWrapper: useTimeL ? '/usr/bin/time -l' : 'none',
  };
}

module.exports = {
  REPO_ROOT,
  buildToolEnv,
  detectPlatformInfo,
  assertSupportedDarwinArm64Host,
  resolveExecutable,
  collectEnvironment,
  parseTimeLOutput,
  runMeasured,
  sha256,
};
