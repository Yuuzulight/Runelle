'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { emitPure } = require('../../../compiler/pure');

function compileScalarWasm(sourcePath, outputPath, env = process.env) {
  const source = fs.readFileSync(sourcePath, 'utf8');
  const rust = emitPure(source);
  const absOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-wasm-build-'));
  try {
    fs.writeFileSync(path.join(dir, 'pure.rs'), rust, 'utf8');
    execFileSync(
      'rustc',
      [
        '--edition=2021',
        '-Dwarnings',
        '-Ccodegen-units=1',
        '--target=wasm32-unknown-unknown',
        '--crate-type=cdylib',
        '-Clink-arg=--threads=1',
        '-Cpanic=abort',
        'pure.rs',
        '-o',
        absOut,
      ],
      { cwd: dir, env, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] }
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) {
    console.error('Usage: node build-wasm.js SOURCE.runelle OUTPUT.wasm');
    process.exit(1);
  }
  try {
    compileScalarWasm(src, out, process.env);
  } catch (err) {
    console.error(err.detail?.code || err.stderr?.toString() || err.message);
    process.exit(1);
  }
}

module.exports = { compileScalarWasm };
