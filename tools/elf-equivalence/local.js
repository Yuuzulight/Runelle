'use strict';

// Explicit local comparison only. The test builds and checks its own
// fixture before execution. Do not accept paths or binaries from callers.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.resolve(__dirname,'../../compiler/experimental');
const cases = new Map([
  ['form-native',74], ['linux-x64',35], ['statistics-linux-cli',1],
].map(([name,count]) => [path.join(dir,name+'.test.js'),count]));

if (require.main === module) {
  assert.equal(process.platform,'linux');
  assert.equal(process.arch,'x64');
  assert.equal(process.argv.length,2);
  assert.equal(process.cwd(),path.resolve(dir,'../..'));
  const result = cp.spawnSync(process.execPath, [
    '--require',__filename,'--test','--test-concurrency=1',
    '--test-name-pattern=^(PairInput[123] .*|fixed Forms1 private ABI, object and interpreter qualification|fixed Choose1 selectors through private Slots1 calls|Linux statistics verifies the fixed linked image and rejects mutations in memory only)$',
    ...cases.keys(),
  ],{encoding:'utf8',timeout:180000,maxBuffer:1024*1024});
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  assert.ifError(result.error);
  assert.equal(result.status,0);
  const counts = Array.from(result.stdout.matchAll(/nm and readelf\/objdump agreed on (\d+) linked images/g), m => Number(m[1]));
  assert.deepEqual(counts.sort((a,b)=>a-b),[1,35,74]);
} else if (!process.execArgv.includes('--test') && cases.has(process.argv[1])) {
  // Only the per-file child sees the link operations, never the test coordinator.
  let checks = 0;
  const exec = cp.execFileSync;
  cp.execFileSync = function (tool,args,options) {
    const result = exec.apply(this,arguments);
    if (path.basename(tool) !== 'objdump' || args[0] !== '-h' || args[1] !== '-t') return result;
    const app = args[2];
    assert(['app','main'].includes(app));
    const nm = exec('/usr/bin/nm',['-S',app],options).toString();
    const bfd = result.toString();
    const code = fs.readFileSync(path.join(options.cwd,'ref.bin'));
    const image = fs.readFileSync(path.join(options.cwd,app));
    function legacy(symbols) {
      const rows = symbols.split('\n').filter(s=>s.endsWith(' execute'));
      assert.equal(rows.length,1);
      const sym = /^([0-9a-f]+) ([0-9a-f]+) T execute$/.exec(rows[0]);
      const text = /^\s*\d+ \.text\s+(\w+)\s+(\w+)\s+\w+\s+(\w+)/m.exec(bfd);
      assert(sym && text && parseInt(sym[2],16)===code.length);
      const delta = parseInt(sym[1],16)-parseInt(text[2],16);
      assert(delta >= 0 && delta+code.length <= parseInt(text[1],16));
      const offset = parseInt(text[3],16)+delta;
      assert(image.subarray(offset,offset+code.length).equals(code));
      return offset;
    }
    const expected = legacy(nm);
    const info = exec('/usr/bin/readelf',['-W','-S','-s',app],options).toString();
    const { linked } = require('../../compiler/experimental/form-object-check');
    assert.equal(linked(image,info,bfd,code),expected);
    assert.throws(()=>legacy(nm+nm),assert.AssertionError);
    assert.throws(()=>legacy(nm.replace(' T execute',' t execute')),assert.AssertionError);
    assert.throws(()=>linked(image,info+info,bfd,code),assert.AssertionError);
    assert.throws(()=>linked(image,info.replace(/GLOBAL\s+DEFAULT\s+(\d+) execute/,'LOCAL DEFAULT $1 execute'),bfd,code),assert.AssertionError);
    checks++;
    return result;
  };
  require('node:test').after(()=>{
    assert.equal(checks,cases.get(process.argv[1]));
    console.log('nm and readelf/objdump agreed on',checks,'linked images');
  });
}
