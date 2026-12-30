'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { compile } = require('../float32-trees');
const { resolve } = require('../float32-source');
const { score } = require('../float32-source/reference');

const fixture = fs.readFileSync(__dirname+'/../float32-trees/projection.runelle','utf8');
const zero='00000000', one='3f800000', two='40000000', max='7f7fffff';
const nan='ffc00001', inf='7f800000';
const hex = n => n.toString(16).padStart(8,'0');
function program(n,body) {
  const args = Array.from({length:n},(_,i)=>'p'+i+': Float32').join(', ');
  return 'module model\nexport fn score('+args+') -> Float32 {\nreturn '+body+'\n}';
}
// Generate trees before spelling any source. One line per operation so a
// wrong traversal or fault site is observable independently of tokenization.
function render(root,n) {
  let line=3;
  function write(t) {
    if (typeof t==='number') return 'p'+t;
    t.line=++line;
    return '\n'+t.op+'('+write(t.left)+','+write(t.right)+')';
  }
  return program(n,write(root));
}
function oracle(root,words) {
  for (const word of words) score([word,one,zero]);
  function visit(t) {
    if (typeof t==='number') return score([words[t],one,zero]);
    const a=hex(visit(t.left)), b=hex(visit(t.right));
    try { return score(t.op==='mul' ? [a,b,zero] : [a,one,b]); }
    catch (e) { assert.equal(e.message,'FloatInfinity'); throw Error('overflow '+t.line); }
  }
  return visit(root);
}
function outcome(fn) {
  try { return fn(); }
  catch(e) {
    if (e.detail?.line && e.message==='FloatInfinity') return 'overflow '+e.detail.line;
    if (/^(FloatNaN|FloatInfinity|overflow [0-9]+)$/.test(e.message)) return e.message;
    throw e;
  }
}

const {lower,verify}=require('../float32-win-trees/plan');
const check=spawnSync(process.execPath,['../../cli.js','check-modules',
  '../float32-source/import.runelle','../float32-trees/projection.runelle'],{encoding:'utf8'});
assert.equal(check.status,1);
assert.equal(check.stdout,'');
assert.equal(check.stderr.trim(),'Type projection line 2');
console.log(check.stderr.trim());

