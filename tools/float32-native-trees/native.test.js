'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { compile } = require('../float32-trees');
const { withNative } = require('./index');
const { verifyTools, build, verifyFile } = require('./verify');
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
function cli(args,status) {
  const r = spawnSync(process.execPath,args,{cwd:__dirname,timeout:5000});
  assert.equal(r.status,status,r.stderr.toString());
  if (status) assert.equal(r.stdout.length,0);
  else assert.equal(r.stderr.length,0);
  return status ? r.stderr.toString().trim() : r.stdout;
}

const os = require('node:os');
const path = require('node:path');
const file = '../float32-trees/projection.runelle';
let skip = false;
try { verifyTools(); }
catch (e) {
  if (!['UnsupportedTarget','UnsupportedToolchain'].includes(e.message)) throw e;
  skip = e.message;
}
function frame(words) {
  const bytes = Buffer.alloc(4*words.length);
  words.forEach((w,i)=>bytes.writeUInt32LE(Number.parseInt(w,16),4*i));
  return bytes;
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

test('128 seeded source trees against interpreter and exact integer oracle',{skip},()=>{
  let seed=91717;
  function pick(n) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(seed/4294967296*n);
  }
  const special=[one,two,zero,'80000000','00000001','00800000','bf800000',max,nan,inf];
  const hashes=new Set();
  for (let k=0;k<128;k++) {
    const n=1+k%16;
    function tree(size) {
      if (!size) return pick(n);
      const left=pick(size);
      return {op:pick(2)?'add':'mul',left:tree(left),right:tree(size-1-left)};
    }
    const root=tree(1+k%30);
    const source=render(root,n), interpreter=resolve(source), run=compile(source);
    withNative(source,(execute,fn,digest)=>{
      hashes.add(digest);
      for(let i=0;i<32;i++) {
        const words=Array.from({length:n},()=>i<8 ? special[pick(special.length)] :
          i<16 ? hex(0x3e000000+pick(0x02000000)) : hex(pick(4294967296)));
        const expected=outcome(()=>oracle(root,words));
        assert.equal(outcome(()=>interpreter.invoke(words)),expected);
        assert.equal(outcome(()=>run(words)),expected);
        assert.equal(outcome(()=>execute(frame(words))),expected,source+words);
      }
    });
  }
  assert.equal(hashes.size,128);
});

const sampleHash='e736c2a957aca5824f27efa7682edfa80458bd9de39739897151805836646572';
test('CLI refusal and default checker',()=>{
  const run=['.','run',file];
  assert.equal(cli([...run,one],1),'Arity');
  assert.equal(cli([...run,one,one,one,one,'0.5'],1),'InvalidBits');
  assert.equal(cli(['../../cli.js','check-modules','../float32-source/import.runelle',file],1),
    'Type projection line 2');
  for (const [text,error] of [
    [program(17,'p0'),/Limit/],[program(1,'sub(p0,p0)'),/UnsupportedExpression/],
    [program(1,'p1'),/UnsupportedExpression/],[fixture.replace('Float32','Int'),/UnsupportedType/],
    [fixture+' extra',/TrailingSource/],[fixture+' '.repeat(8192),/Source/],
    [program(1,'mul(p0,'.repeat(32)+'p0'+')'.repeat(32)),/Limit/],
    [program(1,'add(p0,)'),/UnsupportedExpression/]
  ]) assert.throws(()=>withNative(text,assert.fail),error);
  if (skip) assert.equal(cli([...run,one,one,one,one,one],1),skip);
});

test('real CLI, input priority, competing overflows, rounding and frame lifetime',{skip},()=>{
  const run=['.','run',file];
  assert.equal(cli([...run,one,two,'40400000','40800000','bf800000'],0).toString(),'41200000\n');
  assert.equal(cli([...run,max,max,two,two,zero],1),'FloatInfinity line 5');
  const stale=withNative(fixture,(execute,fn,digest)=>{
    assert.equal(digest,sampleHash);
    for (const [words,want] of [
      [[inf,nan,one,one,one],'FloatInfinity'],[[max,max,two,two,nan],'FloatNaN'],
      [[max,max,two,two,one],'overflow 5'],[[one,max,two,two,one],'overflow 6'],
      [[max,max,one,one,one],'overflow 4'],[[max,zero,one,one,max],'overflow 3'],
      [['3f800001',one,'3f7ffffe','bf800000',zero],0],
      [['00000003',zero,'3f000000',one,zero],2],
      [['80000001',zero,'3f000000',one,'80000000'],0],
      [[one,one,one,'33800000',zero],0x3f800000],
      [['3f800001',one,one,'33800000',zero],0x3f800002]
    ]) {
      assert.equal(outcome(()=>execute(frame(words))),want);
      assert.equal(outcome(()=>fn.invoke(words)),want);
    }
    for (const n of [0,1,19,21,22]) assert.throws(()=>execute(Buffer.alloc(n)),/FrameLengthOrIO/);
    return execute;
  });
  assert.throws(()=>stale(Buffer.alloc(20)),/ClosedExecutable/);
});

test('identity, association, deepest chain and last result slot',{skip},()=>{
  function balanced(n) {
    const left=Math.floor(n/2);
    return n ? 'add('+balanced(left)+','+balanced(n-1-left)+')' : 'p0';
  }
  assert.throws(()=>withNative(program(1,balanced(63)),assert.fail),/TreeLimit/);
  withNative(program(16,'mul(\n'+balanced(61)+',p15)'),execute=>{
    const words=Array(16).fill(one);
    assert.equal(execute(frame(words)),0x42780000);
    words[15]=max;
    assert.equal(outcome(()=>execute(frame(words))),'overflow 3');
  });
  withNative(program(1,'mul(p0,'.repeat(31)+'p0'+')'.repeat(31)),execute=>{
    assert.equal(execute(frame([one])),0x3f800000);
  });
  withNative(program(2,'p1'),execute=>{
    assert.equal(execute(frame([one,'80000000'])),0);
    assert.equal(execute(frame([zero,'bf800000'])),0xbf800000);
    assert.throws(()=>execute(frame([nan,one])),/FloatNaN/);
  });
  const cancel=frame([max,'ff7fffff',one]);
  withNative(program(3,'add(add(p0,p1),p2)'),run=>assert.equal(run(cancel),0x3f800000));
  withNative(program(3,'add(p0,add(p1,p2))'),run=>assert.equal(run(cancel),0));
});

test('source binding and single-bit mutations never dispatched',{skip},()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tree-review-'));
  try {
    const {image,lines}=build(dir,fixture);
    assert.deepEqual(lines,[5,6,4,3]);
    assert.equal(createHash('sha256').update(image).digest('hex'),sampleHash);
    const renamed=fixture.replaceAll('bias','offset').replace('domain','module')
      .replace('art ','fn ').replaceAll('\n','\r\n');
    assert.deepEqual(build(dir,renamed).image,image);
    for (const [bytes,kind] of [[image,'image'],[fs.readFileSync(path.join(dir,'unit.o')),'object']]) {
      for (const text of [fixture.replace('mul(x, a)','mul(a, x)'),fixture.replace('mul','add'),
        fixture.replace('y, b','x, b')]) assert.throws(()=>verifyFile(bytes,kind,text),/Mismatch/);
      assert.throws(()=>verifyFile(bytes.subarray(1),kind,fixture),/Mismatch/);
      for(let i=0;i<bytes.length;i++) {
        const changed=Buffer.from(bytes);
        changed[i]^=1;
        assert.throws(()=>verifyFile(changed,kind,fixture),/Mismatch/);
      }
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
