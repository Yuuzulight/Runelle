'use strict';
// Three scanner fragments selected by the fixture, before suffix or
// punctuation consumption. The native compiler still owns the entire
// driver including the real whitespace loop, store and tok() load.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const execute=require('./snapshot-witness');
const {snapshot,validateSnapshot,model,reference}=require('./walk-check').helpers;

function frame(source) {
  assert(source.length<=411 && /^[\x00-\x7f]+$/.test(source));
  const b=Buffer.alloc(419);
  b.write('TKT6');
  b.writeUInt32LE(source.length,4);
  b.write(source,8,'ascii');
  return b;
}

module.exports=function fixtures(compile,lines) {
  const stores={tokch:lines[47].trim(),tokzero:lines[31].trim(),tokeof:'put(1,-1)'};
  assert.equal(stores.tokch,'put(1,ch())');
  assert.equal(stores.tokzero,'put(1,0)');
  assert(lines[44].includes(stores.tokeof));
  function program(mode,n) {
    return ['system limit '+n,lines[1],lines[2],...lines.slice(4,10),lines[12],lines[3],
      'art main()->Int { bump()',lines[29],stores[mode]+' return tok() }'].join('\n');
  }
  const rows=[];
  const dir=fs.mkdtempSync('/tmp/runelle-tokcell-');
  try {
    for (const mode of Object.keys(stores)) for (const budget of [0,1,255,256]) {
      const text=program(mode,budget);
      const bytes=reference(dir,budget,'tok',mode);
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:bytes.subarray(864)});
      rows.push({input:frame(text),status:0,bytes,mode,budget});
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const n=rows.length;
  const validate=(b,_,i)=>assert.deepEqual(b,rows[i].bytes);
  for (const i of [0,4,8]) for (let at=0;at<rows[i].bytes.length;at++) {
    const damaged=Buffer.from(rows[i].bytes);
    damaged[at]^=1;
    assert.throws(()=>validate(damaged,null,i),assert.AssertionError);
  }
  const reject=input=>rows.push({input,status:2,bytes:Buffer.alloc(0)});
  const base=program('tokch',256);
  for (const key of ['-1','3','2147483647','2147483648','get(0)','add(0,1)','ch()','']) {
    reject(frame(base.replace('get(1)','get('+key+')')));
    reject(frame(base.replace('put(1,ch())','put('+key+',ch())')));
  }
  for (const source of [program('tokch',257),base.replace('read()','write(1)'),
    base.replace('get(1)','get(1,0)'),base.replace('put(1,ch())','put(1)'),
    base.replace('put(1,ch())','put(1,0,1)'),base.replace('tok()', 'ch()'),
    base.replaceAll('tok()', 'other()'),base.replace('return tok()', 'return tok(1)')])
    reject(frame(source));
  const good=frame(base);
  reject(good.subarray(0,418));
  reject(Buffer.concat([good,Buffer.of(0)]));
  for (const [at,value] of [[0,0x3654534c],[4,412],[4,0xffffffff],[415,1]]) {
    const b=Buffer.from(good);
    b.writeUInt32LE(value,at);
    reject(b);
  }
  const failures=rows.length-n;
  rows.push(...rows.slice(0,n));
  return {rows,failures,successes:2*n,validate,witness(i,record) {
    if (i>=n) return;
    const {mode,budget,bytes}=rows[i],counts={0:0,3:0,6:0};
    function check(data,error) {
      const [status,state]=model(budget,data,error);
      const out=status ? Buffer.alloc(0) : Buffer.alloc(24);
      if (!status) {
        state.copy(out);
        const ch=state.readInt32LE();
        // Independent scanner categories, with no fallback for other bytes.
        const expected=ch===-1 ? -1 : /[a-z0-9]/.test(String.fromCharCode(ch)) ? 0 : ch;
        assert.equal(mode,expected===-1 ? 'tokeof' : expected===0 ? 'tokzero' : 'tokch');
        out.writeInt32LE(expected,16);
        out.writeInt32LE(expected,20);
      }
      execute(record,bytes,snapshot(data,error),[status,out],validateSnapshot,mode);
      counts[status]++;
    }
    const suffix=Buffer.from(mode==='tokch'?'~':mode==='tokzero'?'0':'');
    for (const size of [0,1,2,254,255]) for (const error of [false,true])
      check(Buffer.concat([Buffer.alloc(size,9),suffix]),error);
    if (mode==='tokeof') for (const error of [false,true]) check(Buffer.alloc(256,32),error);
    if (budget===256 && mode!=='tokeof') {
      for (let c=33;c<=126;c++) {
        const ch=String.fromCharCode(c);
        if (/[A-Z]/.test(ch)) continue;
        if (/[a-z0-9]/.test(ch)===(mode==='tokzero')) check(Buffer.of(13,10,32,c,33),true);
      }
    }
    const totals=mode==='tokeof'
      ? {0:[1,1,10],1:[2,2,8],255:[5,5,2],256:[6,6,0]}
      : {0:[2,0,8],1:[4,0,6],255:[10,0,0],256:[mode==='tokch'?42:46,0,0]};
    assert.deepEqual([counts[0],counts[3],counts[6]],totals[budget]);
    console.log('Native token cell',mode,budget,counts);
  }};
};
