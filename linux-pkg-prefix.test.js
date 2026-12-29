'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

// Qualification fixture, not an installer or released bundle. This is a
// fixed superset of the qualified core closure, plus pkg and stdlib only.
const FILES = Object.freeze([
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
  'pkg/errors.js',
  'pkg/index.js',
  'pkg/lockfile.js',
  'pkg/manifest.js',
  'pkg/runner.js',
  'pkg/semver.js',
  'stdlib/codec.js',
  'stdlib/errors.js',
  'stdlib/index.js',
  'stdlib/json.js',
  'stdlib/math.js',
  'stdlib/ascii.runelle',
  'stdlib/bounds.runelle',
  'stdlib/csv.runelle',
  'stdlib/decimal.runelle',
  'stdlib/json.runelle',
  'stdlib/math.runelle',
  'stdlib/scalar.runelle',
  'stdlib/signed.runelle',
  'stdlib/utf8.runelle',
]);

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function inventory(dir, parent = '') {
  return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry => {
    const relative = parent ? parent+'/'+entry.name : entry.name;
    if (entry.isDirectory()) return inventory(path.join(dir,entry.name),relative);
    assert.ok(entry.isFile() && !entry.isSymbolicLink(),relative);
    return [relative];
  }).sort();
}

const supported = process.platform === 'linux' && process.arch === 'x64';

