'use strict';
// Replay the common corpus on Linux. Hosted executable digests are evidence
// from the two job logs, not something this command can recreate locally.
const assert=require('node:assert/strict');
const {hash}=require('./guard');
const {withNative}=require('../float32-native-trees');
const {lower}=require('../float32-trees');
const {object}=require('../float32-win-direct/emit');
const {assembly}=require('../float32-win-direct/oracle');
const {object:macho}=require('./macho');
const {checkObject}=require('./darwin-check');
assert.equal(process.cwd(),__dirname);
assert.equal(process.argv.length,2);
const fixtures=require('../float32-win-direct/cases');
const groups={source:[],words:[],results:[],wasm:[],elf:[],coff:[],macho:[],indexedReturns:[]};
const counts={success:0,nan:0,infinity:0,overflow:0};
for (const f of fixtures) {
  const {faultLines}=assembly(f);
  const wasm=lower(f.source);
  assert.deepEqual(wasm.lines,faultLines);
  const coff=object(f.source,f.inputs);
  const text=Buffer.concat([Buffer.from([137,249]),coff.subarray(140,140+coff.readUInt32LE(36))]);
  const mach=macho(text);
  checkObject(mach,text);
  const indexed=Buffer.alloc(272*8);
  for(let i=0;i<272;i++) {
    const [v,line]=f.results[i]??[-65,0];
    if(v===-3) assert.equal(faultLines.filter(x=>x===line).length,1);
    indexed.writeBigInt64LE(BigInt(v===-3?-3-faultLines.indexOf(line):v),i*8);
  }
  groups.indexedReturns.push(hash(indexed));
  groups.wasm.push(hash(wasm.bytes));
  groups.coff.push(hash(coff));
  groups.macho.push(hash(mach));
  groups.source.push(hash(f.source.replaceAll('\r\n','\n')));
  groups.words.push(hash(JSON.stringify(f.inputs)));
  groups.results.push(hash(JSON.stringify(f.results)));
  withNative(f.source,(execute,fn,digest)=>{
    groups.elf.push(digest);
    for (const [i,row] of f.inputs.entries()) {
      const frame=Buffer.alloc(row.length*4);
      row.forEach((w,j)=>frame.writeUInt32LE(parseInt(w,16),4*j));
      const [value,line]=f.results[i];
      if (value>=0) {
        assert.equal(execute(frame),value);
        counts.success++;
      } else {
        const code=value===-1?'FloatNaN':'FloatInfinity';
        assert.throws(()=>execute(frame),e=>e.detail.code===code && (e.detail.line??0)===line);
        counts[['','nan','infinity','overflow'][-value]]++;
      }
    }
  });
}
const observed={trees:fixtures.length,counts,orderedSha256:{}};
for(const [name,items] of Object.entries(groups)) observed.orderedSha256[name]=hash(items.join('\n'));
console.log(JSON.stringify(observed));
assert.deepEqual(observed,require('./compatibility.json').common);
