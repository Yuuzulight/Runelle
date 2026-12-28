'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { emitRust } = require('./aot');

function remapArgs(...pairs) {
  const seen = new Set();
  const args = [];
  for (const [from, to] of pairs) {
    for (const candidate of [from, fs.realpathSync(from)]) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      args.push('--remap-path-prefix', candidate + '=' + to);
    }
  }
  return args;
}

function compileWasm(source) {
  const generated = emitRust(source);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-wasm-'));
  const remaps = remapArgs([dir, '/runelle'], [__dirname, '/runelle/compiler']);
  function rust(...args) {
    execFileSync('rustc', ['--edition=2021', '--target=wasm32-unknown-unknown',
      '-Cpanic=abort', '-Ccodegen-units=1', '-Copt-level=1', '-Dwarnings', ...remaps, ...args],
    { cwd: dir, windowsHide: true, timeout: 30000 });
  }
  try {
    fs.writeFileSync(path.join(dir, 'job.rs'), generated);
    rust('--crate-type=rlib', 'job.rs');
    rust('--crate-type=cdylib', path.join(__dirname, 'wasm.rs'), '--extern', 'job=libjob.rlib',
      '-Clink-arg=-zstack-size=4194304', '-Clink-arg=--initial-memory=5242880',
      '-Clink-arg=--max-memory=5242880', '-Clink-arg=--threads=1', '-Cstrip=symbols',
      '-o', 'job.wasm');
    return fs.readFileSync(path.join(dir, 'job.wasm'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { compileWasm };
