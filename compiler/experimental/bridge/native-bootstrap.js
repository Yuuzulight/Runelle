'use strict';

// Test-only. Native packaging is private and limited to the pinned compiler,
// parser, emitter and Linux reader pass. No fixture can select a file, executable or blob.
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

function qualify({ seedBytes,compilerBytes,parserBytes,emitterBytes,fixtures,rejected,invalid,scopeRows }) {
  const src = read(join(boot,'compiler.runelle'),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  const parser = read(join(__dirname,'parse.runelle'),'a2ab97fbe19250391955f0b2c5c939930291342881c34c970181e9d7f1bebf70');
  const emitter = read(join(__dirname,'root.runelle'),'c466748b9522dccd9ae0d22071c0e9ee8262534634e43c7f67beb0a9e2d2dde9');
  pin(seedBytes,'71d20ab511d44749d0b9cae9da51e0b544ec43b92b251fd05ee6184f4b0926a5');
  pin(compilerBytes,'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  pin(parserBytes,'dc2c9675f72273d402415e70286d0d656cbe5d5d903fe940ba512e4891c6abc3');
  pin(emitterBytes,'fa638f426061b68f8c925027f75282f5937f5431413a1da877aac3b400bd911a');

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
  const armParser = crossCheck(parser,'504abbc2c72a61cd122371e655dba64836595a755aaf2f481ff8dc3e432826a3');
  const armEmitter = crossCheck(emitter,'901b831a42a62eb8beb3b39f812519a8e8ea62417c19f37ee2a805a54c406665');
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
    }
    for (const {source,tree} of scopeRows)
      assert.deepEqual(run(frontend,[],Buffer.from('\x02'+source)),tree);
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
  if (!win) {
    for (const bytes of [compilerBytes,parserBytes,emitterBytes]) decode(bytes,true);
    // Preflight only. Decode the exact guarded templates and jump targets
    // before permitting the shell to package this digest. Never interpret
    // the lowering pass or supply its binary to the native generation path.
    const lower = read(join(__dirname,'lower-reader.runelle'),'89eac0a5ad7279339c0158ca4f624e589f424ae4590d6de47f71aed6a48f9c8e');
    const oracle = decode(compilerBytes,true)(lower);
    assert.equal(oracle.status,0);
    decode(pin(oracle.bytes,'30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504'),true);
    // Fixed source composition before replay. Retain the original pass
    // byte-for-byte and share its checked site recognizers and read tail.
    const sites = read(join(__dirname,'skip-sites.inc'),'b015f1326a1313662261c6d1a138642652f855320084ceb3c08625cac5faab5b');
    const skip = Buffer.from(lower.toString().replace(/ put\(9,5\) put\(4,256\)[^]*?(?= put\(4,559\))/,sites.toString())
      .replaceAll('559','756').replaceAll('563','760').replaceAll('600','797').replaceAll('640','832'));
    const check = decode(compilerBytes,true)(pin(skip,'d712d6f1da6c10019df1047e68821c996430d21a406012089e2918d6e3fb27fa'));
    assert.equal(check.status,0);
    decode(pin(check.bytes,'35d6a4e414e732ad1a6cd77cb41ed8ddf2f3ac53504533fa6134ae8c6042ed9c'),true);
    const tokenSites = read(join(__dirname,'token-sites.inc'),'f778deffc3505be2d150b77a541f481fed9c14601f37840659e44fdd7cd8f91f');
    const tokens = Buffer.from(lower.toString().replace(/ put\(4,18\)[^]*?(?= put\(4,559\))/,tokenSites.toString())
      .replaceAll('559','2195').replaceAll('600','2236').replaceAll('640','2304'));
    const tokenCheck = decode(compilerBytes,true)(pin(tokens,'4f77cde79f42e02a190ce78c67d28bd4dd14589eaa5a7239a3e77d8b44b5fb34'));
    assert.equal(tokenCheck.status,0);
    decode(pin(tokenCheck.bytes,'4eac3ff990376f6768aa26576e1d19aecaffeba4ca46ff0bc0d7b10a16cb6ade'),true);
    const fieldSites = read(join(__dirname,'field-sites.inc'),'518ffb4caece161b237b0eaabe72fbd8865a0158e506b32fd1ab8b34e85be5bd');
    const fields = Buffer.from(tokens.toString().replace(/ put\(4,2150\)[^]*?(?= if eq\(get\(2\),2236)/,fieldSites.toString())
      .replaceAll('2195','2511').replaceAll('2199','2515').replaceAll('2236','2599').replaceAll('2304','2592'));
    const fieldCheck = decode(compilerBytes,true)(pin(fields,'4bade7c4d2654bc087a8d99b7b51687c20a02f4260ebd8d8886418b1f8ea1074'));
    assert.equal(fieldCheck.status,0);
    decode(pin(fieldCheck.bytes,'2ff5622ae457ae70e362d0b545a1dfc4defdabb343d61d84ebd84691f7e0c9d1'),true);
    const cells = read(join(__dirname,'decimal-cells.inc'),'fb2efb87779fc95d2c4352aac9e729de7745b1e6dfe6f5074d943505a02c6147');
    const decimalSites = read(join(__dirname,'decimal-sites.inc'),'21d8c8088e233b43d82c36d107842442f1dda3bc3ad5705e2dee7894f1a85d4c');
    const decimals = Buffer.from(fields.toString()
      .replaceAll('2511','2923').replaceAll('2515','2927').replaceAll('2599','3011')
      .replaceAll('2592','3008').replaceAll('2552','2964')
      .replace('art main()',cells.toString()+'art main()')
      .replace(/ put\(4,2150\)[^]*?(?= put\(4,2923\))/,decimalSites.toString()));
    const decimalCheck = decode(compilerBytes,true)(pin(decimals,'1cece546a674627c58659cc7048f7f8897da928e5184b067679c781662695d62'));
    assert.equal(decimalCheck.status,0);
    decode(pin(decimalCheck.bytes,'a2c2bfc69cc002f27bf222c51574d7f701d7e70395e7a26a729c3252139c86dc'),true);
    const outputCells = read(join(__dirname,'number-cells.inc'),'6ab0f43902cda992a21b4cae9c75776124033903f76238a5d97a4024eae157ef');
    const outputSites = read(join(__dirname,'number-sites.inc'),'5442454b4aa91fe52bbe8c7108141cd7a5ae64f6face88f89ca0980caee296f8');
    const numbers = Buffer.from(decimals.toString()
      .replaceAll('2923','3631').replaceAll('2927','3635').replaceAll('3011','3792')
      .replaceAll('3008','3712').replaceAll('2964','3672')
      .replace('art main()',outputCells.toString()+'art main()')
      .replace(/ put\(4,2156\)[^]*?(?= put\(4,3631\))/,outputSites.toString())
      .replace(' if eq(get(2),3792)',' buffer()\n if eq(get(2),3792)'));
    const numberCheck = decode(compilerBytes,true)(pin(numbers,'b295d02bd6eb32f7114bf8229db2913982bcddaf425ef27d05560c5267aa8905'));
    assert.equal(numberCheck.status,0);
    decode(pin(numberCheck.bytes,'b0e0cb89e13119e6a1e18a4185ab2203567afea8da6e897e6ab8cdfc01a0376e'),true);
    // Keep the five-byte number pass intact. The limit branch has a
    // distinct fixed extent, scanner return, append target and hard cap.
    const prefixSites = read(join(__dirname,'prefix-sites.inc'),'a5598cd72ab6aad8945e3b6d26734449de7a611fd73482ca6156f5d9901eb288');
    const prefixes = Buffer.from(numbers.toString()
      .replaceAll('3631','3847').replaceAll('3635','3851').replaceAll('3792','4008')
      .replaceAll('3712','3968').replaceAll('3672','3888').replaceAll('3719','3935')
      .replace('put(3,248) emit() put(3,5)','put(3,248) emit() put(3,6)')
      .replace(/ put\(4,3456\)[^]*?(?= put\(4,3847\))/,prefixSites.toString()));
    const prefixCheck = decode(compilerBytes,true)(pin(prefixes,'93d2c621ea45dfece7380483c208459db32c5880ffbfb7d4901b1de0e309ed61'));
    assert.equal(prefixCheck.status,0);
    decode(pin(prefixCheck.bytes,'aebe5854d885fb3ace14fb77af19944ba071127c3fd8ab5f312f75546dfe2474'),true);
    const fixBuffer = read(join(__dirname,'fix-buffer.inc'),'3e25bd61acdb86f0ec6fa42fd0b8c50f58b7dde697e71e47c1550bd5c161cbb5');
    const fixSites = read(join(__dirname,'fix-sites.inc'),'6557b07028b4a1f9a7040e3bdc582df225835f914c2c0c515d387884d13d7bc5');
    const fixes = Buffer.from(numbers.toString()
      .replaceAll('3631','3358').replaceAll('3635','3362').replaceAll('3792','3663')
      .replaceAll('3672','3399').replaceAll('3719','3446')
      .replace(/art buffer\(\)[^]*?(?=art main\(\))/,fixBuffer.toString())
      .replace(/ put\(4,2773\)[^]*?(?= put\(4,3358\))/,fixSites.toString()));
    const fixCheck = decode(compilerBytes,true)(pin(fixes,'9adec791a412ed5a02d57302e80f53ed2833dbd6abc7e3f6b781019566f1c869'));
    assert.equal(fixCheck.status,0);
    decode(pin(fixCheck.bytes,'5c27936735857fc5ddf21ea8e74520d33f77b65fcb384637905783f4eba1eee7'),true);
    return require('./reproduce-linux').reproduce({
      'seed.bin':seedBytes, 'compiler.runelle':src, 'parse.runelle':parser, 'root.runelle':emitter,
      'entry.S':read(join(darwin,'entry.S'),'b4b206120e27830afd819c5b95ff7e4976e0b7bd14264683aeb548b084b638d4'),
      'runtime.c':read(join(darwin,'runtime.c'),'2d6a14b67ded875c6d17d5c864cbeab8498917923caf36322edfb4361a113138'),
    },fixtures,rejected,invalid,scopeRows,lower,skip,tokens,fields,decimals,numbers,prefixes,fixes,compilerBytes);
  }
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(),'runelle-native-stages-'));
  try {
    function pack(bytes,name) {
      decode(bytes,name !== 'stage1');
      const exe = join(dir,name+'.exe');
      const blob = exe+'.bin';
      fs.writeFileSync(blob,bytes,{flag:'wx'});
      const args = ['-NoProfile','-NonInteractive','-File',join(boot,'runtime/package.ps1'),
        '-Blob',blob,'-Out',exe];
      if (process.env.RUNELLE_LINK) args.push('-ToolDir',dirname(process.env.RUNELLE_LINK));
      run('powershell.exe',args);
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
