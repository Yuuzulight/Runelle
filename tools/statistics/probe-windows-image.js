'use strict';

// Explicit build-host qualification. A linker that produces different
// whole-file bytes must fail the pin, even if .text alone is identical.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { texts } = require('../../compiler/experimental/form-win64-text');
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('UnsupportedTarget');
const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'Runelle PE probe '));
try {
  const dest = path.join(tmp,'fresh prefix');
  const cwd = path.join(tmp,'user work');
  fs.mkdirSync(cwd);
  // Audit every JS child_process launch in the relocated route. No SDK,
  // assembler, linker or other executable may be requested by the CLI.
  const audit = path.join(tmp,'audit.cjs');
  const log = path.join(tmp,'launches.txt');
  fs.writeFileSync(audit,`
    const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
    const exec = cp.execFileSync;
    for (const key of ['exec','execFile','execSync','spawn','spawnSync','fork'])
      cp[key] = () => { throw Error('Unexpected child process'); };
    cp.execFileSync = (file,args,opts)=>{
      if (file !== path.join(opts.cwd,'app.exe') || args.length ||
          require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== '942e8daf41dacd97fbefb371c7d65b2124fe56386ec97884910d3ccbe220f183')
        throw Error('Unverified launch');
      fs.appendFileSync(path.join(__dirname,'launches.txt'),'1');
      return exec(file,args,opts);
    };
  `);
  const invoke = (args,status=0,env={})=>{
    const audited = args[0] === cli;
    const p = spawnSync(process.execPath,audited ? ['--require',audit,...args] : args,{
      encoding:'utf8',cwd,timeout:60000,env:{PATH:cwd,TEMP:tmp,TMP:tmp,SystemRoot:process.env.SystemRoot,WINDIR:process.env.SystemRoot,...env}
    });
    if (p.error) throw p.error;
    assert.equal(p.status,status,p.stderr+p.stdout);
    return p;
  };
  let cli;
  const stage = path.join(__dirname,'stage.js');
  const build = [stage,'--windows-image',dest];
  assert.equal(invoke([...build,'extra'],1).stderr.startsWith('Usage:'),true);
  assert.equal(invoke(build,1,{RUNELLE_LINK:'disabled'}).stderr,'UnsupportedToolchainOverride\n');
  assert(!fs.existsSync(dest));
  assert.equal(invoke(build).stdout,'Verified 34 statistics files for win32 x64\n');
  const moved = path.join(tmp,'relocated copy');
  fs.renameSync(dest,moved);
  cli = path.join(moved,'cli.js');
  const entry = path.join(moved,'examples/statistics/digits.runelle');
  const libs = ['ascii','bounds'].map(n=>path.join(moved,'stdlib',n+'.runelle'));
  const input = path.join(cwd,'data file.bin');
  const args = [entry,'--input',input,...libs];
  const shared = 'experimental-statistics';
  const image = path.join(moved,'compiler/experimental/statistics-windows.bin');
  function diagnose(env={}) {
    const p = invoke(['--permission','--allow-fs-read=*',cli,'doctor','--format=json'],0,env);
    const rows = JSON.parse(p.stdout).result.profiles;
    const stats = rows.find(row=>row.id==='statistics');
    assert.equal(stats.layout,'prelinked');
    assert(!/GNU binutils|MSVC|Windows SDK/.test(stats.requirements.join(' ')));
    assert.equal(rows.find(row=>row.id==='formatter').status,'missing-files');
    return stats;
  }
  assert.equal(diagnose().status,'files-present');
  assert.deepEqual(diagnose().checks,{});
  assert.equal(diagnose({RUNELLE_LINK:'disabled'}).status,'invalid-configuration');
  const bytes = fs.readFileSync(image);
  assert(bytes.length >= 512 && bytes.length <= 65536);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '942e8daf41dacd97fbefb371c7d65b2124fe56386ec97884910d3ccbe220f183');
  console.log('Verified full PE length',bytes.length);
  const fixtures = texts.filter(f=>!f.values).concat({
    input:fs.readFileSync(path.join(moved,'examples/statistics/sample.txt')),
    value:'bytes=10 digits=4 digitSum=12'
  });
  assert.equal(fixtures.length,16);
  for(const f of fixtures){
    fs.writeFileSync(input,f.input);
    const reference = invoke([cli,'run-modules',...args]);
    assert.equal(reference.stdout,f.value+'\n');
    const native = invoke([cli,shared,...args]);
    assert.equal(native.stderr,'');
    assert.equal(native.stdout,reference.stdout);
    console.log('Offline native parity',f.value);
  }
  const mode = 'experimental-win64-statistics';
  assert.deepEqual(JSON.parse(invoke([cli,mode,...args,'--format=json']).stdout),{
    schemaVersion:'1.0',command:mode,ok:true,exitCode:0,result:fixtures.at(-1).value
  });

  // Negative cases cannot spawn anything, even on an accidental regression.
  function refuse(code,params=args,command=shared,env={}) {
    const p = invoke(['--permission','--allow-fs-read=*',cli,'--format=json',command,...params],1,env);
    const d = JSON.parse(p.stdout);
    assert.equal(d.command,command);
    assert.equal(d.ok,false);
    assert.equal(d.diagnostic.code,code,p.stdout+p.stderr);
  }
  refuse('UnsupportedTarget',args,'experimental-linux-x64-statistics');
  refuse('UnsupportedToolchainOverride',args,shared,{RUNELLE_KERNEL32:'disabled'});
  refuse('UnsupportedStatisticsSource',[entry,'--input',input,...libs.slice().reverse()]);
  refuse('Usage',[...args,'--image',image]);
  fs.writeFileSync(input,Buffer.alloc(257));
  refuse('InputLimit');
  fs.writeFileSync(input,fixtures.at(-1).input);
  for(const index of [0,60,Math.floor(bytes.length/2),bytes.length-1]){
    const changed = Buffer.from(bytes);
    changed[index] ^= 1;
    fs.writeFileSync(image,changed);
    refuse('NativeVerification');
  }
  fs.writeFileSync(image,bytes.subarray(1));
  refuse('NativeVerification');
  fs.writeFileSync(image,Buffer.concat([bytes,Buffer.alloc(1)]));
  refuse('NativeVerification');
  fs.unlinkSync(image);
  assert.equal(diagnose().status,'missing-files');
  refuse('NativeVerification');
  fs.writeFileSync(image,Buffer.alloc(bytes.length,65));
  refuse('NativeVerification');
  assert.equal(invoke([cli,'run-modules',...args]).stdout,fixtures.at(-1).value+'\n');
  assert.equal(fs.readFileSync(log,'ascii'),'1'.repeat(17));
  console.log('Passed refusals and 17 audited fixed-image launches');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
