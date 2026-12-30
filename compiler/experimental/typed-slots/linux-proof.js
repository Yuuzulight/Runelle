'use strict';
// Fixed Linux-only qualification. No supplied source, assembly or image.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { assembly } = require('./linux-assembly');
const { evaluateModule } = require('../../../ir/evaluator');
const { compileSlots,compileCalls,compileRepeats,compileRepeatPair } = require('./index');
const { fixed } = require('./fixtures');

assert.equal(process.platform+'-'+process.arch,'linux-x64');
assert.equal(process.cwd(),join(__dirname,'../../..'));
const match = process.argv[2] === '--local-match';
const local = match || process.argv[2] === '--local-forms';
const allocated = process.argv[2] === '--allocated';
const four = process.argv[2] === '--four-sites';
const both = local || allocated || four || process.argv[2] === '--wide-pairs';
const profile = match ? require('./local-match-fixtures').profile() : local ? require('./local-form-fixtures').profile() : both ? require('./wide-profile').profile(four,allocated) : null;
const wide = both || process.argv[2] === '--wide-calls';
const pairs = process.argv[2] === '--pairs';
const sources = wide || pairs || process.argv[2] === '--source';
const repeats = sources || process.argv[2] === '--repeats';
const calls = repeats || process.argv[2] === '--calls';
assert.deepEqual(process.argv.slice(2),both ? [profile.flag] : wide ? ['--wide-calls'] : pairs ? ['--pairs'] : sources ? ['--source'] : repeats ? ['--repeats'] : calls ? ['--calls'] : []);
const budgets = pairs ? require('./pair-traces.json').budgets : repeats ? [...Array.from({length:151},(_,i)=>i),255,1024,5000,9995,9996,9997,9998,9999,10000]
  : calls ? [...Array.from({length:68},(_,i)=>i),127,128,129,9968,9969,9970,9997,9998,9999,10000]
  : Array.from({length:10001},(_,i)=>i);

const host = `
#include <stdint.h>
#include <stdio.h>
typedef struct { int64_t result; uint64_t remaining; } observation;
extern observation runelle_slots(uint32_t);
int main(void) {
  ${calls ? 'static const uint32_t fuel[]={'+budgets.join(',')+'};' : ''}
  for(uint32_t b=0;b<${budgets.length};b++) {
    observation o=runelle_slots(${calls ? 'fuel[b]' : 'b'});
    if (fwrite(&o,sizeof o,1,stdout)!=1) return 1;
  }
  return 0;
}
`;

