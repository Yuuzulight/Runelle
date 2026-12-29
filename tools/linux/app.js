'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { emitPureWithType } = require('../../compiler/pure');
const { Fault } = require('../../runelle/check');

const TARGET = 'x86_64-unknown-linux-gnu';
const MAX_BUFFER = 256 * 1024;

function target() {
  if (process.platform !== 'linux' || process.arch !== 'x64')
    throw new Error('UnsupportedLinuxTarget');
  return TARGET;
}

function compilerPath(env) {
  const override = env.RUNELLE_RUSTC;
  if (override !== undefined && override !== 'rustc' && !path.isAbsolute(override))
    throw new Error('RustCompilerPath');
  const candidates = override && override !== 'rustc' ? [override] :
    (env.PATH || '').split(path.delimiter).filter(p => path.isAbsolute(p))
      .map(p => path.join(p, 'rustc'));
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate; // Retain rustc's proxy name; resolving a rustup symlink changes it.
    } catch (error) {
      if (!['ENOENT','ENOTDIR','EACCES'].includes(error.code)) throw error;
    }
  }
  throw new Error('RustCompilerUnavailable');
}

function runCompiler(compiler, args, cwd, env, timeout) {
  const out = spawnSync(compiler, args, {
    cwd, env, timeout, killSignal:'SIGKILL', maxBuffer: MAX_BUFFER, encoding:'utf8',
    stdio:['ignore','pipe','pipe'], shell:false,
  });
  if (out.error?.code === 'ETIMEDOUT') throw new Error('RustCompilerTimeout');
  if (out.error?.code === 'ENOENT' || out.error?.code === 'EACCES')
    throw new Error('RustCompilerUnavailable');
  if (out.error || out.status !== 0 || out.signal)
    throw new Error('RustCompilerFailed');
  return out.stdout;
}

function verifyElf(file) {
  // A trusted compiler is still required. This identifies the format/target,
  // not a proof of the generated program or its safety.
  let st;
  try { st = fs.lstatSync(file); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error('NativeFormat');
    throw error;
  }
  if (!st.isFile() || st.size < 64 || !(st.mode & 0o111)) throw new Error('NativeFormat');
  const header = Buffer.alloc(64);
  const fd = fs.openSync(file, 'r');
  try {
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length ||
        !header.subarray(0, 7).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])) ||
        ![2,3].includes(header.readUInt16LE(16)) || header.readUInt16LE(18) !== 62 ||
        header.readUInt32LE(20) !== 1 || header.readUInt16LE(52) !== 64)
      throw new Error('NativeFormat');
  } finally { fs.closeSync(fd); }
}

function wrapper(rootType) {
  // Same scalar execute() i64 sentinel protocol as the existing macOS builder.
  return `
mod scalar;
fn main() {
    let v = scalar::execute();
    let fault = match v {
        2147483648 => "Overflow",
        2147483649 => "Division",
        2147483650 => "Limit",
        _ => { println!("{}", ${rootType === 'Bool' ? 'v != 0' : 'v'}); return; }
    };
    eprintln!("{}", fault);
    std::process::exit(1);
}
`;
}

function build(source, destination) {
  const triple = target();
  const { rust, rootType } = emitPureWithType(source);
  const output = path.resolve(destination);
  const compiler = compilerPath(process.env);
  // Modern rustup must not install a missing toolchain. Keep only absolute
  // PATH entries so linker discovery does not accidentally depend on cwd.
  const search = (process.env.PATH || '').split(path.delimiter).filter(p => path.isAbsolute(p));
  if (!search.length) throw new Error('RustCompilerPath');
  const env = { ...process.env, RUSTUP_AUTO_INSTALL:'0', PATH:search.join(path.delimiter) };
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(output), '.runelle-')));
  try {
    const version = runCompiler(compiler, ['-vV'], dir, env, 10000);
    if (!version.split(/\r?\n/).includes('host: ' + triple)) throw new Error('RustCompilerHost');
    fs.writeFileSync(path.join(dir,'scalar.rs'), rust, { flag:'wx' });
    fs.writeFileSync(path.join(dir,'main.rs'), wrapper(rootType), { flag:'wx' });
    runCompiler(compiler, ['--edition=2021','--target',triple,'main.rs','-o','app'], dir, env, 120000);
    const app = path.join(dir, 'app');
    verifyElf(app);
    fs.linkSync(app, output);
    return rootType;
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
}

function native(source) {
  target();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-linux-')));
  try {
    const app = path.join(dir, 'app');
    const rootType = build(source, app);
    const out = spawnSync(app, [], { cwd:dir, timeout:10000, killSignal:'SIGKILL', encoding:'utf8',
      maxBuffer:MAX_BUFFER, stdio:['ignore','pipe','pipe'], shell:false });
    if (out.error?.code === 'ETIMEDOUT') throw new Error('NativeExecutionTimeout');
    if (out.error || out.signal) throw new Error('NativeExecutionFailed');
    if (out.status === 1 && out.stdout === '' && ['Overflow\n','Division\n','Limit\n'].includes(out.stderr))
      throw new Fault(out.stderr.trim());
    if (out.status !== 0 || out.stderr !== '') throw new Error('NativeExecutionFailed');
    if (rootType === 'Bool' && ['true\n','false\n'].includes(out.stdout)) return out.stdout === 'true\n';
    if (rootType === 'Int' && /^-?(0|[1-9]\d*)\n$/.test(out.stdout)) {
      const value = Number(out.stdout.trim());
      if ((value | 0) === value && String(value) + '\n' === out.stdout) return value;
    }
    throw new Error('NativeProtocol');
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
}

module.exports = { build, native, target };