test(supported ? 'Linux staged pkg resolves and verifies default bundled stdlib without checkout' :
  'Linux package-prefix qualification refuses unsupported target '+process.platform+'/'+process.arch, () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'Runelle package prefix ')));
  try {
    if (!supported) {
      const app = require('./tools/linux/app');
      // The production platform guard must stop this Linux-only qualification
      // before the package prefix or executable is staged. No package/stdlib
      // compatibility is inferred for this unsupported host.
      assert.throws(() => app.target(), {message:'UnsupportedLinuxTarget'});
      const output = path.join(root,'staged package prefix','must not exist');
      assert.throws(() => app.build('program return 42',output), {message:'UnsupportedLinuxTarget'});
      assert.deepEqual(fs.readdirSync(root),[]);
      return;
    }
    const actual = path.join(root,'prefix parent');
    const alias = path.join(root,'prefix alias');
    fs.mkdirSync(actual,{mode:0o700});
    fs.symlinkSync(actual,alias);
    const originals = FILES.map(rel => {
      const source = path.join(__dirname,rel);
      assert.ok(fs.lstatSync(source).isFile(),rel);
      const bytes = fs.readFileSync(source);
      return {rel,bytes,digest:hash(bytes)};
    });
    function stage(name) {
      const dir = path.join(alias,name);
      fs.mkdirSync(dir,{mode:0o700});
      for (const {rel,bytes} of originals) {
        const dest = path.join(dir,rel);
        fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
        fs.copyFileSync(path.join(__dirname,rel),dest,fs.constants.COPYFILE_EXCL);
        assert.deepEqual(fs.readFileSync(dest),bytes,rel);
      }
      const real = fs.realpathSync(dir);
      assert.deepEqual(inventory(real),[...FILES].sort());
      return real;
    }
    function verifyStage(dir) {
      assert.deepEqual(inventory(dir),[...FILES].sort());
      for (const {rel,bytes,digest} of originals) {
        const current = fs.readFileSync(path.join(dir,rel));
        assert.equal(current.length,bytes.length,rel);
        assert.equal(hash(current),digest,rel);
      }
    }
    const prefix = stage('qualified prefix');
    const tampered = stage('negative-control prefix');
    const caller = path.join(root,'caller with spaces');
    const home = path.join(root,'isolated home');
    const temp = path.join(root,'isolated temp');
    const app = path.join(caller,'local application');
    for (const dir of [caller,home,temp,app]) fs.mkdirSync(dir,{mode:0o700});
    const manifest = {
      schemaVersion:1,name:'local-app',version:'1.0.0',offline:true,
      entry:'main.runelle',stdlib:['bounds','math'],dependencies:{},
    };
    const source = 'system access bounds.validIndex access math.clamp_int ' +
      'return if validIndex(0,1) { clamp_int(42,0,100) } else { 0 }\n';
    fs.writeFileSync(path.join(app,'runelle.pkg.json'),JSON.stringify(manifest),{flag:'wx'});
    fs.writeFileSync(path.join(app,'main.runelle'),source,{flag:'wx'});

    // No PATH inheritance, network/registry, store, NODE_PATH, or NODE_OPTIONS.
    // Node is invoked by absolute path, with only fixture/prefix read scope
    // and write permission to the app directory for explicit lock creation.
    const env = { PATH:path.dirname(process.execPath),HOME:home,TMPDIR:temp };
    function invoke(dir,args,{write=false,json=true}={}) {
      const p = spawnSync(process.execPath,[
        '--permission','--allow-fs-read='+dir,'--allow-fs-read='+app,
        ...(write ? ['--allow-fs-write='+app] : []),
        path.join(dir,'cli.js'),...(json ? ['--format=json'] : []),'pkg',...args,
      ],{cwd:caller,env,encoding:'utf8',timeout:20000});
      assert.equal(p.error,undefined);
      assert.equal(p.stderr,'',p.stdout+p.stderr);
      if (!json) { assert.equal(p.status,0,p.stdout); return p.stdout; }
      const result = JSON.parse(p.stdout);
      assert.equal(p.stdout.trim().split('\n').length,1);
      assert.equal(p.status,result.ok ? 0 : 1,p.stdout);
      return result;
    }
    const lockPath = path.join(app,'runelle.lock.json');
    // The production writer checks every ancestor for symlinks. Node's
    // narrow read allowlist deliberately omits the outside parent (e.g.
    // /tmp), so --write must fail closed here rather than widening it.
    const deniedWrite = invoke(prefix,['lock',app,'--write'],{write:true});
    assert.equal(deniedWrite.diagnostic.code,'ERR_ACCESS_DENIED',JSON.stringify(deniedWrite));
    assert.equal(fs.existsSync(lockPath),false);
    const lock = invoke(prefix,['lock',app]);
    assert.equal(lock.ok,true,JSON.stringify(lock));
    assert.equal(lock.result.wrote,false);
    const lockBytes = Buffer.from(invoke(prefix,['lock',app],{json:false}));
    // Test-owned fixture materialization, not a change to production writer.
    fs.writeFileSync(lockPath,lockBytes,{flag:'wx'});
    const digest = 'sha256:'+hash(lockBytes);
    assert.equal(lock.result.lockfileDigest,digest);
    assert.deepEqual(lock.result.lockfile.stdlib,['bounds','math'].map(name=>{
      const rel = name+'.runelle';
      const match = originals.find(x => x.rel === 'stdlib/'+rel);
      return {name,path:rel,sha256:match.digest,size:match.bytes.length};
    }));
    // No external packages or store resolution is requested or allowed.
    assert.equal(lock.result.lockfile.packages.length,1);
    assert.equal(lock.result.lockfile.packages[0].name,'local-app');
    const readOnly = invoke(prefix,['lock',app]);
    assert.equal(readOnly.ok,true,JSON.stringify(readOnly));
    assert.equal(readOnly.result.wrote,false);
    assert.equal(readOnly.result.lockfileDigest,digest);
    assert.deepEqual(readOnly.result.lockfile,lock.result.lockfile);
    assert.deepEqual(Buffer.from(invoke(prefix,['lock',app],{json:false})),lockBytes);

    const check = invoke(prefix,['check',app]);
    assert.equal(check.ok,true,JSON.stringify(check));
    assert.equal(check.result.lockfileDigest,digest);
    assert.equal(check.result.moduleCount,2);
    assert.deepEqual(check.result.checkedModules,['stdlib/bounds','stdlib/math']);
    const run = invoke(prefix,['run',app]);
    assert.equal(run.ok,true,JSON.stringify(run));
    assert.equal(run.result.value,42);
    assert.equal(run.result.lockfileDigest,digest);

    // Inert tamper control: append whitespace to only the separate staged
    // copy. The same app lock remains intact; both check/run must reject
    // the digest before evaluation and never return a partial result.
    const target = path.join(tampered,'stdlib','bounds.runelle');
    const original = fs.readFileSync(target);
    fs.appendFileSync(target,'\n');
    for (const mode of ['check','run']) {
      const bad = invoke(tampered,[mode,app]);
      assert.equal(bad.ok,false,JSON.stringify(bad));
      assert.equal(bad.diagnostic.code,'TamperedDigest',JSON.stringify(bad));
      assert.equal(bad.result,undefined);
    }
    fs.writeFileSync(target,original);
    verifyStage(tampered);
    verifyStage(prefix);
    assert.deepEqual(fs.readFileSync(lockPath),lockBytes);
    assert.equal(fs.readFileSync(path.join(app,'main.runelle'),'utf8'),source);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app,'runelle.pkg.json'),'utf8')),manifest);
    assert.deepEqual(fs.readdirSync(app).sort(),['main.runelle','runelle.lock.json','runelle.pkg.json']);
    assert.deepEqual(fs.readdirSync(home),[]);
    assert.deepEqual(fs.readdirSync(temp),[]);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