// Require exact bounds and bytes for the named symbol in the actual linked file.
function linkedText(info,exe) {
  const sym=info.match(/^\s*\d+:\s+([0-9a-f]+)\s+(\d+)\s+FUNC\s+GLOBAL\s+DEFAULT\s+(\d+)\s+runelle_slots$/m);
  const text=info.match(/^\s*\[\s*(\d+)\]\s+\.text\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+\w+\s+AX\s/m);
  assert(sym && text && sym[3]===text[1]);
  const delta=parseInt(sym[1],16)-parseInt(text[2],16);
  const length=Number(sym[2]),offset=parseInt(text[3],16)+delta;
  assert(delta>=0 && delta+length<=parseInt(text[4],16) && offset+length<=exe.length);
  return exe.subarray(offset,offset+length);
}
const cwd=fs.mkdtempSync('/tmp/runelle-typed-slots-');
const read=f=>fs.readFileSync(join(cwd,f));
const run=(file,args,input)=>execFileSync(file,args,{cwd,input,timeout:10000,maxBuffer:524288,
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
try {
  run('cc',['-std=c11','-Wall','-Werror','-O2','-c','-x','c','-','-o','host.o'],host);
  const rows=both ? profile.rows : wide ? require('./wide-fixtures').wideRows() : pairs ? require('./pair-fixtures').pairRows() : sources ? require('./source-fixtures').sourceCases() : repeats ? require('./repeat-fixtures').repeatCases() : calls ? require('./call-fixtures').callCases() : fixed();
  assert.equal(rows.length,both ? profile.count : wide ? 32 : pairs ? 44 : sources ? 68 : repeats ? 31 : calls ? 34 : 28);
  for (const [name,mod,fixture] of rows) {
    const { text,type }=(both ? profile.compile : wide ? require('./index').compileWideCalls : pairs ? compileRepeatPair : repeats ? compileRepeats : calls ? compileCalls : compileSlots)(mod,'linux-x64');
    assert.equal(type,mod.functions[mod.entry].returnType);
    const used=evaluateModule(mod).fuelUsed;
    if(local||allocated||four||pairs) assert.equal(used,fixture.used,name);
    assert(budgets.includes(used) && budgets.includes(used-1));
    if (used<10000) assert(budgets.includes(used+1));
    run('as',['--64','-o','reference.o'],assembly(mod,repeats,sources ? undefined : calls));
    assert.match(run('readelf',['-r','reference.o']).toString(),/There are no relocations/);
    run('objcopy',['-O','binary','-j','.text','reference.o','reference.bin']);
    const expected=read('reference.bin');
    assert(expected.equals(text),name+' differs from GNU as');
    let evidence;
    if(sources) {
      const args=[join(__dirname,'source.js'),'linux-x64'];
      if(both)args.push(profile.flag);
      else if(wide)args.push('--wide-calls');
      if(pairs)args.push('--two-repeats');
      if(fixture.opt)args.push('--optimize');
      const object=run(process.execPath,args,fixture.source);
      require('./source-fixtures').validate(object,expected);
      if(both) assert.deepEqual(object,profile.compileSource(fixture.source,'linux-x64',fixture.opt).object);
      else if(wide) assert.deepEqual(object,require('./source').compileWideSource(fixture.source,'linux-x64',fixture.opt).object);
      if(pairs) assert.deepEqual(object,require('./source').compilePairSource(fixture.source,'linux-x64',fixture.opt).object);
      evidence={sourceHash:createHash('sha256').update(fixture.source).digest('hex'),
        objectHash:createHash('sha256').update(object).digest('hex')};
      fs.writeFileSync(join(cwd,'slots.o'),object);
    } else {
      fs.writeFileSync(join(cwd,'slots.bin'),text);
      run('objcopy',['--update-section','.text=slots.bin','reference.o','slots.o']);
    }
    assert.match(run('readelf',['-r','slots.o']).toString(),/There are no relocations/);
    run('cc',['host.o','slots.o','-Wl,-z,noexecstack,--fatal-warnings','-o','probe']);
    const exe=read('probe');
    const info=run('readelf',['-W','-S','-s','probe']).toString();
    assert(linkedText(info,exe).equals(expected));
    const wasm=both ? require('./wide-wasm').replay(mod,fixture,profile.flag) : null;
    if(wasm){
      evidence.wasmHash=createHash('sha256').update(wasm.bytes).digest('hex');
      const pin=profile.pins.find(p=>p.source===evidence.sourceHash);
      assert(pin);
      assert.equal(evidence.wasmHash,pin.wasm[Number(fixture.opt)]);
      assert.equal(evidence.objectHash,pin.objects[Number(fixture.opt)]);
    }
    const observed=run('./probe',[]);
    assert.equal(observed.length,16*budgets.length);
    const trace=pairs ? Buffer.alloc(8*budgets.length) : null;
    const outcomes = {success:0,Overflow:0,Division:0,Limit:0};
    for (const [i,fuel] of budgets.entries()) {
      const r=evaluateModule(mod,{fuel});
      if(local){
        assert.equal(r.fuelRemaining,Math.max(0,fuel-fixture.used),name);
        assert.equal(r.ok?r.value:r.fault,fuel<fixture.used?'Limit':fixture.want,name);
      }
      if(sources) {
        const baseline=evaluateModule(fixture.original,{fuel});
        assert.deepEqual(r,baseline,name+' source schedule at '+fuel);
        if(fuel===10000)assert.equal(r.ok?r.value:r.fault,fixture.want,name);
      }
      const want=r.ok?r.raw:{Overflow:2147483648,Division:2147483649,Limit:2147483650}[r.fault];
      assert.equal(observed.readBigInt64LE(16*i),BigInt(want),name+' result at '+fuel);
      assert.equal(observed.readBigUInt64LE(16*i+8),BigInt(r.fuelRemaining),name+' fuel at '+fuel);
      if(wasm){
        assert.equal(wasm.api.observe(fuel),(BigInt(want)<<16n)|BigInt(r.fuelRemaining),name);
        if(fuel===10000)assert.equal(wasm.api.execute(),BigInt(want),name);
      }
      if(pairs) trace.writeBigInt64LE((observed.readBigInt64LE(16*i)<<16n)|observed.readBigUInt64LE(16*i+8),8*i);
      outcomes[r.ok?'success':r.fault]++;
    }
    if(pairs) {
      evidence.trace=createHash('sha256').update(trace).digest('hex');
      assert.equal(evidence.trace,fixture.trace,name+' frozen V8 and Rust observations');
    }
    console.log(JSON.stringify({name,type,...evidence,size:text.length,sha256:createHash('sha256').update(text).digest('hex'),outcomes}));
  }
  if(both)console.log(rows.length*budgets.length,'V8 Wasm result and remaining fuel pairs matched');
  console.log(rows.length*budgets.length,'Linux x64 result and remaining fuel pairs matched');
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
