'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { lower, compile } = require('./index');
const { verify } = require('./verify');
const { resolve } = require('../float32-source');
const { score } = require('../float32-source/reference');

const fixture = fs.readFileSync(__dirname+'/projection.runelle','utf8');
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

test('real projection CLI, finite overflow and default refusal',()=>{
  const run = ['.','run','projection.runelle'];
  assert.equal(cli([...run,one,two,'40400000','40800000','bf800000'],0).toString().trim(),'41200000');
  assert.equal(cli([...run,max,max,two,two,zero],1),'FloatInfinity line 5');
  assert.equal(cli([...run,one],1),'Arity');
  assert.equal(cli([...run,one,two,one,one,'0.1'],1),'InvalidBits');
  assert.equal(cli(['../../cli.js','check-modules','../float32-source/import.runelle',
    'projection.runelle'],1),'Type projection line 2');
  const bytes = cli(['.','emit','projection.runelle'],0);
  assert.deepEqual(bytes,lower(fixture).bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'f29813386fc2699e46482e0b5c67af6fb33bf5f6d604c04246e191f4864c5822');
});

function raw(source) {
  const module = new WebAssembly.Module(lower(source).bytes);
  assert.deepEqual(WebAssembly.Module.imports(module),[]);
  assert.deepEqual(WebAssembly.Module.exports(module),[{name:'run',kind:'function'}]);
  return (...words)=>new WebAssembly.Instance(module).exports.run(...words.map(w=>parseInt(w,16)));
}

test('guards precede arithmetic, distinct postorder faults and exact rounding',()=>{
  const run = raw(fixture);
  assert.equal(run(inf,nan,one,one,one),-2n);
  assert.equal(run(max,max,two,two,nan),-1n);
  assert.equal(run(max,max,two,two,one),-3n);
  assert.equal(run(one,max,two,two,one),-4n);
  assert.equal(run(max,max,one,one,one),-5n);
  assert.equal(run(max,zero,one,one,max),-6n);
  assert.equal(run('3f800001',one,'3f7ffffe','bf800000',zero),0n);
  assert.equal(run('00000003',zero,'3f000000',one,zero),2n);
  assert.equal(run('80000001',zero,'3f000000',one,'80000000'),0n);
  assert.equal(run(one,one,one,'33800000',zero),0x3f800000n);
  assert.equal(run('3f800001',one,one,'33800000',zero),0x3f800002n);
  // With reassociation the last addend would disappear.
  const cancel = [max,'ff7fffff',one];
  assert.equal(raw(program(3,'add(add(p0,p1),p2)'))(...cancel),0x3f800000n);
  assert.equal(raw(program(3,'add(p0,add(p1,p2))'))(...cancel),0n);
  const identity = raw(program(2,'p1'));
  assert.equal(identity(nan,one),-1n);
  assert.equal(identity(one,'80000000'),0n);
  assert.equal(identity(one,'bf800000'),0xbf800000n);
});

test('maximum locals, signed status -64, depth, count and source restrictions',()=>{
  function balanced(n) {
    const left = Math.floor(n/2);
    return n ? 'add('+balanced(left)+','+balanced(n-1-left)+')' : 'p0';
  }
  const biggest = program(16,'mul('+balanced(61)+',p15)');
  const words = Array(16).fill(one);
  assert.equal(compile(biggest)(words),0x42780000);
  words[15]=max;
  assert.equal(raw(biggest)(...words),-64n);
  const chain = n => 'mul(p0,'.repeat(n)+'p0'+')'.repeat(n);
  assert.equal(compile(program(1,chain(31)))([one]),0x3f800000);
  for (const [text,error] of [
    [program(1,chain(32)),/Limit/],[program(1,balanced(63)),/TreeLimit/],
    [program(17,'p0'),/Limit/],[program(1,'sub(p0,p0)'),/UnsupportedExpression/],
    [program(1,'p1'),/UnsupportedExpression/],[fixture.replace('Float32','Int'),/UnsupportedType/],
    [fixture+' extra',/TrailingSource/],[fixture+' '.repeat(8192),/Source/],
    [program(1,'add(p0,)'),/UnsupportedExpression/]
  ]) assert.throws(()=>compile(text),error);
});

test('independent decoder binds operand positions and rejects altered bytes before V8',()=>{
  const {bytes} = lower(fixture);
  const renamed = fixture.replaceAll('bias','offset').replace('domain','module')
    .replace('art ','fn ').replaceAll('\n','\r\n');
  assert.deepEqual(lower(renamed).bytes,bytes);
  for (const text of [fixture.replace('mul(x, a)','mul(a, x)'),fixture.replace('mul','add'),
    fixture.replace('y, b','x, b')]) assert.throws(()=>verify(bytes,text),/Mismatch/);
  for (let i=0;i<bytes.length;i++) {
    const changed = Buffer.from(bytes);
    changed[i]^=1;
    assert.throws(()=>verify(changed,fixture),/Mismatch/);
  }
  for (const b of [bytes.subarray(0,-1),Buffer.concat([bytes,Buffer.alloc(1)])])
    assert.throws(()=>verify(b,fixture),/Mismatch/);
});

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

test('128 seeded source trees against interpreter and exact integer oracle',()=>{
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
    hashes.add(createHash('sha256').update(lower(source).bytes).digest('hex'));
    for(let i=0;i<32;i++) {
      const words=Array.from({length:n},()=>i<8 ? special[pick(special.length)] :
        i<16 ? hex(0x3e000000+pick(0x02000000)) : hex(pick(4294967296)));
      const expected=outcome(()=>oracle(root,words));
      assert.equal(outcome(()=>interpreter.invoke(words)),expected);
      assert.equal(outcome(()=>run(words)),expected);
    }
  }
  assert.equal(hashes.size,128);
});
