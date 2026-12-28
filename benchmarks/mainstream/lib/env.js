'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLATFORM_LABEL = 'Apple Silicon macOS (MacBook Pro, arm64)';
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

function captureFirstLine(cmd, args, env) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', env, timeout: 10000 });
  if (res.error || res.status !== 0) return 'unavailable';
  const text = (res.stdout || res.stderr || '').trim();
  return text.split(/\r?\n/)[0] || 'unavailable';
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
  const commitSha = captureFirstLine('git', ['rev-parse', 'HEAD'], env);
  const osProduct = captureFirstLine('sw_vers', ['-productVersion'], env);
  const osBuild = captureFirstLine('sw_vers', ['-buildVersion'], env);
  const arch = captureFirstLine('uname', ['-m'], env);
  const cpuBrand = captureFirstLine('sysctl', ['-n', 'machdep.cpu.brand_string'], env);
  const memBytesRaw = captureFirstLine('sysctl', ['-n', 'hw.memsize'], env);
  const loadAvgRaw = captureFirstLine('sysctl', ['-n', 'vm.loadavg'], env);
  const powerRaw = captureFirstLine('pmset', ['-g', 'batt'], env);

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
    platform: PLATFORM_LABEL,
    commit_sha: commitSha,
    run_timestamp_utc: new Date().toISOString(),
    os_version: `macOS ${osProduct} (${osBuild})`,
    arch,
    cpu_brand: cpuBrand,
    memory_gib: Number.isFinite(Number(memBytesRaw))
      ? Number((Number(memBytesRaw) / (1024 ** 3)).toFixed(2))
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
  };
}

module.exports = {
  PLATFORM_LABEL,
  REPO_ROOT,
  buildToolEnv,
  resolveExecutable,
  collectEnvironment,
  parseTimeLOutput,
  runMeasured,
  sha256,
};
