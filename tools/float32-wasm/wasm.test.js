'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { compile, lower } = require('./index');
const { verify } = require('./verify');
const { resolve } = require('../float32-source');
const { score } = require('../float32-source/reference');

const fixture = '../float32-source/projection.runelle';
const source = fs.readFileSync(path.join(__dirname,fixture),'utf8');
const one = '3f800000', zero = '00000000';
const hex = n => n.toString(16).padStart(8,'0');
const shapes = [
  ['add','add','590c9a33c4d1b45446c780065261473186c67cc3baee10c2abe75c2ec24f4ed9'],
  ['add','mul','b2710fd44e285522ff5a6114a373fc9fc743cdde2033ad94798680a0b5b0dca4'],
  ['mul','add','3d69e9b998324c5339d0baa9bc177b174184519f58e0084cbeafe2816a9b09f4'],
  ['mul','mul','fb93c733c71a56a5618359cc044e4355ed9ac34bebf3740df874ae8440b97b4c'],
];
const expression = (inner,outer) => source.replace('add(mul(',outer+'('+inner+'(');

function cli(args, error) {
  const r = spawnSync(process.execPath,args,{cwd:__dirname,timeout:10000});
  assert.ifError(r.error);
  assert.equal(r.status,error ? 1 : 0,r.stderr.toString());
  if (error) assert.equal(r.stdout.length,0);
  assert.equal(r.stderr.toString(), error ? error+'\n' : '');
  return r.stdout;
}

test('experimental CLI and exact refusal by the default module resolver', () => {
  assert.equal(String(cli(['.','run',fixture,'3fc00000','40000000','bf000000'])), '40200000\n');
  assert.deepEqual(cli(['.','emit',fixture]),lower(source).bytes);
  cli(['.','run',fixture,one,one],'Arity');
  cli(['.','run',fixture,one,one,'1.0'],'InvalidBits');
  cli(['.','run',fixture,'7f800001',one,zero],'FloatNaN');
  cli(['.','run',fixture,one,one,'ff800000'],'FloatInfinity');
  cli(['.','run',fixture,'7f7fffff','40000000','ff7fffff'],'FloatInfinity line 3');
  cli(['../../cli.js','check-modules','../float32-source/import.runelle',fixture],'Type projection line 2');
  for (const text of [source.replace('mul(x, weight)','mul(weight, x)'),
    source.replace('mul(x, weight)','x'),source.replace('bias)','weight)')])
    assert.throws(() => lower(text), /UnsupportedWasmShape/);
  assert.throws(() => lower(source.replace('Float32','Float64')), /UnsupportedType/);
});

test('canonical deterministic bytes, no imports, only run exported', () => {
  for (const [inner,outer,hash] of shapes) {
    const text = expression(inner,outer);
    const {bytes} = lower(text);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
    const renamed = text.replace('domain','module').replace('art ','fn ')
      .replaceAll('weight','factor').replaceAll('\n','\r\n');
    assert.deepEqual(lower(renamed).bytes,bytes);
    const module = new WebAssembly.Module(bytes);
    assert.deepEqual(WebAssembly.Module.imports(module),[]);
    assert.deepEqual(WebAssembly.Module.exports(module),[{name:'run',kind:'function'}]);
  }
});

test('closed decoder rejects mutations without passing altered bytes to V8', () => {
  for (const [inner,outer] of shapes) {
    const {bytes} = lower(expression(inner,outer));
    const reject = b => assert.throws(() => verify(b,inner,outer),/WasmProfileMismatch/);
    reject(bytes.subarray(1));
    reject(Buffer.concat([bytes,Buffer.alloc(1)]));
    reject(lower(expression(inner==='mul'?'add':'mul',outer)).bytes);
    for (let i=0; i<bytes.length; ++i) {
      const changed = Buffer.from(bytes);
      changed[i] ^= 1;
      reject(changed);
    }
  }
});

test('raw Wasm API checks all input bits, flags each operation and returns unsigned values', () => {
  const text = source.replace('mul(x','\nmul(x');
  const {bytes} = lower(text);
  const {run} = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  assert.equal(run(0x80000000,0x3f800000,0x80000000),0n);
  assert.equal(run(0xbf800000,0x3f800000,0),0xbf800000n);
  assert.equal(run(0x7fc00001,0,0xff800000),-1n);
  assert.equal(run(0xff800000,0,0x7fc00001),-2n);
  assert.equal(run(0x7f7fffff,0x40000000,0x7fc00001),-1n);
  assert.equal(run(0x7f7fffff,0x40000000,0xff7fffff),-3n);
  assert.equal(run(0x7f7fffff,0x3f800000,0x73000000),-4n);
  for (const [words,line] of [
    [['7f7fffff','40000000','ff7fffff'],4],
    [['7f7fffff',one,'73000000'],3]
  ]) assert.throws(() => compile(text)(words),e=>e.detail.code==='FloatInfinity' && e.detail.line===line);
});

function outcome(fn) {
  try { return fn(); }
  catch (error) {
    if (!['FloatNaN','FloatInfinity'].includes(error.message)) throw error;
    return error.message;
  }
}

// Compose the frozen exact multiply-then-add oracle using neutral elements.
function oracle(words,inner,outer) {
  const [x,y,z] = words;
  for (const word of words) score([word,one,zero]);
  const op = (kind,a,b) => kind === 'mul' ? score([a,b,zero]) : score([a,one,b]);
  return op(outer,hex(op(inner,x,y)),z);
}

test('four operator pairs agree with the interpreter and BigInt oracle', () => {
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
    ...Array.from({length:2048},()=>[next(),next(),next()]),
  ];
  for (const [inner,outer] of shapes) {
    const text = expression(inner,outer);
    const wasm = compile(text), interpreter = resolve(text);
    for (const words of vectors) {
      const expected = outcome(() => oracle(words,inner,outer));
      assert.equal(outcome(() => interpreter.invoke(words)),expected);
      assert.equal(outcome(() => wasm(words)),expected,words.join(' '));
    }
  }
});