const plans=[], cases=[], fixtures=[];
function add(source,inputs,expected) {
  const plan=lower(source);
  assert.deepEqual(lower(source),plan);
  const run=compile(source), interpreter=resolve(source);
  const results=[];
  for (const words of inputs) {
    const want=expected(words);
    assert.equal(words.length,plan[0]);
    assert.equal(outcome(()=>run(words)),want);
    assert.equal(outcome(()=>interpreter.invoke(words)),want);
    const value=typeof want==='number'?want:want==='FloatNaN'?-1:want==='FloatInfinity'?-2:-3;
    const line=value===-3?Number(want.split(' ')[1]):0;
    assert.ok(Number.isInteger(line) && (value!==-3 || line>0));
    results.push([value,line]);
    cases.push('{'+plans.length+', {'+words.map(w=>'0x'+w+'u').join(',')+'},'+value+'LL,'+line+'}');
  }
  fixtures.push({source,inputs,results});
  plans.push(plan);
}
function corpus() {
  let seed=91717;
  function pick(n) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(seed/4294967296*n);
  }
  const special=[one,two,zero,'80000000','00000001','00800000','bf800000',max,nan,inf];
  for (let k=0;k<128;k++) {
    const n=1+k%16;
    function tree(size) {
      if (!size) return pick(n);
      const left=pick(size);
      return {op:pick(2)?'add':'mul',left:tree(left),right:tree(size-1-left)};
    }
    const root=tree(1+k%30);
    const inputs=[];
    for(let i=0;i<32;i++) {
      inputs.push(Array.from({length:n},()=>i<8 ? special[pick(special.length)] :
        i<16 ? hex(0x3e000000+pick(0x02000000)) : hex(pick(4294967296))));
    }
    add(render(root,n),inputs,words=>outcome(()=>oracle(root,words)));
  }
}
corpus();
assert.equal(new Set(plans.map(b=>b.toString('hex'))).size,128);
assert.equal(cases.length,4096);
function directed(text,pairs) {
  const table=new Map(pairs);
  add(text,[...table.keys()],words=>table.get(words));
}
directed(fixture,[
  [[inf,nan,one,one,one],'FloatInfinity'],[[max,max,two,two,nan],'FloatNaN'],
  [[max,max,two,two,one],'overflow 5'],[[one,max,two,two,one],'overflow 6'],
  [[max,max,one,one,one],'overflow 4'],[[max,zero,one,one,max],'overflow 3'],
  [['3f800001',one,'3f7ffffe','bf800000',zero],0],
  [['00000003',zero,'3f000000',one,zero],2],
  [['80000001',zero,'3f000000',one,'80000000'],0],
  [[one,one,one,'33800000',zero],0x3f800000],
  [['3f800001',one,one,'33800000',zero],0x3f800002]
]);
directed(program(2,'p1'),[[[nan,one],'FloatNaN'],[[one,'80000000'],0],[[one,'bf800000'],0xbf800000]]);
function balanced(n) {
  const left=Math.floor(n/2);
  return n?'add('+balanced(left)+','+balanced(n-1-left)+')':'p0';
}
const biggest=program(16,'mul(\n'+balanced(61)+',p15)');
const all=Array(16).fill(one);
directed(biggest,[[all,0x42780000],[[...all.slice(0,15),max],'overflow 3']]);
directed(program(1,'mul(p0,'.repeat(31)+'p0'+')'.repeat(31)),[[[one],0x3f800000]]);
directed(program(3,'add(add(p0,p1),p2)'),[[[max,'ff7fffff',one],0x3f800000]]);
directed(program(3,'add(p0,add(p1,p2))'),[[[max,'ff7fffff',one],0]]);
for (const [text,error] of [
  [program(17,'p0'),/Limit/],[program(1,balanced(63)),/TreeLimit/],
  [program(1,'mul(p0,'.repeat(32)+'p0'+')'.repeat(32)),/Limit/],
  [program(1,'sub(p0,p0)'),/UnsupportedExpression/],[fixture.replace('Float32','Int'),/UnsupportedType/]
]) assert.throws(()=>lower(text),error);
const largest=lower(biggest);
for(let i=0;i<largest.length;i++) {
  const b=Buffer.from(largest);
  b[i]^=1;
  assert.throws(()=>verify(biggest,b),/TreePlanMismatch/);
}
assert.equal(plans.length,134);
assert.equal(cases.length,4115);
const header='static const unsigned char plans[134][313] = {\n'+
  plans.map(b=>'{'+Array.from(b).join(',')+'}').join(',\n')+
  '\n};\nstatic const Case cases[4115] = {\n'+cases.join(',\n')+'\n};\n';
const digest=createHash('sha256').update(header).digest('hex');
console.log('Checked trees and expectations',digest);
assert.equal(digest,'2c7538dde34cc9de7d5e25b090a92e0b1ddb8a38a27eeff89a4cc91f76c62e43');
let state = 37109;
const next = () => hex(state = (Math.imul(state,1664525)+1013904223) >>> 0);
const vectors = [
  ['80000000',one,'80000000'], ['80000001','3f000000',zero],
  ['00000003','3f000000',zero], ['00ffffff','3f000000',zero],
  ['3f800001','3f7ffffe','bf800000'], [one,one,'33800000'],
  ['3f800001',one,'33800000'], ['7f7fffff',one,'72ffffff'],
  ['7f7fffff',one,'73000000'], ['7f7fffff','40000000','ff7fffff'],
  ['ff7fffff','40000000','7f7fffff'], ['7f7fffff','40000000','7fc00000'],
  ['ff800001',zero,one], ['ff800000','7fc00000',one],
  ...Array.from({length:256},()=>[next(),next(),next()]),
];

for (const op of ['mul','add']) for (const inner of ['mul','add']) {
  const root={op,left:{op:inner,left:0,right:1},right:2};
  add(render(root,3),vectors,words=>outcome(()=>oracle(root,words)));
}
assert.equal(cases.length,5195);
module.exports=fixtures;
