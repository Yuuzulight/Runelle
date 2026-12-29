'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

// Qualification fixture only. A package builder or installer must not
// silently inherit this list or advertise untested checkout-only commands.
const CORE_FILES = Object.freeze([
  'cli.js',
  'compiler/pure.js',
  'runelle/check.js',
  'runelle/index.js',
  'runelle/modules.js',
  'runelle/pure.js',
  'runelle/replay.js',
  'runelle/scalar-modules.js',
  'runelle/result.js',
  'runelle/strings.js',
  'runelle/verify.js',
  'tools/linux/app.js',
]);

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const supported = process.platform === 'linux' && process.arch === 'x64';

function inventory(dir, name = '') {
  return fs.readdirSync(dir, { withFileTypes:true }).flatMap(entry => {
    const rel = name ? name + '/' + entry.name : entry.name;
    if (entry.isDirectory()) return inventory(path.join(dir,entry.name),rel);
    assert.ok(entry.isFile() && !entry.isSymbolicLink(), 'unexpected staged file type: ' + rel);
    return [rel];
  }).sort();
}

test(supported ? 'Linux staged core source closure works outside checkout without optional tooling' :
  'Staged Linux core refuses native output on '+process.platform+'/'+process.arch, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'Runelle core prefix ')));
  try {
    const actual = path.join(root,'canonical parent');
    const alias = path.join(root,'parent alias');
    fs.mkdirSync(actual, { mode:0o700 });
    if (supported) fs.symlinkSync(actual,alias);
    // The positive Linux qualification keeps its symlink-alias test. Other
    // hosts stage the exact same core bytes without needing symlink privileges.
    const prefix = path.join(supported ? alias : actual,'staged prefix with spaces');
    fs.mkdirSync(prefix, { mode:0o700 });
    const pinned = CORE_FILES.map(rel => {
      const source = path.join(__dirname,rel);
      assert.ok(fs.lstatSync(source).isFile(), rel);
      const bytes = fs.readFileSync(source);
      const dest = path.join(prefix,rel);
      fs.mkdirSync(path.dirname(dest), { recursive:true, mode:0o700 });
      fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);
      assert.deepEqual(fs.readFileSync(dest),bytes,rel);
      return {rel,sha:hash(bytes),length:bytes.length};
    });
    const canonical = fs.realpathSync(prefix);
    assert.deepEqual(inventory(canonical), [...CORE_FILES].sort());
    if (!supported) {
      // Import the copied module, not the checkout; the actual OS/arch must
      // reject the Linux-only backend even if its source is staged.
      const staged = require(path.join(canonical,'tools/linux/app.js'));
      const caller = path.join(root,'unsupported caller with spaces');
      fs.mkdirSync(caller,{mode:0o700});
      assert.throws(() => staged.target(), {message:'UnsupportedLinuxTarget'});
      assert.throws(() => staged.build('program return 42',path.join(caller,'must not exist')),
        {message:'UnsupportedLinuxTarget'});
      assert.throws(() => staged.native('program return 42'), {message:'UnsupportedLinuxTarget'});
      assert.deepEqual(fs.readdirSync(caller),[]);
      assert.deepEqual(inventory(canonical), [...CORE_FILES].sort());
      for (const {rel,sha,length} of pinned) {
        const bytes = fs.readFileSync(path.join(canonical,rel));
        assert.equal(bytes.length,length,rel);
        assert.equal(hash(bytes),sha,rel);
      }
      return;
    }

    // A separate caller directory contains only synthetic inputs/outputs.
    // Use a defined environment (no NODE_PATH/NODE_OPTIONS, tokens, aliases
    // or inherited app/CLI state). The installed rustup home is used only
    // to discover the user's already installed compiler, never copied.
    const caller = path.join(root,'external caller with spaces');
    const tmp = path.join(root,'native temporary directory');
    const home = path.join(root,'isolated home');
    for (const d of [caller,tmp,home]) fs.mkdirSync(d,{mode:0o700});
    const tmpAlias = path.join(root,'native temp alias');
    fs.symlinkSync(tmp,tmpAlias);
    const env = {
      PATH:[path.dirname(process.execPath),...(process.env.PATH || '').split(path.delimiter)
        .filter(v => path.isAbsolute(v))].join(path.delimiter),
      HOME:home,
      TMPDIR:tmpAlias,
      RUSTUP_AUTO_INSTALL:'0',
      RUSTUP_HOME:process.env.RUSTUP_HOME || path.join(os.homedir(),'.rustup'),
      ...(process.env.RUNELLE_RUSTC !== undefined ? { RUNELLE_RUSTC:process.env.RUNELLE_RUSTC } : {}),
      ...(process.env.RUSTUP_TOOLCHAIN !== undefined ? { RUSTUP_TOOLCHAIN:process.env.RUSTUP_TOOLCHAIN } : {}),
    };
    function file(name, source) {
      const dest = path.join(caller,name);
      fs.writeFileSync(dest,source,{flag:'wx'});
      return dest;
    }
    function invoke(args, { restricted = false, extraEnv = {} } = {}) {
      // Interpreter operations have no read access to the original checkout.
      // Actual compilation intentionally invokes the trusted installed
      // toolchain; its test environment remains allowlisted.
      const opts = restricted ? ['--permission','--allow-fs-read='+canonical,
        '--allow-fs-read='+caller] : [];
      const p = spawnSync(process.execPath,[...opts,path.join(canonical,'cli.js'),...args],
        { cwd:caller,env:{...env,...extraEnv},encoding:'utf8',timeout:150000 });
      assert.equal(p.error,undefined);
      return p;
    }
    function plain(args, expected, restricted = true) {
      const p = invoke(args,{restricted});
      assert.equal(p.status,0,p.stderr);
      assert.equal(p.stderr,'');
      assert.equal(p.stdout,expected+'\n');
      return p;
    }
    function json(args, opts = {}) {
      const p = invoke(['--format=json',...args],opts);
      assert.equal(p.stderr,'',p.stdout+p.stderr);
      const result = JSON.parse(p.stdout);
      assert.equal(p.stdout.trim().split('\n').length,1);
      assert.equal(p.status,result.ok ? 0 : 1,p.stdout);
      return result;
    }
    const scalar = file('scalar.runelle','system return add(40,2)');
    plain(['inspect','scalar.runelle'],'OK');
    plain(['invoke','scalar.runelle'],'42');

    file('host.runelle',fs.readFileSync(path.join(__dirname,'example.runelle')));
    plain(['check','host.runelle'],'OK');
    plain(['run','host.runelle'],'Hello, Runelle!');
    file('math.runelle','module math export fn twice(x:Int)->Int { return add(x,x) }');
    file('entry.runelle','system access math.twice return twice(21)');
    plain(['check-modules','entry.runelle','math.runelle'],'OK');
    plain(['run-modules','entry.runelle','math.runelle'],'42');
    file('contract.runelle','program fn f(x:Int)->Int ensures eq(result,1) { return if true { 1 } else { div(1,0) } } return f(4)');
    const proof = json(['verify','contract.runelle'],{restricted:true});
    assert.equal(proof.ok,true,JSON.stringify(proof));
    assert.equal(proof.result[0].status,'proved');
    file('proof.json',JSON.stringify(proof.result));
    const replay = json(['replay','contract.runelle','proof.json'],{restricted:true});
    assert.equal(replay.ok,true,JSON.stringify(replay));
    assert.equal(replay.result[0].status,'proved');

    const resultSource = 'system form P(x:Int) return generate P(42)';
    const detached = spawnSync(process.execPath,['--permission','--allow-fs-read='+canonical,
      '-e','const {runResult}=require(process.argv[1]);const r=runResult(process.argv[2],undefined,"P");' +
      'if(!Object.isFrozen(r)||Object.getPrototypeOf(r)!==null)process.exit(1);console.log(JSON.stringify(r))',
      path.join(canonical,'runelle/pure.js'),resultSource], {cwd:caller,env,encoding:'utf8',timeout:15000});
    assert.equal(detached.status,0,detached.stderr);
    assert.equal(detached.stdout,'{"x":42}\n');
    assert.equal(detached.stderr,'');

    const bool = file('bool.runelle','system return if false { eq(div(1,0),0) } else { true }');
    assert.equal(json(['native','bool.runelle']).result,true);
    const name = 'actual ELF output';
    const dest = path.join(caller,name);
    const build = json(['build','scalar.runelle',name]);
    assert.equal(build.result,name);
    const bytes = fs.readFileSync(dest);
    assert.deepEqual([...bytes.subarray(0,7)],[127,69,76,70,2,1,1]);
    assert.equal(bytes.readUInt16LE(18),62);
    const binary = spawnSync(dest,[],{cwd:caller,env:{PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:10000});
    assert.equal(binary.status,0,binary.stderr);
    assert.equal(binary.stdout,'42\n');
    assert.equal(binary.stderr,'');
    const exists = json(['build','scalar.runelle',name]);
    assert.equal(exists.diagnostic.code,'EEXIST');
    assert.deepEqual(fs.readFileSync(dest),bytes);
    const fault = file('fault.runelle','program return add(div(1,0),add(2147483647,1))');
    assert.equal(json(['native','fault.runelle']).diagnostic.code,'Division');
    const wrong = file('wrong compiler','#!'+process.execPath+
      '\nif(process.argv[2]!==\'-vV\'||process.env.RUSTUP_AUTO_INSTALL!==\'0\')process.exit(9);console.log(\'host: aarch64-unknown-linux-gnu\')\n');
    fs.chmodSync(wrong,0o700);
    assert.equal(json(['build','scalar.runelle','bad output'],{extraEnv:{RUNELLE_RUSTC:wrong}}).diagnostic.code,'RustCompilerHost');
    assert.ok(!fs.existsSync(path.join(caller,'bad output')));
    assert.ok(!fs.readdirSync(caller).some(x => x.startsWith('.runelle-')));
    assert.deepEqual(fs.readdirSync(tmp),[]);
    assert.deepEqual(fs.readdirSync(home),[]);
    assert.equal(fs.readFileSync(scalar,'utf8'),'system return add(40,2)');
    assert.equal(fs.readFileSync(bool,'utf8'),'system return if false { eq(div(1,0),0) } else { true }');
    assert.equal(fs.readFileSync(fault,'utf8'),'program return add(div(1,0),add(2147483647,1))');
    assert.deepEqual(inventory(canonical),[...CORE_FILES].sort());
    for (const {rel,sha,length} of pinned) {
      const current = fs.readFileSync(path.join(canonical,rel));
      assert.equal(current.length,length,rel);
      assert.equal(hash(current),sha,rel);
    }
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
