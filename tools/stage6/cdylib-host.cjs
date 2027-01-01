'use strict';

// Test driver only. The shipping CLI generates all objects, shims and headers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {bootstrapRc6, makePoisonEnv, extractTextSection} = require('../ci/stage6-cross-verify');
const pair = require('./cdylib-pair.cjs');
const targets = {
  'x64-elf': ['linux', 'x64', 'so'],
  'arm64-elf': ['linux', 'arm64', 'so'],
  'arm64-macho': ['darwin', 'arm64', 'dylib'],
  'win64-coff': ['win32', 'x64', 'dll'],
};
const [mode, root, target] = process.argv.slice(2);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rn6-cdylib-'));
function run(file, args, env) {
  return execFileSync(file, args, {cwd:tmp,env,timeout:60000,windowsHide:true,encoding:'utf8'});
}
function generate() {
  assert.equal(process.platform + '-' + process.arch, 'linux-x64');
  const env = {PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:tmp};
  const {rc6Exe,rt6Obj,rc6FixedPointSha256} = bootstrapRc6(tmp, env, makePoisonEnv(tmp));
  console.log('verified compiler fixed point',rc6FixedPointSha256);
  run(rc6Exe,[path.join(__dirname,'runelle2-cli.runelle'),'-o','cli.o'],env);
  run('cc',['-no-pie','cli.o',rt6Obj,'-Wl,-z,noexecstack','-o','runelle2'],env);
  const cli = path.join(tmp,'runelle2');
  const buildEnv = {...env,RUNELLE_RC6:rc6Exe,RUNELLE_CC:'/bin/false'};
  const records = path.join(__dirname,'cdylib-records.cjs');
  const schema = path.join(__dirname,'cdylib-records.json');
  const fixture = path.join(__dirname,'cdylib-case.runelle');
  const objects = {}, pairObjects = {};
  let header, pairHeader;
  for (const [name,[,,ext]] of Object.entries(targets)) {
    const dir = path.resolve(root,name);
    const dest = path.join(dir,'sample.'+ext);
    const obj = dest + (ext === 'dll' ? '.obj' : '.o');
    fs.mkdirSync(dir,{recursive:true});
    const args = ['build',fixture,'--target',name,'--emit-cdylib',dest,'--stage-link'];
    run(cli,args,buildEnv);
    assert(!fs.existsSync(dest),'staging must never claim a linked binary');
    const h = fs.readFileSync(path.join(dir,'sample.h'),'utf8');
    run(process.execPath,[records,schema,path.join(dir,'sample.h'),path.join(dir,'records')],env);
    header ??= h;
    assert.equal(h,header);
    assert.match(h,/int32_t rn6_answer\(int64_t \*out\)/);
    assert.doesNotMatch(h,/r6i_|rn6_inner|rn6_checked/);
    const data = objects[name] = fs.readFileSync(obj);
    assert(data.includes(Buffer.from('r6i_answer\0')));
    const pairApi = pair.generate(run,cli,buildEnv,dir,name,ext);
    pairHeader ??= pairApi;
    assert.equal(pairApi,pairHeader);
    const pairData = pairObjects[name] = fs.readFileSync(
      path.join(dir,'pairdemo.'+ext+(ext === 'dll' ? '.obj' : '.o')));
    assert(pairData.includes(Buffer.from('r6i_combine\0')));
    assert(pairData.includes(Buffer.from('c_pair\0')));
    for (const obj of [data,pairData]) {
      if (name === 'win64-coff') assert.equal(obj.readUInt16LE(0),0x8664);
      else if (name === 'arm64-macho') {
        assert.equal(obj.readUInt32LE(0),0xfeedfacf);
        assert.equal(obj.readUInt32LE(4),0x0100000c);
      } else assert.equal(obj.readUInt16LE(18),name === 'arm64-elf' ? 183 : 62);
    }
    console.log(name, data.length, 'scalar object bytes,', pairData.length, 'pair object bytes');
  }
  for (const family of [objects,pairObjects]) {
    assert.deepEqual(extractTextSection('arm64-elf',family['arm64-elf']),
      extractTextSection('arm64-macho',family['arm64-macho']));
  }
}
function verify() {
  assert(Object.hasOwn(targets,target),'unknown target');
  const [platform,arch,ext] = targets[target];
  assert.deepEqual([process.platform,process.arch],[platform,arch],'native host required');
  const lib = 'sample.'+ext;
  const obj = lib+(platform === 'win32' ? '.obj' : '.o');
  for (const name of ['sample.h',lib+'.c',obj])
    fs.copyFileSync(path.join(root,target,name),path.join(tmp,name));
  for (const name of ['rn6_records.h','rn6_records.c'])
    fs.copyFileSync(path.join(root,target,'records',name),path.join(tmp,name));
  fs.copyFileSync(path.join(__dirname,'cdylib-call.c'),path.join(tmp,'call.c'));
  if (platform === 'win32') {
    const flags = ['/nologo','/std:c11','/O2','/W3','/MD'];
    run('cl.exe',[...flags,'/c','rn6_records.c']);
    run('cl.exe',[...flags,'/LD',lib+'.c','/Fobridge.obj','rn6_records.obj',obj,'/Fe'+lib,'/link','/INCREMENTAL:NO','/IMPLIB:sample.lib']);
    run('cl.exe',[...flags,'call.c','sample.lib','/Fecall.exe']);
    const exports = run('dumpbin.exe',['/exports',lib]);
    assert.match(exports,/\brn6_answer\b/);
    assert.doesNotMatch(exports,/\br6i_|\br6_abort\b/);
  } else {
    const apple = platform === 'darwin';
    const flags = ['-std=c11','-O2','-Wall','-Wextra','-Werror'];
    const link = apple ? ['-dynamiclib','-Wl,-install_name,@loader_path/'+lib] :
      ['-shared','-Wl,-z,defs,-z,noexecstack,-z,text,-z,relro,-z,now'];
    run('cc',[...flags,'-fPIC',...link,lib+'.c','rn6_records.c',obj,'-o',lib]);
    run('cc',[...flags,'call.c','./'+lib,'-pthread',...(apple?[]:['-ldl']),'-o','call']);
    const exports = run('nm',apple?['-gU',lib]:['-D','--defined-only',lib]);
    assert.match(exports,/\b_?rn6_answer\b/);
    assert.doesNotMatch(exports,/\b_?r6i_|\b_?r6_abort\b/);
  }
  const result = run(path.join(tmp,platform === 'win32' ? 'call.exe' : 'call'),[]).trim();
  assert.equal(result,'cdylib native call OK');
  console.log(target,result);
  pair.verify(run,path.join(root,target),tmp,ext);
}
try {
  if (mode === 'generate' && root && !target) generate();
  else if (mode === 'verify' && root && target) verify();
  else throw new Error('expected generate <dir> or verify <dir> <target>');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true});
}
