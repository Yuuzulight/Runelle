'use strict';

// Test-only. Native packaging is private and limited to the pinned compiler,
// parser and emitter. No fixture can select a file, executable or blob.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join,dirname } = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { decode } = require('./hosted');
const boot = join(__dirname,'../../../bootstrap');
const darwin = join(boot,'darwin');
const arm = join(darwin,'arm64');
const win = process.platform === 'win32';
const apple = process.platform === 'darwin' && process.arch === 'arm64';

function pin(bytes,hash) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes;
}
function read(file,hash) {
  return pin(fs.readFileSync(file),hash);
}
function run(cmd,args,input,status=0) {
  const result = spawnSync(cmd,args,{input,timeout:15000,maxBuffer:262144,windowsHide:true});
  if (result.error) throw result.error;
  assert.equal(result.status,status,cmd+' '+result.signal+' '+result.stderr.toString());
  return result.stdout;
}

function qualify({ seedBytes,compilerBytes,parserBytes,emitterBytes,fixtures,rejected,invalid }) {
  const src = read(join(boot,'compiler.runelle'),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  const parser = read(join(__dirname,'parse.runelle'),'bc8d39e5cc54ee0e187f86dff61c14dc4f40c669e1b0bf25ade0241c278ca1c5');
  const emitter = read(join(__dirname,'root.runelle'),'3fc55aef8e4d860d77049cea382d310f6f7c98e37489a457acccfaa0b7959b4b');
  pin(seedBytes,'71d20ab511d44749d0b9cae9da51e0b544ec43b92b251fd05ee6184f4b0926a5');
  pin(compilerBytes,'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  pin(parserBytes,'a8ac191da3aa5664939fc1426286643952110077b1e549cc828b11a9ca76ab1c');
  pin(emitterBytes,'652ea90a946963124f72141f7d48e57590cbdb6ae66a0e9f11c97891205d9bf6');

  // Cross-compile the same three inputs through the ARM compiler source
  // interpreted in the checked x64 host. These A64 bytes are comparison data.
  const armSrc = read(join(arm,'compiler.runelle'),'b72bc98600146b48f9233185bb14eda6357dee62c521f798a21237756f14ea6f');
  const cross = decode(seedBytes,false)(armSrc);
  assert.equal(cross.status,0);
  const armCompiler = decode(cross.bytes,true);
  function crossCheck(source,hash) {
    const result = armCompiler(source);
    assert.equal(result.status,0);
    return pin(result.bytes,hash);
  }
  const armStage = crossCheck(armSrc,'746ce49503a888a16d87076dec3a5bda5e0081100ae9aaeff7b641b43fdfdfb0');
  const armParser = crossCheck(parser,'acfe6fe1e8b218f4a991c0bbf940ad8baf6ff3b473ef95326524b5a325be413e');
  const armEmitter = crossCheck(emitter,'e92618f14fcbbd27613cb4dd56b3d98f7ce20a5bb0999f60551aadce189bc7e0');
  console.log('Pinned x64 stages and cross-checked A64 compiler, parser and emitter');

  function compare(stages,expected,pack) {
    const programs = [parser,emitter].map((source,i) => {
      const outputs = stages.map(exe => run(exe,[],source));
      for (const bytes of outputs) assert.deepEqual(bytes,expected[i]);
      return pack(outputs[2],i ? 'emit' : 'parse');
    });
    const [frontend,backend] = programs;
    for (const row of fixtures) {
      const [source,,root,object,prefix] = row;
      const tree = run(frontend,[],Buffer.from(source));
      assert.deepEqual(tree,prefix);
      const nativeObject = run(backend,[],tree);
      assert.deepEqual(nativeObject,object);
      assert.deepEqual(nativeObject.subarray(549),root);
      // On Linux --bridge, link this native compiler output after all
      // independent assembler, ELF and symbol checks in linux-x64.test.js.
      row[3] = nativeObject;
    }
    for (const source of rejected)
      assert.equal(run(frontend,[],Buffer.from(source),2).length,0);
    for (const bytes of invalid) assert.equal(run(backend,[],bytes,2).length,0);
    console.log('Native bootstrap',process.platform,process.arch,'fixed point and',
      fixtures.length,'exact objects,',rejected.length,'source and',invalid.length,'prefix rejections');
  }

  if (apple) {
    read(join(arm,'emit.js'),'c2be86ef45e99814cd61232c66602e124078e6c6ed36186c3c100d8a6142012a');
    const {runReproCheck,packageRawArm64} = require('../../../bootstrap/darwin/arm64/repro-check');
    runReproCheck({ onBuilt({workDir,stage1Path,stage2Path,stage3Path,stage2Bin,stage3Bin,report}) {
      assert.equal(report.stage0.assemblySha256,'0dc7f3b3704f538d700167cb15bf02085d0a2e22f61c8e5769820d8119a34864');
      assert.deepEqual(stage2Bin,armStage);
      assert.deepEqual(stage3Bin,armStage);
      compare([stage1Path,stage2Path,stage3Path],[armParser,armEmitter],(bytes,name) => {
        const exe = join(workDir,name);
        packageRawArm64(bytes,exe,{
          runtimeObjPath:join(workDir,'runtime.o'),entryObjPath:join(workDir,'entry.o'),
          blobObjPath:exe+'.o',relLabel:'build/'+name+'.o',
        });
        return exe;
      });
    }});
    return;
  }

  assert.equal(process.arch,'x64');
  assert(win || process.platform === 'linux');
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(),'runelle-native-stages-'));
  try {
    if (!win) {
      // Reuse the repository's x64 Darwin runtime on Linux. Adapt the C
      // symbol spellings and macro terminator for GNU as.
      const services = ['start','read','write','get','put','abort'];
      run('cc',['-O2','-c',join(darwin,'runtime.c'),'-o',join(dir,'runtime.o')]);
      const entry = read(join(darwin,'entry.S'),'b4b206120e27830afd819c5b95ff7e4976e0b7bd14264683aeb548b084b638d4');
      run('cc',['-c','-x','assembler-with-cpp','-','-D__exit=_exit',
        ...services.map(s => '-D_runelle_'+s+'=runelle_'+s),'-o',join(dir,'entry.o')],
        entry.toString().replace('.endmacro','.endm'));
    }
    function pack(bytes,name) {
      decode(bytes,name !== 'stage1');
      const exe = join(dir,name+(win ? '.exe' : ''));
      const blob = exe+'.bin';
      fs.writeFileSync(blob,bytes,{flag:'wx'});
      if (win) {
        const args = ['-NoProfile','-NonInteractive','-File',join(boot,'runtime/package.ps1'),
          '-Blob',blob,'-Out',exe];
        if (process.env.RUNELLE_LINK) args.push('-ToolDir',dirname(process.env.RUNELLE_LINK));
        run('powershell.exe',args);
      } else {
        const asm = '.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "'+name+'.bin"\n';
        const result = spawnSync('cc',['runtime.o','entry.o','-Wl,-z,noexecstack','-x','assembler','-','-o',name],
          {input:asm,cwd:dir,timeout:15000,maxBuffer:65536});
        if (result.error) throw result.error;
        assert.equal(result.status,0,result.stderr.toString());
        run('objcopy',['-O','binary','-j','.runelle',exe,exe+'.text']);
        assert.deepEqual(fs.readFileSync(exe+'.text'),bytes);
      }
      assert(fs.readFileSync(exe).includes(bytes));
      return exe;
    }
    const stages = [pack(seedBytes,'stage1')];
    for (const name of ['stage2','stage3']) {
      const bytes = run(stages.at(-1),[],src);
      assert.deepEqual(bytes,compilerBytes);
      stages.push(pack(bytes,name));
    }
    compare(stages,[parserBytes,emitterBytes],pack);
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
module.exports = { qualify };
