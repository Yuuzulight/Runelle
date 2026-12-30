'use strict';
const assert=require('node:assert/strict');

// Independent forward enumeration on the fixed test programs. Match every
// non-fuel operation, every destination and exact visits at each observable
// boundary. Allow both outcomes of every conditional, even incompatible ones.
module.exports=function prove(old,ops) {
  const i=ops.findIndex(o=>o[0]==='reserve');
  assert(i>0);
  const slow=ops.findIndex(o=>o[0]==='label'&&o[1]==='slow');
  const join=ops.findIndex(o=>o[0]==='label'&&o[1]==='resume');
  assert(slow>i&&join>slow);
  assert.deepEqual(ops[slow-1],['jmp','resume']);
  const original=ops.slice(slow+1,join);
  assert.deepEqual([...ops.slice(0,i),...original,...ops.slice(join+1)],old);
  assert.equal(old[i-1][0],'finished');
  assert.equal(old[i+original.length][0],'inc');
  const fast=ops.slice(i+1,slow-1);
  const totals=[];
  function walk(a,b,used,reported) {
    assert(totals.length<4096);
    while(true) {
      while(original[a]?.[0]==='charge') {used++;a++;}
      while(fast[b]?.[0]==='visits') {
        const n=fast[b++][1];
        assert(Number.isInteger(n)&&n>=1&&n<=256);
        reported+=n;
      }
      if(a===original.length) {
        assert.equal(b,fast.length);
        assert.equal(used,reported);
        totals.push(used);
        return;
      }
      const [op,k]=original[a];
      if(!['load','store','length','lt','eq','imm'].includes(op)) assert.equal(used,reported);
      if(op==='label') assert.deepEqual(fast[b],['label','fast'+k]);
      else if(op==='jmp'||op==='false'||op==='other') {
        const id=original[a].at(-1);
        const x=original.findIndex(o=>o[0]==='label'&&o[1]===id);
        const y=fast.findIndex(o=>o[0]==='label'&&o[1]===fast[b].at(-1));
        assert.deepEqual(fast[b].slice(0,-1),original[a].slice(0,-1));
        assert(x>a&&y>b);
        walk(x,y,used,reported);
        if(op==='jmp') return;
      } else assert.deepEqual(fast[b],original[a]);
      a++;b++;
    }
  }
  walk(0,0,0,0);
  const maximum=Math.max(...totals);
  assert.equal(ops[i][1],maximum);
  return maximum;
};
