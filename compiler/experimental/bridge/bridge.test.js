'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { lower,verify } = require('../../scalar');
const { run,parseScalar } = require('../../../runelle/pure');
const { compile } = require('../linux-x64');
const { decode } = require('./hosted');

assert.deepEqual(process.argv.slice(2),require.main === module ? [] : ['--bridge']);
const bootstrap = join(__dirname,'../../../bootstrap');
const compiler = join(bootstrap,'compiler.runelle');
const bridge = join(__dirname,'root.runelle');
const digest = b => createHash('sha256').update(b).digest('hex');

// Only the repository seed runs under Node. Treat every raw blob as data.
function seed(source) {
  const dir = fs.mkdtempSync(join(require('node:os').tmpdir(),'runelle-seed-'));
  try {
    const file = join(dir,'out.bin');
    execFileSync(process.execPath,[join(bootstrap,'seed.js'),source,file],
      { timeout:5000,maxBuffer:65536 });
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
function build(host,file) {
  const result = host(fs.readFileSync(file));
  assert.equal(result.status,0);
  return result.bytes;
}
assert.equal(digest(fs.readFileSync(join(bootstrap,'seed.js'))),
  '64f90acf9de7964b8bbdead732d3202c21018735eb7f98ca7126257583adb045');
const seedBytes = seed(compiler);
const first = decode(seedBytes,false);
const secondBytes = build(first,compiler);
const second = decode(secondBytes,true);
const thirdBytes = build(second,compiler);
assert.deepEqual(thirdBytes,secondBytes);
const third = decode(thirdBytes,true);
const emitter = build(third,bridge);
assert.deepEqual(build(second,bridge),emitter);
assert.deepEqual(build(first,bridge),emitter);
console.log('Hosted compiler fixed point',thirdBytes.length,digest(thirdBytes));
console.log('Hosted Runelle emitter',emitter.length,digest(emitter));
const stageThreeEmitter = decode(emitter,true);
const hosts = [decode(seed(bridge),false),stageThreeEmitter];
const parserFile = join(__dirname,'parse.runelle');
const parser = build(third,parserFile);
assert.deepEqual(build(first,parserFile),parser);
assert.deepEqual(build(second,parserFile),parser);
console.log('Hosted Runelle parser',parser.length,digest(parser));
const parse = decode(parser,true);
const seededParse = decode(seed(parserFile),false);
const roots = [];
for (const at of [0,7,11]) {
  const damaged = Buffer.from(emitter);
  // Force a jump into its own displacement, independent of program size.
  if (at === 7) damaged.writeInt32LE(-1,at);
  else damaged[at] = 0xff;
  assert.throws(() => decode(damaged,true));
}

// JS reference serializer for the checked, closed Int subset. No constant folding.
function encode(source) {
  const ir = lower(source);
  verify(ir);
  const {functions} = parseScalar(source);
  assert.equal(ir.length,functions.size+1);
  assert(functions.size <= 16);
  for (const [name,fn] of functions) {
    assert(/^[a-z]{1,6}$/.test(name));
    assert(!fn.types.length && !fn.requires.length && !fn.ensures.length);
  }
  const bytes = functions.size ? [2,functions.size] : [1];
  let nodes = 0;
  function walk([op,type,n,args],depth) {
    assert(type === 'Int' && depth <= 16 && ++nodes <= 63);
    if (op === 'const') {
      const value = Buffer.alloc(4);
      value.writeInt32LE(n);
      bytes.push(0,...value);
    } else if (op === 'call') {
      assert.equal(args.length,0);
      bytes.push(4,n);
    } else {
      assert(['add','sub','mul'].includes(op));
      bytes.push({add:1,sub:2,mul:3}[op]);
      for (const arg of args) walk(arg,depth+1);
    }
  }
  for (const [,,body] of ir) walk(body,1);
  assert(bytes.length <= (functions.size ? 225 : 192));
  return Buffer.from(bytes);
}
for (const s of ['return true','return div(1,1)','fn f(x:Int)->Int{return x} return f(1)'])
  assert.throws(() => encode('program '+s));

// Independent prefix reader and instruction decoder. Consume both streams
// exactly, including unreachable right operands. Only record abstract events.
function validate(input,body) {
  const count = input[0] === 2 ? input[1] : 0;
  assert(input[0] === 1 || (input[0] === 2 && count >= 1 && count <= 16));
  assert(input.length <= (count ? 225 : 192) && body.length <= (count ? 1488 : 1136));
  let i = count ? 2 : 1, pc = 0, nodes = 0;
  const starts = [], frames = [];
  let events;
  function take(hex) {
    const end = pc+hex.length/2;
    assert.equal(body.toString('hex',pc,end),hex);
    pc = end;
  }
  function branch(hex,target) {
    take(hex);
    assert.equal(69+pc+4+body.readInt32LE(pc),target);
    pc += 4;
  }
  function expr(depth) {
    assert(depth <= 16 && ++nodes <= 63);
    take('41ffcb');
    branch('0f88',48);
    events.push('fuel');
    const tag = input[i++];
    if (tag === 0) {
      take('b8');
      const value = body.readInt32LE(pc);
      assert.equal(value,input.readInt32LE(i));
      pc += 4; i += 4;
      events.push(value);
    } else if (tag === 4) {
      const id = input[i++];
      assert(id < frames.length);
      branch('e8',69+starts[id]);
      take('4881c400000000');
      events.push({call:id});
    } else {
      assert(tag === 1 || tag === 2 || tag === 3);
      expr(depth+1); take('50');
      expr(depth+1); take('505958');
      take(tag === 1 ? '01c8' : tag === 2 ? '29c8' : '0fafc1');
      branch('0f80',28);
      events.push(tag === 1 ? 'add' : tag === 2 ? 'sub' : 'mul');
    }
  }
  for (let id=0; id<=count; id++) {
    starts.push(pc);
    events = [];
    take('554889e5');
    expr(1);
    take('5dc3');
    frames.push(events);
  }
  assert.equal(i,input.length);
  assert.equal(pc,body.length);
  return {frames,start:starts.at(-1)};
}

function model({frames},fuel) {
  function visit(id) {
    const stack = [];
    for (const event of frames[id]) {
      if (event === 'fuel') {
        if (--fuel < 0) return 'Limit';
      } else if (typeof event === 'number') {
        stack.push(BigInt(event));
      } else if (typeof event === 'object') {
        const result = visit(event.call);
        if (typeof result === 'string') return result;
        stack.push(result);
      } else {
        const b = stack.pop(), a = stack.pop();
        const result = event === 'add' ? a+b : event === 'sub' ? a-b : a*b;
        if (result < -2147483648n || result > 2147483647n) return 'Overflow';
        stack.push(result);
      }
    }
    assert.equal(stack.length,1);
    return stack[0];
  }
  const result = visit(frames.length-1);
  return typeof result === 'string' ? result : Number(result);
}
function oracle(source) {
  try { return run(source); }
  catch (e) {
    if (!['Overflow','Limit'].includes(e.detail?.code)) throw e;
    return e.detail.code;
  }
}
const chain = n => 'add(1,'.repeat(n)+'1'+')'.repeat(n);
const tree = (n,op='add') => n ? op+'('+tree(n-1,op)+','+tree(n-1,op)+')' : '1';
const left = 'add(add(2147483647,1),-1)';
const right = 'add(-1,add(2147483647,1))';
const legacy = [
  ['0',0],['-2147483648',-2147483648],['2147483647',2147483647],
  ['add(-2147483648,2147483647)',-1],['add(-2147483648,-1)','Overflow'],
  ['add(add(-7,12),add(50,-13))',42],[left,'Overflow'],[right,'Overflow'],
  [chain(15),16],[tree(5),32],
];
const previous = [
  ...legacy,
  ['sub(3,7)',-4],['sub(-2147483648,-1)',-2147483647],
  ['sub(-2147483648,1)','Overflow'],['sub(2147483647,-1)','Overflow'],
  ['sub(0,-2147483648)','Overflow'],['sub(-1,2147483647)',-2147483648],
  ['mul(-2147483648,1)',-2147483648],['mul(2147483647,0)',0],
  ['mul(-2147483648,-1)','Overflow'],['mul(2147483647,2147483647)','Overflow'],
  ['mul(-46340,46340)',-2147395600],['mul(46341,46341)','Overflow'],
  ['sub(mul(6,8),add(9,-3))',42],['mul(sub(3,10),sub(-2,4))',42],
  ['mul(sub(-2147483648,1),0)','Overflow','Overflow'],
  ['mul(0,sub(-2147483648,1))','Overflow','Limit'],
  ['sub(mul(65536,65536),1)','Overflow','Overflow'],
  ['sub(1,mul(65536,65536))','Overflow','Limit'],
  [tree(5,'mul'),1],
];
// Call nesting is explicit in Runelle. Reject infix and bare grouping.
const arithmetic = [
  ...previous,
  ['add(2,mul(3,4))',14],['mul(add(2,3),4)',20],
  ['sub(sub(10,4),1)',5],['sub(10,sub(4,1))',7],
  ['add(2147483647,add(1,-1))',2147483647],
  ['-0000',0],['- \t0002147483648',-2147483648],
  [' add \t( 00005 ,\r\n mul ( - 3 , 2 ) ) ', -1],
  ['system\treturn-42',-42],['program return 1'.padEnd(8192),1],
];
const fn = (name,body) => 'fn '+name+'()->Int{return '+body+'} ';
const program = (defs,body) => 'program '+defs+'return '+body;
const once = fn('base','-7');
const names = 'abcdefghijklmnopq';
const defs = n => [...names.slice(0,n)].map(name => fn(name,'1')).join('');
// Calling level i costs 4*2^i - 2 visits, including the call itself.
let fan = fn('a','0');
for (let i=1; i<=12; i++) {
  const prev = names[i-1]+'()';
  fan += fn(names[i],'add('+prev+','+prev+')');
}
fan += fn('extra','a()')+fn('err','add(2147483647,1)');
const exact = [...'lihgcaa'].map(c => c+'()').reduce((x,y) => 'add('+x+','+y+')');
const near = exact.replace('a()','extra()');
const full = program(defs(16),'add('+tree(4)+','+tree(3)+')');
const calls = [
  [program(once,'base()'),-7],
  ['system art value ( ) -> Int { return - 42 } return value ( )',-42],
  [program(once+fn('twice','add(base(),base())'),'sub(twice(),base())'),-7],
  [program(fn('a','1')+fn('aa','41'),'add(a(),aa())'),42],
  [program(fn('zzzzzz','-2147483648'),'zzzzzz()'),-2147483648],
  [program(fn('unused','mul(65536,65536)'),'1'),1],
  [program(fn('broken','mul(65536,65536)')+fn('nested','add(2,broken())'),'mul(0,nested())'),'Overflow'],
  [program(defs(16),'p()'),1],
  [program(fan,exact),0],
  [program(fan,near),'Limit'],
  [program(fan,'add(err(),m())'),'Overflow'],
  [program(fan,'add(m(),err())'),'Limit'],
  [full,24],
];
const cases = [...arithmetic,...calls];
assert.equal(arithmetic.length,39);
const rejected = [
  program(once,'missing()'),program(once+once,'base()'),
  program(fn('f','f()'),'f()'),program(fn('f','g()')+fn('g','f()'),'f()'),
  program(fn('f','g()')+fn('g','1'),'f()'),program(once,'base(1)'),
  program(fn('f','read()'),'1'),program(fn('f','write(1)'),'f()'),
  program(fn('add','1'),'1'),program(fn('true','1'),'1'),
  program(fn('toolong','1'),'1'),program(defs(17),'1'),
  program(once,tree(5)),program(once,'base'),program(once,'base('),
  'program fn f()->Int{return 1 return f()', 'program fn f()->Bool{return true} return f()',
  'program fn f()->Int{return true} return f()', 'program fn f(x:Int)->Int{return x} return f(1)',
  'program art f()->Int{return 1} return f()', 'program fn f()->Int requires true {return 1} return f()',
  'system art f()->Int{write(1) return 0} return f()',
  '', 'program', 'programreturn 1', 'program return1', 'system returnadd(1,2)',
  'program return', 'system return -', 'program return 1'.padEnd(8193),
  ...['1+2*3','10-4-1','(1)','(1+2)*3','add((1),2)','add(1,2',
    'add(1,2))','add(1 2)','add(,2)','add(1,)','mul(1)','sub(1,2,3)',
    'add (1,2) 0','addx(1,2)','a dd(1,2)','Add(1,2)','1;','--1','+1',
    '-add(1,2)','- 1 2','1abc','4.2','1\0','1\v','１','2147483648',
    '-2147483649','- 0002147483649','9'.repeat(1024),'add(1,2147483648)',
    'div(1,0)','true','if true { 1 } else { 2 }',chain(16),tree(6),
  ].map(s => 'program return '+s),
];
for (const source of rejected) {
  // The checked reference includes the bridge subset and depth/node bounds.
  assert.throws(() => encode(source),e => e.detail?.code !== undefined || e instanceof assert.AssertionError,source);
  for (const host of [parse,seededParse])
    assert.deepEqual(host(Buffer.from(source)),{status:2,bytes:Buffer.alloc(0)},source);
}
console.log(rejected.length,'source rejections matched the bounded reference');
for (const [expression,want,shortFuel] of cases) {
  const source = /^(program|system)\b/.test(expression) ? expression : 'program return '+expression;
  const raw = Buffer.from(source);
  const parsed = parse(raw);
  assert.equal(parsed.status,0);
  assert.deepEqual(parse(raw),parsed);
  assert.deepEqual(seededParse(raw),parsed);
  const input = parsed.bytes;
  const reference = encode(source);
  assert.deepEqual(encode(source),reference);
  assert.deepEqual(input,reference);
  assert.equal(oracle(source),want);
  const { object,type } = compile(source,'linux-x64');
  assert.equal(type,'Int');
  const text = Number(object.readBigUInt64LE(152));
  assert.equal(text,480);
  assert.equal(object.readBigUInt64LE(160),BigInt(object.length-text));
  const wrapper = '5541544883ec084989e441bb10270000e8300000004898e91e000000'+
    'b800000080e914000000b801000080e90a000000b802000080e9000000004c89e44883c408415c5dc3';
  const entry = Buffer.from(wrapper,'hex');
  for (const host of hosts) {
    const result = host(input);
    assert.equal(result.status,0);
    const packed = result.bytes;
    assert.deepEqual(packed,object);
    assert.deepEqual(host(input),result);
    const bytes = packed.subarray(549);
    const events = validate(input,bytes);
    entry.writeInt32LE(48+events.start,17);
    assert.deepEqual(packed.subarray(text,text+69),entry);
    assert.equal(model(events,10000),want);
    if (expression === program(fan,exact)) assert.equal(model(events,9999),'Limit');
    if (expression === program(fan,near)) assert.equal(model(events,10001),0);
    assert.deepEqual(bytes,object.subarray(text+69));
    if (host === stageThreeEmitter) roots.push([source,want,bytes,packed,input]);
    if (expression === full) assert.equal(input.length,225);
    if (expression === left) assert.equal(model(events,4),'Overflow');
    if (expression === right) assert.equal(model(events,4),'Limit');
    if (shortFuel) assert.equal(model(events,4),shortFuel);
    if (expression === tree(5,'mul')) {
      assert.equal(input.length,192);
      assert.equal(bytes.length,1136);
    }
    if (expression === tree(5)) {
      assert.equal(input.length,192);
      assert.equal(bytes.length,1105);
    }
    if (expression === left || expression === 'sub(mul(6,8),add(9,-3))' || expression === calls[0][0]) {
      for (let at = 0; at < bytes.length; at++) {
        const bad = Buffer.from(bytes);
        bad[at] ^= 1;
        assert.throws(() => validate(input,bad));
      }
      assert.throws(() => validate(input,bytes.subarray(0,-1)));
      assert.throws(() => validate(input,Buffer.concat([bytes,Buffer.of(0)])));
    }
  }
}

// Pinned concatenation of all ten literal/addition roots from 09fc952.
assert.equal(digest(Buffer.concat(roots.slice(0,legacy.length).map(row => row[2]))),
  '64465edd8a036bba44fea46d8e7bbcbf30d6cf065cd523d5714194a10c8d2c7e');

// All 29 pre-parser roots from ff753c2 must also stay byte-identical.
assert.equal(digest(Buffer.concat(roots.slice(0,previous.length).map(row => row[2]))),
  'af15ad760af9e1695b42bae23a82dc0622356f66b68ee85ca668de454589c98a');

// Full root and reference object corpus from 24801c0.
assert.equal(digest(Buffer.concat(roots.slice(0,arithmetic.length).map(row => row[2]))),
  '8342b8e22f5f933666de8a35b69f6a2a6fda23b3c090efb83e50f9eb09c909b5');
assert.equal(digest(Buffer.concat(roots.slice(0,arithmetic.length).map(row => row[3]))),
  'dbed627cb1c144a84753d9b86557f66b70ee2add5363dfe693f3ca526bde8f57');

const valid = encode('program return '+left);
const mixed = encode('program return sub(mul(6,8),add(9,-3))');
const validCall = encode(calls[0][0]);
const invalid = [
  Buffer.concat([encode(full),Buffer.of(0)]),
  Buffer.of(2,17),Buffer.of(2,1,4,0,4,0),Buffer.of(2,1,4,1,4,0),
  Buffer.of(1,4,0),Buffer.concat([validCall,Buffer.of(0)]),
  Buffer.concat([validCall.subarray(0,-1),Buffer.of(1)]),
  Buffer.concat([validCall.subarray(0,-1),Buffer.of(255)]),
  ...Array.from({length:validCall.length-1},(_,n) => validCall.subarray(0,n+1)),
  // The only input format is the bounded prefix tree.
  roots[0][2],roots[0][3],Buffer.concat([valid,roots[0][2]]),
  Buffer.of(1,4), Buffer.of(1,3,0,0,0,0,0,4),
  Buffer.concat([mixed,Buffer.of(0)]),
  ...Array.from({length:mixed.length-2},(_,n) => mixed.subarray(0,n+2)),
  Buffer.of(2,0,0,0,0,0), Buffer.of(1,2), Buffer.of(1,1,0,0,0,0,0,255),
  Buffer.concat([valid,Buffer.of(0)]), Buffer.alloc(193,1),
  Buffer.concat([encode('program return '+tree(5)),Buffer.of(0)]),
  Buffer.concat([Buffer.alloc(17,1),Buffer.alloc(17*5)]), // depth 17
  // 32 internal nodes and 31 complete leaves before the 64th node.
  Buffer.concat([Buffer.of(1,1),encode('program return '+tree(5)).subarray(1)]),
  ...Array.from({length:valid.length},(_,n) => valid.subarray(0,n)),
];
for (const input of invalid) {
  for (const host of hosts) assert.deepEqual(host(input),{status:2,bytes:Buffer.alloc(0)});
}
console.log(cases.length,'valid and',invalid.length,'invalid fixtures passed on both hosted builds');

// The optional Linux test consumes only these fixed compiler outputs after
// all hosted checks, including every malformed-input rejection, have passed.
assert.equal(roots.length,cases.length);
const hostTarget = process.platform+'-'+process.arch;
if (hostTarget === 'win32-x64' || hostTarget === 'darwin-arm64' ||
    (hostTarget === 'linux-x64' && require.main !== module)) {
  require('./native-bootstrap').qualify({
    seedBytes,compilerBytes:thirdBytes,parserBytes:parser,emitterBytes:emitter,
    fixtures:roots,rejected,invalid,
  });
}
module.exports = roots;
