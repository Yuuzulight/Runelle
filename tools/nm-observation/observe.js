'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

// Aggregate cgroup counters for the test file. These include other work on
// the same runner. Never read environment values, process lists or command lines.
function counters() {
  try {
    const text = fs.readFileSync('/sys/fs/cgroup/cpu.stat', 'utf8');
    return ['nr_throttled', 'throttled_usec'].map(key => {
      const value = Number(text.match(new RegExp('^' + key + ' ([0-9]+)$', 'm'))?.[1]);
      return Number.isSafeInteger(value) ? value : null;
    });
  } catch { return [null, null]; }
}
function delta(before, after) {
  return before === null || after === null || after < before ? null : after - before;
}

function observe(original, capacity) {
  const initial = counters();
  const times = [];
  const failures = [];
  let total = 0, zero = 0, deadlineMismatches = 0;
  const parent = { userCPUTime:0, systemCPUTime:0, majorPageFault:0,
    voluntaryContextSwitches:0, involuntaryContextSwitches:0 };
  function call(file, args, opts) {
    if (file !== 'nm' || args?.length !== 2 || args[0] !== '-S' || args[1] !== 'main')
      return original.apply(this, arguments);
    total++;
    if (opts?.timeout !== 5000) deadlineMismatches++;
    if (total > capacity) return original.apply(this, arguments);
    const before = process.resourceUsage();
    const start = process.hrtime.bigint();
    let failure;
    try {
      const result = original.apply(this, arguments);
      zero++;
      return result;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      const us = Number((process.hrtime.bigint() - start) / 1000n);
      const after = process.resourceUsage();
      times.push(us);
      for (const key in parent) parent[key] += after[key] - before[key];
      if (failure && failures.length < 3) {
        const { code, status, signal, stdout, stderr } = failure;
        failures.push({ ordinal:total, us, code:['ETIMEDOUT','ENOENT','EACCES','EAGAIN','ENOBUFS'].includes(code) ? code : 'other',
          status:Number.isInteger(status) ? status : null,
          signal:signal == null ? null : ['SIGTERM','SIGKILL','SIGABRT','SIGSEGV'].includes(signal) ? signal : 'other',
          stdoutBytes:Buffer.isBuffer(stdout) ? stdout.length : null,
          stderrBytes:Buffer.isBuffer(stderr) ? stderr.length : null });
      }
    }
  }
  function report() {
    const end = counters();
    const sorted = times.slice().sort((a,b) => a-b);
    const q = fraction => sorted[Math.ceil(sorted.length*fraction)-1] ?? null;
    return { total, zero, deadlineMismatches, failures, parent,
      elapsedUs:{ p50:q(.5), p95:q(.95), max:q(1) },
      fileCgroup:{ throttledPeriods:delta(initial[0],end[0]), throttledUs:delta(initial[1],end[1]) } };
  }
  return { call, report };
}

const dir = path.resolve(__dirname, '../../compiler/experimental');
for (const [name, count] of [['form-native',44],['linux-x64',35]]) {
  if (process.argv[1] !== path.join(dir, name+'.test.js')) continue;
  const probe = observe(cp.execFileSync, count);
  cp.execFileSync = probe.call;
  process.once('exit', () => {
    fs.writeSync(1, '\nNM_SUMMARY ' + JSON.stringify({ name, ...probe.report() }) + '\n');
  });
}
module.exports = { observe };
