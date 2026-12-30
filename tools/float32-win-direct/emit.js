'use strict';
const assert=require('node:assert/strict');
const {backend}=require('./win64');
const {lower}=require('../float32-win-trees/plan');

// Internal test-only entry rnslots(unsigned row). No input pointers.
// The data island is never a branch target. Only the checked row and
// compile-time slot numbers participate in memory addressing.
function object(source,rows) {
  const plan=lower(source), n=plan[0];
  assert(rows.length>=1 && rows.length<=270);
  const bytes=[], labels=new Map(), refs=[];
  const emit=h=>bytes.push(...Buffer.from(h,'hex'));
  const byte=b=>bytes.push(b&255);
  const word=v=>bytes.push(v&255,v>>>8&255,v>>>16&255,v>>>24);
  const offset=()=>bytes.length;
  function mark(k) { assert(!labels.has(k)); labels.set(k,offset()); }
  function branch(op,k) { emit(op); refs.push([offset(),k]); word(0); }
  const writer=backend({emit,word,byte,mark,branch,offset});
  writer.frame(0,{},false,()=>{
    emit('81f9'); word(rows.length); branch('0f83','invalid');
    emit('6bc9'); byte(4*n); // imul ecx,ecx,stride (also zero-extends)
    branch('488d15','data'); // lea rdx,[rip+data]
    emit('4801ca'); branch('e9','inputs');
    mark('data');
    for (const row of rows) {
      assert.equal(row.length,n);
      for (const x of row) {
        assert.match(x,/^[a-f0-9]{8}$/);
        word(parseInt(x,16));
      }
    }
    mark('inputs');
    for (let i=0;i<n;i++) {
      if (i) { emit('8b42'); byte(4*i); } else emit('8b02');
      emit('89c125ffffff7f3d0000807f');
      branch('0f87','nan'); branch('0f84','inf');
      emit('85c00f44c8894c24'); byte(8+4*i); // canonical input
    }
    emit('0fae5c2448c744244c801f00000fae54244c');
    let step=0;
    function visit(slot,depth) {
      assert(depth<32);
      const out=-4*(depth+1);
      if (slot<n) {
        emit('8b4424'); byte(8+4*slot); emit('8945'); byte(out);
        return;
      }
      const pos=3+5*(slot-n);
      visit(plan[pos+1],depth);
      visit(plan[pos+2],depth+1);
      assert.equal(slot,n+step);
      emit('f30f1045'); byte(out);
      emit(plan[pos]===0?'f30f5945':'f30f5845'); byte(out-4);
      emit('660f7ec089c181e1ffffff7f81f90000807f');
      emit('49c7c1'); word(-3-step++);
      branch('0f83','failed');
      emit('85c90f44c18945'); byte(out);
    }
    visit(plan[2],0);
    assert.equal(step,plan[1]);
    emit('8b45fc'); branch('e9','restore');
    mark('failed'); emit('4c89c8');
    mark('restore'); emit('0fae542448'); branch('e9','done');
    mark('nan'); emit('48c7c0'); word(-1); branch('e9','done');
    mark('inf'); emit('48c7c0'); word(-2); branch('e9','done');
    mark('invalid'); emit('48c7c0'); word(-65);
  });
  assert(bytes.length<8192);
  const code=Buffer.from(bytes);
  for (const [at,k] of refs) {
    assert(labels.has(k));
    code.writeInt32LE(labels.get(k)-at-4,at);
  }
  return writer.coff(code);
}
module.exports={object};
