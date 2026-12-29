'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const supported = process.platform === 'linux' && process.arch === 'x64';
const cli = path.join(__dirname, 'cli.js');

test(supported ? 'Linux x64 Rust-backed build/native CLI and exact failure boundaries' :
  'Linux x64 builder refuses unsupported host '+process.platform+'/'+process.arch+' before producing output', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'Runelle Linux CLI ')));
  try {
    if (!supported) {
      const app = require('./tools/linux/app');
      const absent = path.join(dir,'must not exist');
      // Exercise the real target gate on the actual host, not a mock or a skip.
      assert.throws(() => app.target(), {message:'UnsupportedLinuxTarget'});
      assert.throws(() => app.build('program return 42',absent), {message:'UnsupportedLinuxTarget'});
      assert.throws(() => app.native('program return 42'), {message:'UnsupportedLinuxTarget'});
      assert.deepEqual(fs.readdirSync(dir),[]);
      return;
    }
    const alias = path.join(dir, 'temp alias');
    fs.mkdirSync(path.join(dir, 'temp actual'));
    fs.symlinkSync(path.join(dir, 'temp actual'), alias);
    const env = { ...process.env, TMPDIR:alias };
    const invoke = (args, overrides = {}) => spawnSync(process.execPath, [cli, ...args],
      { cwd:dir, env:{ ...env, ...overrides }, encoding:'utf8', timeout:150000 });
    const input = 'source with spaces.runelle';
    const write = source => fs.writeFileSync(path.join(dir, input), source);
    function json(args, overrides = {}) {
      const p = invoke(['--format=json', ...args], overrides);
      assert.equal(p.error, undefined);
      assert.equal(p.stderr, '', p.stdout + p.stderr);
      const out = JSON.parse(p.stdout);
      assert.equal(p.stdout.trim().split('\n').length, 1);
      assert.equal(p.status, out.ok ? 0 : 1, p.stdout);
      return out;
    }
    function fail(args, code, overrides = {}) {
      const out = json(args, overrides);
      assert.equal(out.ok, false, JSON.stringify(out));
      assert.equal(out.diagnostic.code, code, JSON.stringify(out));
      return out;
    }
    const rustc = process.env.RUNELLE_RUSTC && process.env.RUNELLE_RUSTC !== 'rustc'
      ? process.env.RUNELLE_RUSTC
      : (process.env.PATH || '').split(path.delimiter).filter(p => path.isAbsolute(p))
        .map(p => path.join(p,'rustc')).find(p => {
          try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
        });
    assert.ok(rustc && path.isAbsolute(rustc), 'Linux qualification requires a preinstalled native rustc');
    const exe = 'new output with spaces';
    const outPath = path.join(dir,exe);
    const explicit = { RUNELLE_RUSTC:rustc };
    const intSource = 'system art f(x:Int)->Int { return add(x,2) } return f(40)';
    write(intSource);
    const built = json(['build',input,exe],explicit);
    assert.deepEqual(built,{schemaVersion:'1.0',command:'build',ok:true,exitCode:0,result:exe});
    const bytes = fs.readFileSync(outPath);
    assert.deepEqual([...bytes.subarray(0,7)], [127,69,76,70,2,1,1]);
    assert.equal(bytes.readUInt16LE(18),62);
    const p = spawnSync(outPath, [], { cwd:dir, encoding:'utf8', env:{ PATH:'/usr/bin:/bin' }, timeout:10000 });
    assert.equal(p.status,0,p.stderr);
    assert.equal(p.stdout,'42\n');
    assert.equal(p.stderr,'');
    assert.equal(fs.readFileSync(path.join(dir,input),'utf8'),intSource);
    fail(['build',input,exe],'EEXIST',explicit);
    assert.deepEqual(fs.readFileSync(outPath), bytes);
    fs.symlinkSync(outPath, path.join(dir,'linked output'));
    fail(['build',input,'linked output'],'EEXIST',explicit);
    assert.deepEqual(fs.readFileSync(outPath), bytes);
    assert.equal(fs.readlinkSync(path.join(dir,'linked output')),outPath);

    for (const [source, value] of [
      ['program return if true { eq(1,1) } else { eq(div(1,0),0) }',true],
      ['program return -2147483648',-2147483648],
    ]) {
      write(source);
      const ordinary = json(['run',input]);
      const native = json(['native',input],explicit);
      assert.equal(ordinary.result,value);
      assert.equal(native.result,value);
    }
    const falseSource = 'system return false';
    write(falseSource);
    const defaultCompiler = invoke(['native',input], { RUNELLE_RUSTC:'rustc', PATH:'relative-entry::' + env.PATH });
    assert.equal(defaultCompiler.status,0,defaultCompiler.stderr);
    assert.equal(defaultCompiler.stdout,'false\n');
    assert.equal(defaultCompiler.stderr,'');
    for (const [source, fault] of [
      ['program return add(2147483647,1)','Overflow'],
      ['program return add(div(1,0),add(2147483647,1))','Division'],
      ['program fn step(x:Int,i:Int)->Int { return x } return repeat(10000,1,step)','Limit'],
    ]) {
      write(source);
      assert.equal(json(['run',input]).diagnostic.code,fault);
      fail(['native',input],fault,explicit);
    }

    const badCompiler = { RUNELLE_RUSTC:path.join(dir,'missing compiler') };
    write('program input Bytes return byte(input(),0)');
    fail(['build',input,'bad output'],'UnsupportedBytes',badCompiler);
    write('program struct P(x:Int) return P(3).x');
    fail(['native',input],'UnsupportedData',badCompiler);
    write('program return 0');
    fail(['build',input,'bad output'],'RustCompilerUnavailable',badCompiler);
    fail(['build',input,'bad output'],'RustCompilerPath',{ RUNELLE_RUSTC:'relative/rustc' });
    fail(['native',input,'unexpected input'],'Usage',explicit);
    fail(['build',input],'Usage',explicit);

    // Inert test helpers exercise tool discovery and failure capture only;
    // they never emit executable artifacts or perform host effects.
    const fake = path.join(dir,'wrong host compiler');
    fs.writeFileSync(fake, '#!' + process.execPath + '\n' +
      "if (process.argv[2] !== '-vV' || process.env.RUSTUP_AUTO_INSTALL !== '0') process.exit(99); console.log('host: aarch64-unknown-linux-gnu');\n",
      { mode:0o700 });
    fail(['build',input,'bad output'],'RustCompilerHost',{ RUNELLE_RUSTC:fake });
    const broken = path.join(dir,'broken compiler');
    fs.writeFileSync(broken, '#!' + process.execPath + '\n' +
      "if (process.argv[2] === '-vV') console.log('host: x86_64-unknown-linux-gnu');\n" +
      "else { console.error('compiler detail not for JSON stdout'); process.exit(2); }\n",
      { mode:0o700 });
    fail(['build',input,'bad output'],'RustCompilerFailed',{ RUNELLE_RUSTC:broken });
    assert.equal(fs.existsSync(path.join(dir,'bad output')),false);
    assert.ok(!fs.readdirSync(dir).some(x => x.startsWith('.runelle-')));
    assert.deepEqual(fs.readdirSync(alias),[]);
  } finally {
    fs.rmSync(dir, { recursive:true, force:true });
  }
});
