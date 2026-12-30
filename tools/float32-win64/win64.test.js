'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { withNative } = require('./index');
const { build, verifyFile, verifyTools } = require('./verify');
const { score } = require('../float32-source/reference');

const fixture = '../float32-source/projection.runelle';
const source = fs.readFileSync(path.join(__dirname,fixture),'utf8');
const one = '3f800000', zero = '00000000';
const hex = n => n.toString(16).padStart(8,'0');

function frame(words) {
  const bytes = Buffer.alloc(12);
  words.forEach((x,i) => bytes.writeUInt32LE(Number.parseInt(x,16),4*i));
  return bytes;
}

function cli(args, output, status = 0) {
  const r = spawnSync(process.execPath,args,{cwd:__dirname,encoding:'utf8',timeout:15000});
  assert.equal(r.status,status,r.stderr);
  assert.equal(r.stdout,status ? '' : output+'\n');
  assert.equal(r.stderr,status ? output+'\n' : '');
}

let skip = false;
try { verifyTools(); }
catch (e) {
  if (!['UnsupportedTarget','UnsupportedToolchain'].includes(e.message)) throw e;
  skip = e.message;
}

test('reject malformed CLI, type, unsupported shapes and the unchanged ordinary grammar', () => {
  cli(['.','run',fixture,one,one,one], 'Usage', 1);
  cli(['.','probe',fixture,one], 'Arity', 1);
  cli(['.','probe',fixture,one,one,'0.5'], 'InvalidBits', 1);
  cli(['../../cli.js','check-modules','../float32-source/import.runelle',fixture],
    'Type projection line 2', 1);
  for (const text of [source.replace('mul(x, weight)','mul(weight, x)'),
    source.replace('mul(x, weight)','x'),source.replace('bias)','weight)')])
    assert.throws(() => withNative(text,assert.fail), /UnsupportedWin64Shape/);
  assert.throws(() => withNative(source.replace('Float32','Int'),assert.fail), /UnsupportedType/);
  if (skip) cli(['.','probe',fixture,one,one,one],skip,1);
});

test('documented Linux probe CLI and fault locations', {skip}, () => {
  cli(['.','probe',fixture,'3fc00000','40000000','bf000000'], '40200000');
  cli(['.','probe',fixture,'7f800001',one,zero], 'FloatNaN', 1);
  cli(['.','probe',fixture,one,'ff800000',zero], 'FloatInfinity', 1);
  cli(['.','probe',fixture,'7f7fffff','40000000','ff7fffff'], 'FloatInfinity line 3', 1);
});

test('mutations to headers, opcodes, instructions and trailing bytes are refused without execution',
  {skip}, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'f32-negative-'));
    try {
      const ops = ['mul','add'];
      assert.throws(() => build(dir,['mul','sub']),/UnsupportedOp/);
      const {pe} = build(dir,ops);
      const result = spawnSync(process.execPath,['.','emit',fixture],{cwd:__dirname});
      assert.equal(result.status,0);
      assert.deepEqual(result.stdout,pe);
      for (const kind of ['unit.o','unit.obj','unit.dll','probe.o','proof']) {
        const bytes = fs.readFileSync(path.join(dir,kind));
        for (let index=0; index<bytes.length; ++index) {
          const altered = Buffer.from(bytes);
          altered[index] ^= 1;
          assert.throws(() => verifyFile(altered,kind,ops), /Mismatch/);
        }
        assert.throws(() => verifyFile(bytes,kind,['add','mul']), /OpcodeMismatch/);
        assert.throws(() => verifyFile(Buffer.concat([bytes,Buffer.alloc(1)]),kind,ops), /Mismatch/);
      }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });

function outcome(fn) {
  try { return fn(); }
  catch (error) {
    if (!['FloatNaN','FloatInfinity'].includes(error.message)) throw error;
    return error.message;
  }
}

// Compose the frozen exact multiply-then-add oracle using neutral elements.
// Decode all arguments first, even if an earlier operation would overflow.
function oracle(words,inner,outer) {
  const [x,y,z] = words;
  for (const word of words) score([word,one,zero]);
  const op = (kind,a,b) => kind === 'mul' ? score([a,b,zero]) : score([a,one,b]);
  return op(outer,hex(op(inner,x,y)),z);
}

test('all four shapes match the interpreter and integer oracle on synthetic runtime frames',
  {skip}, () => {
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
    for (const inner of ['mul','add']) for (const outer of ['add','mul']) {
      const text = source.replace('add(mul(',outer+'('+inner+'(');
      withNative(text,(execute,fn) => {
        for (const words of vectors) {
          const expected = outcome(() => oracle(words,inner,outer));
          assert.equal(outcome(() => fn.invoke(words)),expected);
          assert.equal(outcome(() => execute(frame(words))),expected,words.join(' '));
        }
      });
    }
  });

test('native framing, first-fault location and executable lifetime', {skip}, () => {
  const stale = withNative(source.replace('mul(x','\nmul(x'), (execute,fn) => {
    for (const size of [0,1,11,13])
      assert.throws(() => execute(Buffer.alloc(size)),/FrameLengthOrIO/);
    for (const [words,line] of [
      [['7f7fffff','40000000','ff7fffff'],4],
      [['7f7fffff',one,'73000000'],3]
    ]) {
      for (const run of [()=>execute(frame(words)),()=>fn.invoke(words)])
        assert.throws(run,e=>e.detail.code==='FloatInfinity' && e.detail.line===line);
    }
    return execute;
  });
  assert.throws(() => stale(Buffer.alloc(12)), /ClosedExecutable/);
});
