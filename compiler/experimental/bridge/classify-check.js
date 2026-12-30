'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const execute=require('./snapshot-witness');
const {snapshot,validateSnapshot,model,reference}=require('./walk-check').helpers;
const capacity=411;
function frame(text) {
  assert(/^[\x00-\x7f]*$/.test(text) && text.length<=capacity);
  const b=Buffer.alloc(8+capacity);
  b.write('LST6');
  b.writeUInt32LE(text.length,4);
  b.write(text,8,'ascii');
  return b;
}

module.exports=function fixtures(compile,lines) {
  const rows=[];
  const dir=fs.mkdtempSync('/tmp/runelle-classify-');
  function program(kind,n,pair) {
    return ['system limit '+n,lines[1],lines[2],...lines.slice(4,10),lines[12],
      pair?'art alpha()->Int { return band('+pair+') }':lines[kind==='alpha'?10:11],
      'art main()->Int { bump()',lines[29],'return '+kind+'() }'].join('\n');
  }
  function accept(kind,budget,pair) {
    const text=program(kind,budget,pair),bytes=reference(dir,budget,kind,pair);
    assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:bytes.subarray(864)});
    rows.push({input:frame(text),status:0,bytes,kind,budget,pair});
  }
  try {
    for (const kind of ['alpha','digit']) for (const budget of [0,1,255,256]) accept(kind,budget);
    for (const pair of [[-2147483648,-1],[-2147483648,2147483647],[-1,2147483647],
      [-1,-1],[0,-1],[-1431655766,858993459]]) accept('alpha',0,pair);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const n=rows.length;
  const validate=(b,_,i)=>assert.deepEqual(b,rows[i].bytes);
  for (let i=0;i<rows[0].bytes.length;i++) {
    const copy=Buffer.from(rows[0].bytes);
    copy[i]^=1;
    assert.throws(()=>validate(copy,null,0),assert.AssertionError);
  }
  const reject=input=>rows.push({input,status:2,bytes:Buffer.alloc(0)});
  const base=program('alpha',256);
  assert.equal(base.length,capacity);
  assert.equal(program('digit',256).length,capacity-1);
  assert.throws(()=>frame(base+' '),assert.AssertionError);
  assert.equal(compile(Buffer.from(base+' ')).status,0);
  const input=frame(base);
  for (const i of [0,7,input.length-1]) reject(input.subarray(0,i));
  reject(Buffer.concat([input,Buffer.of(32)]));
  for (const [at,value] of [[0,0x3554534c],[4,0],[4,capacity-1],[4,capacity+1],[4,0xffffffff]]) {
    const b=Buffer.from(input);
    b.writeUInt32LE(value,at);
    reject(b);
  }
  const pad=frame(program('alpha',0));
  pad[pad.length-1]=1;
  reject(pad);
  const small=base.replace(/\s+/g,' ').replace(/ \{/g,'{').replace(/\} /g,'}');
  for (const text of [small+' art f()->Int{return 0}',small.replaceAll('alpha()', 'other()'),
    small.replace('limit 256','limit 257'),small.replace('limit 256',''),small.replace('get(0)','get(1)'),
    small.replace('read()','write(1)'),small.replace('band(', 'mul('),
    small.replace(/art alpha.*?\}/,'').replace('return alpha()', 'return ch()'),
    small.replace('band(', 'band(0,'),small.replace('band(', 'unknown('),
    small.replace('lt(96,ch())','-2147483649'),small.replace('lt(96,ch())','2147483648'),
    small.replace('alpha()', 'space()'),small.replace('return alpha()', 'return alpha(1)')]) {
    assert.notEqual(text,small);
    reject(frame(text));
  }
  const failures=rows.length-n;
  rows.push(...rows.slice(0,n));
  return {rows,validate,failures,successes:2*n,witness(i,record) {
    if (i>=n) return;
    const {bytes,kind,budget,pair}=rows[i];
    const alphabet=kind==='alpha'?'abcdefghijklmnopqrstuvwxyz':'0123456789';
    const test=x=>Number([...alphabet].some(c=>c.charCodeAt(0)===x));
    const counts={0:0,3:0,6:0};
    function check(data,error) {
      const [status,out]=model(budget,data,error);
      const result=status ? Buffer.alloc(0) : Buffer.alloc(24);
      if (!status) {
        out.copy(result);
        result.writeInt32LE(!pair && data.length===1 ? test(data[0]) : -1,16);
        result.writeInt32LE(pair ? pair[0]&pair[1] : test(out.readInt32LE(0)),20);
      }
      execute(record,bytes,snapshot(data,error),[status,result],validateSnapshot,pair?'mask':kind);
      counts[status]++;
    }
    if (pair) return check(Buffer.of(65),false);
    for (const data of [Buffer.alloc(0),Buffer.of(9),Buffer.from(' A'),Buffer.from(' 9'),Buffer.from(' \tx'),
      Buffer.alloc(255,32),Buffer.alloc(256,13),Buffer.concat([Buffer.alloc(255,32),Buffer.of(alphabet.charCodeAt(0))])])
      for (const error of [false,true]) check(data,error);
    if (budget===256) for (let ch=0;ch<256;ch++) check(Buffer.of(ch),false);
    assert.deepEqual([counts[0],counts[3],counts[6]],{
      0:[1,1,14],1:[6,2,8],255:[11,3,2],256:[268,4,0],
    }[budget]);
    console.log('Native classifier',kind,budget,counts);
  }};
};
