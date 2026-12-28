'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { emitPure } = require('../../compiler/pure');
const { parseScalar } = require('../../runelle/pure');

function target() {
  const cpu = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
  if (process.platform !== 'darwin' || !cpu) throw new Error('Requires macOS arm64 or x64');
  return cpu + '-apple-darwin';
}

function build(source, destination) {
  const triple = target();
  const output = path.resolve(destination);
  const rust = emitPure(source);
  const bool = parseScalar(source).root.type === 'Bool';
  const compiler = process.env.RUNELLE_RUSTC || 'rustc';
  if (compiler !== 'rustc' && !path.isAbsolute(compiler))
    throw new Error('RUNELLE_RUSTC must be absolute');
  const dir = fs.mkdtempSync(path.join(path.dirname(output), '.runelle-'));
  try {
    fs.writeFileSync(path.join(dir,'scalar.rs'), rust);
    fs.writeFileSync(path.join(dir,'main.rs'), `
mod scalar;
fn main() {
    let v = scalar::execute();
    let fault = match v {
        2147483648 => "Overflow",
        2147483649 => "Division",
        2147483650 => "Limit",
        _ => { println!("{}", ${bool ? 'v != 0' : 'v'}); return; }
    };
    eprintln!("{}", fault);
    std::process::exit(1);
}
`);
    execFileSync(compiler, ['--edition=2021', '--target', triple, 'main.rs', '-o', 'app'],
      { cwd: dir, timeout: 120000, stdio: ['ignore','inherit','inherit'] });
    fs.linkSync(path.join(dir,'app'), output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function native(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'runelle-'));
  try {
    const app = path.resolve(dir,'app');
    build(source, app);
    try {
      return execFileSync(app, [], { encoding:'utf8', timeout:10000, stdio:'pipe' }).trim();
    } catch (error) {
      if (error.status === 1 && /^(Overflow|Division|Limit)$/.test(error.stderr.trim()))
        throw new Error(error.stderr.trim());
      throw error;
    }
  } finally {
    fs.rmSync(dir, { recursive:true, force:true });
  }
}

module.exports = { build, native, target };
