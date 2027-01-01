'use strict';
// Same rows for both drivers. The first product rounds halfway to an
// even f32 significand. The bias then exercises the extra f64 precision.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {join}=require('node:path');

module.exports=function mixedRows(rc) {
  const eps=2**-23;
  const rows=[[1+eps,1.5,-1.5-eps,2**-40],[-1,1,2**-40,-1],[2**-60,2**-20,0,0]];
  for (let i=3;i<257;i++) rows.push([Math.fround((i-130)/7),Math.fround(i/17),i/8,2**-35]);
  const answers=rows.map(([x,k,b,c])=>Math.fround(x*k)+b-c);
  assert.equal(answers[0],eps-2**-40);
  assert.equal(answers[1],2**-40);
  if (rc) {
    const bytes=execFileSync(rc,['--target','wasm32',join(__dirname,'mixed.runelle')]);
    const {mixed}=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
    for (const [i,row] of rows.entries()) assert.equal(mixed(...row),answers[i]);
  }
  const word=(v,j)=>{
    const b=Buffer.alloc(8);
    if (j<2) b.writeFloatLE(v); else b.writeDoubleLE(v);
    return '0x'+b.readBigUInt64LE().toString(16)+'ULL';
  };
  return {input:rows.map(r=>r.map(word)),expected:answers.map(v=>[word(v,2),'0ULL'])};
};
