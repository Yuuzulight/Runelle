'use strict';

// Diagnostic experiment only: this is the documented Rust-backed macOS CLI,
// not the Darwin self-hosting compiler or the published Apple M5 workload.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const root = path.resolve(__dirname, '../..');
if (process.platform !== 'darwin' || process.argv.length !== 3) {
  throw new Error('Usage: node tools/macos/benchmark-single-parse.js BASE_CHECKOUT (macOS only)');
}
const before = path.resolve(process.argv[2]);
assert.notEqual(before, root);
process.chdir(root);
const oldEmitter = require(path.join(before, 'compiler/pure'));
const oldParser = require(path.join(before, 'runelle/pure'));
const { emitPureWithType } = require('../../compiler/pure');
const { cases } = require('../../compiler/scalar-cases');

const sourceOf = text => text.startsWith('program') ? text : 'program ' + text;
const sources = cases.map(([text]) => sourceOf(text));
const oldEmit = source => ({ rust: oldEmitter.emitPure(source), rootType: oldParser.parseScalar(source).root.type });
const emit = { before: oldEmit, after: emitPureWithType };
for (const source of sources) assert.deepEqual(emit.after(source), emit.before(source), source);
const order = pair => pair % 2 ? ['after', 'before'] : ['before', 'after'];
const summary = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const round = n => Math.round(n * 1e6) / 1e6;
  const mid = sorted.length >> 1;
  return {
    n: sorted.length, minMs: round(sorted[0]),
    medianMs: round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2),
    maxMs: round(sorted.at(-1)), samplesMs: values.map(round),
  };
};

// Same Node process, warm JIT, serial alternating order, identical source
// corpus. Batch enough operations for the monotonic clock to be informative.
const frontendRounds = 40;
function emitBatch(which) {
  const start = performance.now();
  for (let i = 0; i < frontendRounds; i++) {
    for (const source of sources) emit[which](source);
  }
  return (performance.now() - start) / (sources.length * frontendRounds);
}
for (let i = 0; i < 3; i++) for (const which of order(i)) emitBatch(which);
const frontend = { before: [], after: [] };
for (let i = 0; i < 7; i++) {
  for (const which of order(i)) frontend[which].push(emitBatch(which));
}

// Fresh output names and processes for each sample. Includes CLI Node startup,
// checked emission, Rust driver/linking, publication and cleanup; system file
// caches are not purged. Native execution only verifies correctness afterward.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-single-parse-'));
const roots = { before, after: root };
let serial = 0;
function build(which, source, expected) {
  const checkout = roots[which];
  const output = path.join(temp, 'app-' + serial++);
  try {
    const start = performance.now();
    execFileSync(process.execPath, [path.join(checkout, 'cli.js'), 'build', path.join(checkout, source), output],
      { cwd: checkout, encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] });
    const elapsed = performance.now() - start;
    const actual = execFileSync(output, [], { encoding: 'utf8', timeout: 10000 }).trim();
    assert.equal(actual, expected, which + ': ' + source);
    return elapsed;
  } finally {
    fs.rmSync(output, { force: true });
  }
}
const cliBuild = {};
try {
  for (const [source, expected] of [['sum.runelle', '10'], ['compiler/digit.runelle', 'true'], ['compiler/pick.runelle', '-4']]) {
    const values = { before: [], after: [] };
    for (const which of order(0)) build(which, source, expected);
    for (let pair = 0; pair < 5; pair++) {
      for (const which of order(pair)) values[which].push(build(which, source, expected));
    }
    cliBuild[source] = { before: summary(values.before), after: summary(values.after) };
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
const command = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 10000 }).trim();
console.log('RUNELLE_SINGLE_PARSE_MEASUREMENT ' + JSON.stringify({
  host: { arch: process.arch, os: command('sw_vers', ['-productVersion']), cpu: command('sysctl', ['-n', 'machdep.cpu.brand_string']),
    node: process.version, rustc: command('rustc', ['--version']) },
  commits: { before: command('git', ['rev-parse', 'HEAD'], before), after: command('git', ['rev-parse', 'HEAD']) },
  frontend: { mode: 'warm serial same-process; milliseconds per source; 3 warm-up pairs; 7 measured alternating pairs',
    sourceCount: sources.length, repetitionsPerBatch: frontendRounds, before: summary(frontend.before), after: summary(frontend.after) },
  cliBuild: { mode: 'fresh output and process, OS file caches not purged; 1 warm-up pair and 5 measured pairs per workload', results: cliBuild },
  parity: { exactRustSourceAndCheckedType: sources.length, checkedBuiltProgramPairs: 15 },
}));
