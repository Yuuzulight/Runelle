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
const compiler = join(bootstrap,'darwin/compiler-f8228236.runelle');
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
// #106 read bootstrap/compiler.runelle at fc568f75. The archived Darwin
// input is the identical Git blob, independently pinned by darwin/verify.js.
assert.equal(digest(fs.readFileSync(compiler)),
  '17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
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
// Independent witness for the #148 working source. Do not substitute its
// compiler or component bytes into any historical stage or native replay.
{
  const current = join(bootstrap,'compiler.runelle');
  assert.equal(digest(fs.readFileSync(current)),
    '6f2e675d1905c79dc40d2333cdc3d7da2939ef9a01b5d3b7513287ccb78d5c61');
  const seeded = seed(current);
  assert.equal(digest(seeded),'14f294c91af339508f3e41b70e054c56cf3cc553d0ea127c6eecf786c90da1af');
  const viaFrozen = build(third,current);
  assert.deepEqual(viaFrozen,build(second,current));
  assert.equal(digest(viaFrozen),'d520699395480e9618afd0b165140c1b519e5bcb84cd76e2acf96b7aff3ba8f4');
  const bySeed = decode(seeded,false);
  const byFrozen = decode(viaFrozen,true);
  // The first digest is the native stage 2/3 raw result from the independent
  // Windows #148 job 162405828642. These newer bytes include immediate
  // operands and must stay outside the historical hosted decoder.
  for (const [source,hash] of [
    [current,'3b5925c8ddcf01233167feb499df7b78ef509d96f687694a0a88127901904aaf'],
    [parserFile,'f4bb5975ab0981990db6fc151d63dadb54ff6ac1f331911a0df628d1525c0ff9'],
    [bridge,'0cfbdfb7f7fe9ea6339872d58ba03fe2046281b81c5f59b0fdc085dbbf75229e'],
  ]) {
    const actual = build(bySeed,source);
    assert.deepEqual(actual,build(byFrozen,source));
    assert.equal(digest(actual),hash);
  }
  console.log('Current bootstrap via seed and frozen compiler matched all three independent pins');
}
const qualifySnapshot = require('./reader-check')(seedBytes,thirdBytes);
for (const service of ['read()','get(0)','put(0,42)','write(0)','abort(2)']) {
  const source = 'system art calc()->Int{return '+service+'} return calc()';
  assert.throws(()=>parseScalar(source),/Unknown/);
  for (const frontend of [parse,seededParse])
    assert.deepEqual(frontend(Buffer.from('\x03'+source)),{status:2,bytes:Buffer.alloc(0)});
}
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
    assert([0,2].includes(fn.types.length) && fn.types.every(t => t === 'Int'));
    assert(!fn.requires.length && !fn.ensures.length);
  }
  const {tokens} = require('../../../runelle/strings').tokenizePure(source);
  for (const [i,t] of tokens.entries())
    if (t.word === ':') assert(/^[a-z]{1,6}$/.test(tokens[i-1].word));
  const arities = ir.slice(0,-1).map(([params]) => params.length);
  const bytes = arities.includes(2) ? [3,functions.size,...arities] : functions.size ? [2,functions.size] : [1];
  let nodes = 0;
  function walk([op,type,n,args],depth,guard=false) {
    assert(type === (guard ? 'Bool' : 'Int') && depth <= 16 && ++nodes <= 63);
    if (guard) {
      assert(op === 'lt' || op === 'eq');
      bytes.push(op === 'lt' ? 7 : 8);
      for (const arg of args) walk(arg,depth+1);
    } else if (op === 'if') {
      bytes.push(6);
      walk(args[0],depth+1,true);
      walk(args[1],depth+1);
      walk(args[2],depth+1);
    } else if (op === 'const') {
      const value = Buffer.alloc(4);
      value.writeInt32LE(n);
      bytes.push(0,...value);
    } else if (op === 'call') {
      assert.equal(args.length,arities[n]);
      bytes.push(4,n);
      for (const arg of args) walk(arg,depth+1);
    } else if (op === 'param') {
      bytes.push(5,n);
    } else {
      assert(['add','sub','mul'].includes(op));
      bytes.push({add:1,sub:2,mul:3}[op]);
      for (const arg of args) walk(arg,depth+1);
    }
  }
  for (const [,,body] of ir) walk(body,1);
  assert(bytes.length <= (bytes[0] === 3 ? 264 : functions.size ? 243 : 216));
  return Buffer.from(bytes);
}
for (const s of ['return true','return div(1,1)','fn f(x:Int)->Int{return x} return f(1)'])
  assert.throws(() => encode('program '+s));

// Independent prefix reader and instruction decoder. Consume both streams
// exactly, including unreachable right operands. Only record abstract events.
function validate(input,body) {
  const version = input[0], count = version === 1 ? 0 : input[1];
  assert(version === 1 || ([2,3,4].includes(version) && count >= 1 && count <= 16));
  assert(input.length <= [0,216,243,264,248+count][version] && body.length <= (count ? 1488 : 1136));
  let i = count ? 2 : 1, pc = 0, nodes = 0;
  const arities = Array(count+1).fill(0);
  if (version >= 3) {
    for (let j=0; j<count; j++) {
      arities[j] = input[i++];
      assert([0,2].includes(arities[j]));
    }
    if (version === 3) assert(arities.includes(2));
  }
  const starts = [], frames = [];
  let events,live,loop = false;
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
  function expr(depth,guard=false,initializer=false,nested=false) {
    assert(depth <= 16 && ++nodes <= 63);
    take('41ffcb');
    branch('0f88',48);
    events.push('fuel');
    const tag = input[i++];
    const statement = tag === 11 || tag === 12;
    if (nested) assert(statement && depth === 2);
    if (guard || statement) {
      if (statement) {
        assert(version === 4 && (nested || (initializer && depth === 1)));
        nodes += 3;
      }
      assert(statement || tag === 7 || tag === 8);
      expr(depth+1); take('50');
      expr(depth+1); take('50595839c8');
      take(tag === 7 || tag === 11 ? '0f9cc00fb6c0' : '0f94c00fb6c0');
      events.push(tag === 7 || tag === 11 ? 'lt' : 'eq');
      if (guard) return;
    }
    if (tag === 6 || statement) {
      if (!statement) {
        assert(version !== 4);
        expr(depth+1,true);
      }
      function arm() {
        if (!statement) return expr(depth+1);
        if (input[i] === 254) {
          i++;
          return expr(depth+1,false,false,true);
        }
        if (input[i] === 255) {
          i++;
          take('90');
          events.push(0); // discarded anonymous value
          return;
        }
        for (let j=0; ; j++) {
          const selector = input[i++];
          assert(j < 3 && selector < 32);
          const id = selector & 15;
          assert(id < frames.length && arities[id] === 0);
          take('41ffcb');
          branch('0f88',48);
          branch('e8',69+starts[id]);
          take('4881c400000000');
          events.push('fuel',{call:id,arity:0});
          if (selector < 16) break;
          nodes++;
          events.push('discard');
        }
      }
      take('85c00f84');
      const alt = pc+4+body.readInt32LE(pc);
      pc += 4;
      const test = {};
      events.push(test);
      arm();
      take('e9');
      const end = pc+4+body.readInt32LE(pc);
      pc += 4;
      const jump = {};
      events.push(jump);
      assert.equal(pc,alt);
      test.alt = events.length;
      arm();
      assert.equal(pc,end);
      jump.end = events.length;
    } else if (tag === 0) {
      take('b8');
      const value = body.readInt32LE(pc);
      assert.equal(value,input.readInt32LE(i));
      pc += 4; i += 4;
      events.push(value);
    } else if (tag === 10) {
      assert(version === 4 && !loop);
      loop = true;
      expr(depth+1); take('50');
      expr(depth+1); take('50');
      const step = input[i++];
      assert(step < frames.length && arities[step] === 2);
      take('817c240810270000');
      branch('0f87',48);
      take('6a00');
      const again = pc;
      take('8b04243b4424100f84');
      const end = pc+4+body.readInt32LE(pc);
      pc += 4;
      branch('e8',69+starts[step]);
      take('89442408ff0424');
      branch('e9',69+again);
      assert.equal(pc,end);
      take('595859');
      events.push({step});
    } else if (tag === 4) {
      const id = input[i++];
      assert(id < frames.length);
      for (let j=0; j<arities[id]; j++) {
        expr(depth+1);
        take('50');
      }
      branch('e8',69+starts[id]);
      take(arities[id] ? '4881c410000000' : '4881c400000000');
      events.push({call:id,arity:arities[id]});
    } else if (tag === 9) {
      const local = input[i++];
      assert(version === 4 && local < live);
      take('8b45');
      assert.equal(body.readInt8(pc++),-8*(local+1));
      events.push({local});
    } else if (tag === 5) {
      const slot = input[i++];
      assert(slot < arities[frames.length]);
      take('8b85');
      assert.equal(body.readInt32LE(pc),8*(1+arities[frames.length]-slot));
      pc += 4;
      events.push({slot});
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
    live = 0;
    const slots = version === 4 && id < count ? input[i++] : 0;
    assert(slots <= 8);
    while (live < slots) {
      expr(1,false,true);
      take('50');
      events.push('bind');
      live++;
    }
    expr(1);
    take(slots ? 'c9c3' : '5dc3');
    frames.push(events);
  }
  if (loop) assert(nodes <= 61);
  assert.equal(i,input.length);
  assert.equal(pc,body.length);
  return {frames,start:starts.at(-1)};
}

function model({frames},fuel) {
  function visit(id,args) {
    const stack = [], locals = [];
    for (let cursor=0; cursor<frames[id].length;) {
      const event = frames[id][cursor++];
      if (event === 'fuel') {
        if (--fuel < 0) return 'Limit';
      } else if (event === 'discard') {
        assert.equal(stack.length,1);
        stack.pop();
      } else if (event === 'bind') {
        assert.equal(stack.length,1);
        locals.push(stack.pop());
      } else if (typeof event === 'number') {
        stack.push(BigInt(event));
      } else if (typeof event === 'object') {
        if (event.alt) {
          const condition = stack.pop();
          assert.equal(typeof condition,'boolean');
          if (!condition) cursor = event.alt;
          continue;
        }
        if (event.end) {
          cursor = event.end;
          continue;
        }
        if (Object.hasOwn(event,'local')) {
          assert(event.local < locals.length);
          stack.push(locals[event.local]);
          continue;
        }
        if (Object.hasOwn(event,'slot')) {
          assert(event.slot < args.length);
          stack.push(args[event.slot]);
          continue;
        }
        if (Object.hasOwn(event,'step')) {
          let value = stack.pop();
          const count = Number(stack.pop());
          if (count < 0 || count > 10000) return 'Limit';
          for (let k=0; k<count; k++) {
            value = visit(event.step,[value,BigInt(k)]);
            if (typeof value === 'string') return value;
          }
          stack.push(value);
          continue;
        }
        assert(stack.length >= event.arity);
        const result = visit(event.call,stack.splice(stack.length-event.arity));
        if (typeof result === 'string') return result;
        stack.push(result);
      } else {
        const b = stack.pop(), a = stack.pop();
        if (event === 'lt' || event === 'eq') {
          stack.push(event === 'lt' ? a<b : a===b);
          continue;
        }
        const result = event === 'add' ? a+b : event === 'sub' ? a-b : a*b;
        if (result < -2147483648n || result > 2147483647n) return 'Overflow';
        stack.push(result);
      }
    }
    assert.equal(stack.length,1);
    return stack[0];
  }
  const result = visit(frames.length-1,[]);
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
const diff = 'fn diff(x:Int,y:Int)->Int{return sub(x,y)} ';
const firstArg = 'fn first(x:Int,y:Int)->Int{return x} ';
const two = program(diff,'diff(9,4)');
const almost = [...'lihgca'].map(c => c+'()').reduce((x,y) => 'add('+x+','+y+')');
const atBudget = program(fan+firstArg,'first('+almost+',0)');
const pastBudget = program(fan+firstArg,'first('+almost+',a())');
const maxWire = program('fn pair(a:Int,b:Int)->Int{return 0} '+defs(15),
  ('add('+tree(4)+','+tree(3)+')').replaceAll('add','pair'));
const params = [
  [two,5],[program(diff,'diff(4,9)'),-5],
  [program(diff,'diff(diff(9,3),diff(7,2))'),1],
  [program(diff,'diff(-2147483648,1)'),'Overflow'],
  [program(firstArg,'first(-2147483648,2147483647)'),-2147483648],
  [program(firstArg,'first(42,add(2147483647,1))'),'Overflow'],
  [program(diff+'fn swap(x:Int,y:Int)->Int{return diff(y,x)} ','swap(2,9)'),7],
  [program(fn('x','40')+'fn plus(x:Int,xx:Int)->Int{return add(x(),sub(xx,x))} ','plus(1,3)'),42],
  ['system art scale ( a : Int , b : Int ) -> Int { return mul(a,b) } return scale(6,7)',42],
  [program(fan+firstArg,'first(err(),m())'),'Overflow'],
  [program(fan+firstArg,'first(m(),err())'),'Limit'],
  [atBudget,0],[pastBudget,'Limit'],[maxWire,0],
];
const lazy = 'if lt(-2147483648,2147483647) { 42 } else { add(2147483647,1) }';
const choice = 'fn min(x:Int,y:Int)->Int{return if lt(x,y){x}else{y}} ';
const budgetIf = program(fan,'if eq(1,1){'+almost.replace('a()','0')+'}else{err()}');
const overIf = program(fan,'if eq(1,1){'+almost+'}else{err()}');
const nestedIf = n => 'if eq(1,1){'.repeat(n)+'1'+'}else{0}'.repeat(n);
const branches = [
  [lazy,42],['if lt(2147483647,-2147483648){mul(65536,65536)}else{-7}',-7],
  ['if eq(-2147483648,-2147483648){-1}else{0}',-1],
  ['if eq(-1,1){0}else{sub(-2147483648,1)}','Overflow'],
  ['if lt(0,0){0}else{42}',42],
  ['if eq(add(2147483647,1),0){1}else{2}','Overflow'],
  [program(choice,'min(9,-3)'),-3],
  [program(choice,'min(min(1,2),min(9,4))'),1],
  ['system art f()->Int{return if eq(0,1){0}else{6}} return mul(f(),7)',42],
  ['add(2,if eq(if lt(1,2){3}else{4},3){if eq(0,1){0}else{40}}else{1})',42],
  [program(fan,'if lt(err(),m()){1}else{2}'),'Overflow'],
  [program(fan,'if lt(m(),err()){1}else{2}'),'Limit'],
  [program(fan,'if eq(0,1){m()}else{42}'),42],
  [program(fan,'if eq(0,0){m()}else{err()}'),'Limit'],
  [budgetIf,0],[overIf,'Limit'],[nestedIf(12),1],
  ['if eq(1,2){'+tree(4)+'}else{42}',42],
];
// The hosted stage-three bootstrap parser checks the actual system syntax. Independently
// spell its two continuations as checked scalar functions for the JS oracles.
// Private names here are test data only. The Runelle parser uses indices.
const equivalents = new Map();
function pairBind(first,second,body,want,prior='',root='calc()',a='x',b='y') {
  const head = 'system '+prior;
  const source = head+'art calc()->Int{bind '+a+' = '+first+'\n bind '+b+'='+second+' return '+body+'} return '+root;
  const scalar = head+'art finish('+a+':Int,'+b+':Int)->Int{return '+body+'} '+
    'art step('+a+':Int,pad:Int)->Int{return finish('+a+','+second+')} '+
    'art calc()->Int{return step('+first+',0)} return '+root;
  assert.throws(() => parseScalar(source));
  assert.equal(third(Buffer.from(source)).status,0,source);
  assert(!equivalents.has(source));
  equivalents.set(source,scalar);
  return [source,want];
}
const levels = fan.slice(0,fan.indexOf('fn extra')).replaceAll('fn ','art ');
const expensive = [...'lihgc'].map(c => c+'()').reduce((x,y) => 'add('+x+','+y+')');
const boundExact = pairBind(expensive.replace('c()','add(b(),b())'),'x','y',0,levels);
const boundOver = pairBind(expensive,'x','y','Limit',levels);
const overflow = 'add(2147483647,1)';
const hiddenOverflow = pairBind(expensive,overflow,'y','Limit',levels);
const bindings = [
  pairBind('20','add(x,2)','add(x,y)',42),
  pairBind('6','mul(x,7)','y',42),
  pairBind('-2147483648','2147483647','x',-2147483648),
  pairBind('9','sub(4,x)','sub(y,x)',-14),
  pairBind('21','x','add(x,y)',42,'','add(calc(),0)'),
  pairBind('21','xx','add(xx,x)',42,'','calc()','xx','x'),
  pairBind('x()','add(x,x())','y',42,'art x()->Int{return 21} '),
  pairBind('bind()','add(x,1)','y',42,'art bind()->Int{return 41} '),
  pairBind('1','add(x,1)','add(x,y)',6,'','add(calc(),calc())'),
  pairBind('prev(6,7)','x','y',42,'art prev(x:Int,y:Int)->Int{return mul(x,y)} '),
  pairBind(overflow,'0','1','Overflow'),
  pairBind('1',overflow,'x','Overflow'),
  pairBind('2147483647','1','add(x,y)','Overflow'),
  pairBind(overflow,'m()','1','Overflow',levels),
  pairBind('m()',overflow,'1','Limit',levels),
  pairBind('l()','add(x,x)','add(y,y)',0,levels),
  pairBind(overflow,'0','x',42,'','42'),
  boundExact,boundOver,hiddenOverflow,
];
const cases = [...arithmetic,...calls,...params,...branches,...bindings];
assert.equal(arithmetic.length,39);
const block = body => 'system art calc()->Int{'+body+'} return calc()';
const badScope = [
  ...['bind x=x bind y=0 return y','bind x=y bind y=0 return y',
      'bind x=0 bind y=y return x','bind x=0 bind x=1 return x',
      'bind x=0 bind y=1 return z',
      'bind x=0 bind y=eq(x,0) return x','bind x=lt(1,2) bind y=0 return y',
      'bind x=1; bind y=2 return x','bind x:Int=1 bind y=2 return y',
      'let x=1 bind y=2 return y','bind x=1 bind y=2 x=3 return x',
      'bind x=1 bind y=2 return','bind x=1 bind y=2 return y()',
      'bind while=1 bind x=2 return x','bind return=0 bind y=1 return y',
      'bind x=1 bind y=2 return step()'].map(block),
  'system art calc()->Int{bind x=1 bind y=x return y} return x',
  'system art calc()->Int{bind x=1 bind y=x return y} return finish(1,2)',
  'system art calc(x:Int,z:Int)->Int{bind x=1 bind y=x return y} return calc(0,1)',
  'program fn calc()->Int{bind x=1 bind y=2 return x} return calc()',
  'system bind x=0 bind y=1 return y',
];
for (const source of badScope) assert.notEqual(third(Buffer.from(source)).status,0,source);
// Legacy helper-cost replays require an explicit private transport byte.
// Scope inspection has a different byte and never yields executable input.
const { inspect } = require('./scope');
const scopeRows = [];
const scopeRejected = [];
const sourceBoundary = second => 'system '+levels+
  'art calc()->Int{bind x=add('+expensive+',a()) bind y='+second+' return y} return calc()';
const diagnostic = [
  [sourceBoundary('x'),0],[sourceBoundary('a()'),0],
  ...bindings.map(([source,want]) => [source,want === 'Limit' ?
    (source === boundOver[0] ? 0 : 'Overflow') : want]),
  ...Array.from({length:9},(_,n) => {
    const chain = [...'abcdefgh'.slice(0,n)].map((c,i) =>
      'bind '+c+'=add('+(i ? 'abcdefgh'[i-1] : 'x')+',y) ').join('');
    return ['system art sum(x:Int,y:Int)->Int{'+chain+'return '+
      (n ? 'abcdefgh'[n-1] : 'x')+'} return sum(2,5)',2+5*n];
  }),
  ['system art a()->Int{bind x=21 return x} art b()->Int{bind x=a() return add(x,x)} return b()',42],
  [block('bind x=2 bind y=add(x,1) bind z=mul(y,14) return z'),42],
];
for (const [source,want] of diagnostic) {
  const {tree,blob,measure} = inspect(source);
  assert.equal(measure()[0],want,source);
  assert.deepEqual(third(Buffer.from(source)),{status:0,bytes:blob});
  // No while loop can spend the zero iteration budget. This prefix is
  // the only change even for calls that visit more than 10000 expressions.
  const limited = source.replace(/^system /,'system limit 0 ');
  assert.deepEqual(third(Buffer.from(limited)),{status:0,
    bytes:Buffer.concat([Buffer.from('41bd00000000','hex'),blob])});
  const framed = Buffer.from('\x02'+source);
  for (const host of [parse,seededParse])
    assert.deepEqual(host(framed),{status:0,bytes:tree},source);
  for (const host of hosts) assert.deepEqual(host(tree),{status:2,bytes:Buffer.alloc(0)});
  scopeRows.push({source,tree,blob});
}
assert.deepEqual(inspect(sourceBoundary('x')).measure(10000),[0,10000]);
assert.deepEqual(inspect(sourceBoundary('a()')).measure(10000),['Limit',10000]);
assert.deepEqual(inspect(sourceBoundary('a()')).measure(),[0,10001]);
const simple = inspect(bindings[0][0]);
assert.deepEqual(simple.measure(7),['Limit',7]);
assert.deepEqual(simple.measure(8),[42,8]);
assert.deepEqual(inspect(boundExact[0]).measure(),[0,9996]);
assert.deepEqual(inspect(boundOver[0]).measure(10000),[0,9997]);
assert.deepEqual(inspect(hiddenOverflow[0]).measure(10000),['Overflow',9998]);
const ninth = block('bind a=0 bind b=a bind c=b bind d=c bind e=d bind f=e bind g=f bind h=g bind i=h return i');
assert.equal(third(Buffer.from(ninth)).status,0);
for (const source of [...badScope,ninth,
    'system art calc(x:Int,y:Int)->Int{bind y=x return y} return calc(1,2)',
    'system art a()->Int{bind x=42 return x} art b()->Int{return x} return b()',
    'system art a()->Int{bind x=b() return x} art b()->Int{return 1} return a()',
    block('bind x=calc() return x'),block('bind x=read() return x')]) {
  assert.throws(() => inspect(source));
  scopeRejected.push('\x02'+source);
}
scopeRejected.push(...bindings.map(([s]) => s),'\x01system return 0','\x02program return 0','\x03system return 0');
for (const source of scopeRejected) {
  for (const host of [parse,seededParse])
    assert.deepEqual(host(Buffer.from(source)),{status:2,bytes:Buffer.alloc(0)},source);
}

const rejected = [
  ...['read','write','get','put','abort','band','shr','main'].map(name =>
    'system art '+name+'()->Int{return 0} '+block('bind x=1 bind y=2 return y').slice(7)),
  'system fn prev()->Int{return 1} '+block('bind x=1 bind y=x return x').slice(7),
  ...badScope,block('bind x=0 bind y=calc() return x'),
  ...['bind x=1 return x','bind x=1 bind y=x bind z=y return z',
      'bind x=read() bind y=2 return y','bind x=1 bind y=put(1,x) return x',
      'bind x=1 bind y=2 return if eq(0,0){x}else{y}',
      'bind toolong=1 bind y=2 return y','bind x='+chain(15)+' bind y=0 return y',
      'bind x='+tree(5)+' bind y=0 return y'].map(block),
  'system art calc()->Int{bind x=1 bind y=x return y} art f()->Int{return x} return calc()',
  'system art calc(a:Int,b:Int)->Int{bind x=a bind y=b return y} return calc(1,2)',
  'system '+defs(14).replaceAll('fn ','art ')+block('bind x=1 bind y=2 return y').slice(7),
  ...['lt(1,2)','eq(0,0)','if 1{1}else{2}','if lt(true,1){1}else{2}',
      'if eq(true,true){1}else{2}','if eq(1,2){true}else{2}',
      'if eq(1,1){1}else{lt(1,2)}','if eq(1,1){1}else{missing()}',
      'if eq(1,1){1}else{read()}','if lt(1,2){1}else{2147483648}',
      'if eq(1,1){1}else{div(1,0)}','if lt(0,1){1}','if eq(0,1)1 else{2}',
      'if lt(1){0}else{2}','if lt(1,2,3){0}else{1}','if lt(1,2){0}els{1}',
      'if eq(1,1){1}else{}','if eq(1,1){1}else{0',nestedIf(13),
      'if eq(1,1){1}else{'+tree(5)+'}'].map(s => 'program return '+s),
  program(choice,'if eq(1,1){1}else{min(0)}'),
  program(fn('f','if lt(0,1){1}else{f()}'),'f()'),
  program(diff,'diff()'),program(diff,'diff(1)'),program(diff,'diff(1,2,3)'),
  program(diff,'diff(1,)'),program(diff,'diff(1,true)'),program(diff,'diff(1,x)'),
  program(diff,'x'),program(diff+fn('other','y'),'other()'),
  program(diff+'fn next(a:Int,b:Int)->Int{return x} ','next(1,2)'),
  program(diff+diff,'diff(1,2)'),program(diff+fn('diff','1'),'1'),
  ...['x:Int,x:Int','x:Int,y:Bool','x:Int,y:Int,z:Int','x:Int,','x,y:Int',
      'add:Int,y:Int','true:Int,y:Int','toolong:Int,y:Int','X:Int,y:Int',
      'x1:Int,y:Int','x:Int y:Int'].map(args => program('fn f('+args+')->Int{return 1} ','1')),
  ...['missing','f(x,y)','diff(x,y)','read()','x()','x(1,2)'].map(body =>
    program('fn f(x:Int,y:Int)->Int{return '+body+'} '+diff,'1')),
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
for (const source of rejected.filter(s => s.includes('bind '))) {
  const replay = '\x01'+source;
  for (const host of [parse,seededParse])
    assert.deepEqual(host(Buffer.from(replay)),{status:2,bytes:Buffer.alloc(0)});
  scopeRejected.push(replay);
}
console.log(scopeRows.length,'scope trees and bootstrap byte comparisons,',scopeRejected.length,'gate and scope rejections');
console.log(rejected.length,'source rejections matched the bounded reference');
for (const [expression,want,shortFuel] of cases) {
  const source = /^(program|system)\b/.test(expression) ? expression : 'program return '+expression;
  const raw = Buffer.from(equivalents.has(source) ? "\x01"+source : source);
  const parsed = parse(raw);
  assert.equal(parsed.status,0);
  assert.deepEqual(parse(raw),parsed);
  assert.deepEqual(seededParse(raw),parsed);
  const input = parsed.bytes;
  const scalar = equivalents.get(source) ?? source;
  const reference = encode(scalar);
  assert.deepEqual(encode(scalar),reference);
  assert.deepEqual(input,reference);
  assert.equal(oracle(scalar),want);
  const { object,type } = compile(scalar,'linux-x64');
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
    if (host === stageThreeEmitter) roots.push([raw.toString(),want,bytes,packed,input,scalar]);
    if (expression === bindings[0][0]) {
      assert.equal(model(events,11),'Limit');
      assert.equal(model(events,12),42);
    }
    if (expression === hiddenOverflow[0]) {
      assert.equal(model(events,10001),'Limit');
      assert.equal(model(events,10002),'Overflow');
    }
    if (expression === boundExact[0]) assert.equal(model(events,9999),'Limit');
    if (expression === boundOver[0]) assert.equal(model(events,10001),0);
    if (expression === budgetIf) assert.equal(model(events,9999),'Limit');
    if (expression === overIf) assert.equal(model(events,10001),0);
    if (expression === maxWire) assert.equal(input.length,264);
    if (expression === atBudget) assert.equal(model(events,9999),'Limit');
    if (expression === pastBudget) assert.equal(model(events,10001),0);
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
    if (expression === left || expression === 'sub(mul(6,8),add(9,-3))' || expression === calls[0][0] || expression === two || expression === lazy) {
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

// Version 4 uses a separate request. An inspection record (128) remains
// invalid emitter input even if the source has no local declarations.
const locals = require('./locals');
const atFault = sourceBoundary(overflow).replace(',a()) bind y=',',0) bind y=');
const afterFault = sourceBoundary(overflow);
assert.deepEqual(inspect(atFault).measure(),['Overflow',10000]);
assert.deepEqual(inspect(afterFault).measure(),['Overflow',10001]);
const step = (body,expr,prior='') =>
  'system '+prior+'art step(x:Int,i:Int)->Int{return '+body+'} return '+expr;
const repeat = (n,seed,body='x',prior='') => step(body,'repeat('+n+','+seed+',step)',prior);
const addIndex = repeat(4,36,'add(x,i)');
const inc = 'add(x,1)', nearMax = 2147480316;
const start = 'art start()->Int{return '+nearMax+'} ';
const fullLoop = repeat(1,42,'x','art a()->Int{return '+tree(4)+'} art b()->Int{return '+chain(12)+'} art c()->Int{return 0} ');
assert.deepEqual(inspect(repeat(3332,'start()',inc,start),true).measure(),['Overflow',10000]);
assert.deepEqual(inspect(repeat(3332,'add('+nearMax+',0)',inc),true).measure(),['Overflow',10001]);
const repeated = [
  [fullLoop,42],
  [addIndex,42],[repeat(1,-10,'i'),0],[repeat(3,10,'sub(x,i)'),7],
  [repeat('add(2,3)','mul(3,4)','add(x,i)'),22],
  [repeat(0,-2147483648,overflow),-2147483648],
  [repeat(0,overflow),'Overflow'],[repeat(-1,42),'Limit'],
  [repeat(-2147483648,0),'Limit'],[repeat(10001,0,overflow),'Limit'],
  [repeat(2147483647,0),'Limit'],[repeat(10001,overflow),'Overflow'],
  [repeat(10000,0,overflow),'Overflow'],[repeat(1,2147483647,inc),'Overflow'],
  [repeat(9997,42),42],[repeat(9998,42),'Limit'],[repeat(10000,42),'Limit'],
  [repeat(3332,'start()',inc,start),'Overflow'],
  [repeat(3332,'add('+nearMax+',0)',inc),'Limit'],
  [repeat(overflow,'m()','x',levels),'Overflow'],
  [repeat('m()',overflow,'x',levels),'Limit'],
  [step(inc,'add(4,repeat(2,36,step))'),42],
  ['system art s(x:Int,i:Int)->Int{return add(x,i)} art unused()->Int{return repeat(-1,0,s)} return 42',42],
  ['system art s(x:Int,i:Int)->Int{bind y=add(x,i) bind z=add(y,1) return z} return repeat(4,32,s)',42],
  ['system art s(x:Int,i:Int)->Int{bind y='+overflow+' return x} return repeat(0,42,s)',42],
  ['system art s(x:Int,i:Int)->Int{bind y='+overflow+' return x} return repeat(1,42,s)','Overflow'],
  ['system art s(x:Int,i:Int)->Int{return add(x,i)} art calc()->Int{bind x=4 bind y=repeat(x,36,s) return add(y,x)} return calc()',46],
  ['system art s(x:Int,i:Int)->Int{bind y=x return y} return repeat(4998,42,s)',42],
  ['system art s(x:Int,i:Int)->Int{bind y=x return y} return repeat(4999,42,s)','Limit'],
];
const badRepeat = [
  ...['repeat(1,2)','repeat(1,2,step())','repeat(1,2,step,3)','repeat(1,2,missing)',
      'repeat(true,2,step)','repeat(1,false,step)','repeat(1,2,read)',
      'repeat(repeat(1,2,step),0,step)','repeat(1,repeat(2,0,step),step)',
      'add(repeat(1,2,step),repeat(1,2,step))'].map(expr => step('x',expr)),
  'system art f()->Int{return 1} return repeat(0,1,f)',
  'system art f(x:Int,i:Int)->Int{return repeat(1,x,f)} return 1',
  'system art f()->Int{return repeat(1,2,s)} art s(x:Int,i:Int)->Int{return x} return f()',
  fullLoop.replace('art step','art d()->Int{return 0} art step'),
];
for (const source of badRepeat) assert.throws(() => locals.reference(source));
// Bootstrap expression statements. Each call consumes its normal visit
// and the visits of its body, even though its result is discarded.
const seq = (body,prior='art ping()->Int{return 7} ',root='calc()') =>
  'system '+prior+'art calc()->Int{'+body+'} return '+root;
const explode = 'art fail()->Int{return '+overflow+'} ';
const burst = n => seq('ping() '.repeat(n)+'return 42');
const tick = 'system art tick()->Int{return 1} art step(x:Int,i:Int)->Int{tick() return x} return repeat(';
const seqBudget = n => tick+n+',42,step)';
const finalFault = seed => 'system art tick()->Int{return 1} art step(x:Int,i:Int)->Int{tick() return x} '+
  explode+'art seed()->Int{return add(0,0)} art calc()->Int{bind x=repeat(3330,'+seed+',step) fail() return x} return calc()';
const faultAt = finalFault('add(0,0)'), faultAfter = finalFault('seed()');
assert.deepEqual(inspect(faultAt,true).measure(),['Overflow',10000]);
assert.deepEqual(inspect(faultAfter,true).measure(),['Overflow',10001]);
const census = require('./inventory').inventory();
assert.deepEqual(census.map(r =>
  [r.arts,r.expressions,r.statements,r.discarded,r.earlier,r.branches,r.loops,r.binds,r.repeat]),[
  [41,1269,323,180,171,79,12,0,0],[31,1433,435,173,165,59,4,0,0],
  [55,2167,655,396,388,149,15,0,0],[8,184,68,16,16,2,2,0,0],
]);
assert.deepEqual(census.map(({shapes:s}) =>
  [s.single,s.shallow,s.sequence,s.long,s.nested,s.other]),[
  [22,2,1,0,17,37],[26,0,0,0,18,15],[67,2,0,0,29,51],[0,0,0,0,0,2],
]);
const sequences = [
  [faultAt,'Overflow'],[faultAfter,'Limit'],
  [burst(1),42],[burst(8),42],
  [seq('ping ( ) ping() return-42'),-42],
  [seq('ping() bind x=20 ping() bind y=add(x,2) ping() return add(x,y)'),42],
  [seq('bind ping=21 ping() return add(ping,ping)'),42],
  [seq('bind() bind x=42 bind() return x','art bind()->Int{return 0} '),42],
  [seq('bump() skip() header() return 42',
    'art bump()->Int{return 0} art skip()->Int{bump() return 1} art header()->Int{return 2} '),42],
  [seq('ping() return 21',undefined,'add(calc(),calc())'),42],
  ['system art p()->Int{return 0} art f(x:Int,y:Int)->Int{p() bind z=sub(y,x) p() return z} return f(2,44)',42],
  [seq('fail() return 42',explode),'Overflow'],
  [seq('fail() return 42',explode,'42'),42],
  [seq('fail() m() return 0',levels+explode),'Overflow'],
  [seq('m() fail() return 0',levels+explode),'Limit'],
  [seqBudget(0),42],[seqBudget(3332),42],[seqBudget(3333),'Limit'],
  [seqBudget(3332).replace('3332,42','3332,add(21,21)'),'Limit'],
  [seqBudget(3332).replace('art step','art seed()->Int{return 42} art step').replace('3332,42','3332,seed()'),42],
  [seq('fail() return 1',explode,'repeat(0,42,step)').replace('art calc()','art step(x:Int,i:Int)'),42],
];
const badStatements = [
  burst(9),seq('bind x=1 '+'ping() '.repeat(8)+'return x'),
  ...['ping','ping(1)','ping(;','ping();','calc()','missing()','read()','write(0)',
      'get(0)','put(0,1)','abort(2)','1','add(1,2)','while ping() {}',
      'bind x=1 x()','bind x=1 ping() bind x=2','ping() bind x=y'].map(s => seq(s+' return 42')),
  seq('ping() return 42','art ping(x:Int,y:Int)->Int{return x} '),
  'system art calc()->Int{ping() return 0} art ping()->Int{return 42} return calc()',
  'system art ping()->Int{return 1} ping() return 0',
];
for (const source of badStatements) assert.throws(() => locals.reference(source));
const guarded = (stmt,tail='return 42',prior=explode) => seq(stmt+' '+tail,prior);
const pattern = guarded('if eq(1,1) {}else{bad()}','return 42',explode.replace('fail','bad'));
const both = guarded('bind x=20 if lt(x,21){ping()}else{fail()}',
  'bind y=add(x,2) ping() return add(x,y)',explode+'art ping()->Int{return 1} ');
const stepGuard = 'system art fail()->Int{return '+overflow+'} art step(x:Int,i:Int)->Int{'+
  'if lt(i,2498){}else{fail()} return x} ';
const exactJoin = stepGuard+'art calc()->Int{bind x=repeat(2498,42,step) if eq(x,42){}else{fail()} return x} return calc()';
const lateJoin = exactJoin.replace('art calc','art seed()->Int{return 42} art calc').replace('2498,42','2498,seed()');
const endFault = lateJoin.replace('2498,seed','2497,seed').replace('return x} return calc','fail() return x} return calc');
const delayed = endFault.replace('2497,seed()','2497,add(21,21)');
for (const [s,value,n] of [[exactJoin,42,10000],[lateJoin,42,10001],[endFault,'Overflow',10000],[delayed,'Overflow',10001]])
  assert.deepEqual(inspect(s,true).measure(),[value,n]);
// Ten guards occupy 60 static units, plus two returns and the root call.
const fullJoin = 'system art a()->Int{'+'if eq(0,0){}else{} '.repeat(8)+
  'return 42} art b()->Int{'+'if lt(0,1){a()}else{a()} '.repeat(2)+'return a()} return b()';
// The digit guard and declaration dispatch mirror real compiler syntax.
const digitGuard = (x,y) => seq('bind sign=1 if eq(x,-214748364){if lt(add(55,sign),y){bad()}else{}}else{} return add(sign,41)',
  explode.replace('fail','bad'),'calc('+x+','+y+')').replace('calc()','calc(x:Int,y:Int)');
const dispatch = token => guarded('bind kind=1876 if eq('+token+',kind){decl()}else{if eq(kind,1876){record()}else{bad()}}',
  'return 42','art decl()->Int{return 1} art record()->Int{return 2} '+explode.replace('fail','bad'));
const acceptedGuard = guarded('if lt(1,2){if eq(0,1){}else{}}else{}');
const twoGuards = guarded('bind x=42 if eq(x,42){if eq(42,x){}else{fail()}}else{if eq(x,42){fail()}else{}}','bind y=0 return add(x,y)');
const wideArm = guarded('if eq(1,2){if eq('+'add(1,'.repeat(10)+'1'+')'.repeat(10)+',11){fail()}else{}}else{}');
const tightGuard = lateJoin.replace('2498,seed()', '2497,seed()').replace('if eq(x,42){}','if eq(x,42){if eq(42,x){}else{fail()}}');
const tightFault = endFault.replace('seed(),step','42,step').replace('if eq(x,42){}','if eq(x,42){if eq(42,x){}else{fail()}}').replace('2497,42','2496,add(21,21)');
for (const [s,value] of [[tightGuard,42],[tightFault,'Overflow']]) {
  assert.deepEqual(inspect(s,true).measure(),[value,10000]);
  assert.deepEqual(inspect(s.replace('if eq(42,x)','if eq(seed(),x)'),true).measure(),[value,10001]);
}
const shallowCases = [
  [acceptedGuard,42],[digitGuard(-214748364,56),42],[digitGuard(-214748364,57),'Overflow'],
  [digitGuard(0,57),42],[dispatch(1876),42],[dispatch(1875),42],
  [dispatch(1875).replace('kind=1876','kind=0'),'Overflow'],
  [twoGuards,42],[twoGuards.replace('x=42','x=41'),41],[wideArm,42],
  [guarded('if eq(0,0){}else{if eq('+overflow+',0){}else{}}'),42],
  [guarded('if eq(0,1){}else{if eq('+overflow+',0){}else{}}'),'Overflow'],
  [guarded('if eq(1,1){if eq(0,0){fail()}else{m()}}else{}','m() return 0',levels+explode),'Overflow'],
  [guarded('if eq(1,1){if eq(0,1){fail()}else{m()}}else{}','fail() return 0',levels+explode),'Limit'],
  [tightGuard,42],[tightGuard.replace('if eq(42,x)','if eq(seed(),x)'),'Limit'],
  [tightFault,'Overflow'],[tightFault.replace('if eq(42,x)','if eq(seed(),x)'),'Limit'],
];
// Same arm shape as parse.runelle decl(), with pure stand-ins only.
const trio = 'scan() result() expr()';
const parserCalls = 'art scan()->Int{return 1} art result()->Int{return 2} art expr()->Int{return 3} ';
const parserShape = guarded('bind x=40 if eq(ch(),98){binds()}else{'+trio+'}',
  'bind y=add(x,2) return y', parserCalls+'art ch()->Int{return 97} art binds()->Int{return 4} ');
const twoCalls = guarded('if eq(1,1){fail() fail()}else{}');
const innerCalls = guarded('if eq(1,1){}else{if eq(0,0){fail() fail()}else{}}');
const highWater = seq('if eq(0,0){ping() ping() ping()}else{ping() ping() ping()} '.repeat(6)+'return 42');
const order = arm => guarded('if eq(1,1){'+arm+'}else{}','m() return 0',levels+explode);
const timedArm = (seed,arm) => stepGuard+parserCalls+'art zero()->Int{return 0} art seed()->Int{return 42} '+
  'art calc()->Int{bind x=repeat(2496,'+seed+',step) if eq(x,42){'+arm+'}else{fail()} return x} return calc()';
const trioAt = timedArm('add(0,42)',trio);
const trioLate = timedArm('add(0,seed())',trio);
const middleAt = timedArm('add(0,seed())','scan() fail() expr()');
const middleLate = timedArm('add(zero(),seed())','scan() fail() expr()');
for (const [s,value,cost] of [[trioAt,42,10000],[trioLate,42,10001],
  [middleAt,'Overflow',10000],[middleLate,'Overflow',10001],
  [order('fail() m() a()'),'Overflow',8],[order('a() fail() m()'),'Overflow',10]])
  assert.deepEqual(inspect(s,true).measure(),[value,cost]);
const armCases = [
  [parserShape,42],[parserShape.replace('return 97','return 98'),42],
  [twoCalls,'Overflow'],[innerCalls,42],[highWater,42],
  [guarded('if lt(-1,0){'+trio+'}else{fail() fail() fail()}','return 42',parserCalls+explode),42],
  [guarded('if eq(0,1){}else{if eq(1,1){'+trio+'}else{fail()}}','return 42',parserCalls+explode),42],
  [seq('bind x=1 if eq(x,1){ping()ping()}else{} bind y=41 return add(x,y)'),42],
  [order('fail() m() a()'),'Overflow'],[order('a() fail() m()'),'Overflow'],
  [order('m() fail() a()'),'Limit'],[order('a() m() fail()'),'Limit'],
  [order('a() a() fail()'),'Overflow'],[order('a() a() a()'),'Limit'],
  [trioAt,42],[trioLate,'Limit'],[middleAt,'Overflow'],[middleLate,'Limit'],
];
const joined = [
  ...armCases,
  ...shallowCases,
  [fullJoin,42],
  [pattern,42],[both,42],[both.replace('x=20','x=21'),'Overflow'],
  [guarded('if eq(1,2){fail()}else{}'),42],
  [guarded('if lt(-2147483648,2147483647){}else{fail()}'),42],
  [guarded('if lt(0,-1){}else{fail()}'),'Overflow'],
  [guarded('if eq(1,1){fail()}else{}'),'Overflow'],
  [guarded('if eq('+overflow+',1){}else{}'),'Overflow'],
  [guarded('if lt(1,'+overflow+'){}else{}'),'Overflow'],
  [guarded('if eq(1,1){}else{}','fail() return 1'),'Overflow'],
  [guarded('if eq(1,1){fail()}else{}','m() return 0',levels+explode),'Overflow'],
  [guarded('if eq(1,1){m()}else{}','fail() return 0',levels+explode),'Limit'],
  [guarded('if eq(1,1){}else{m()}','fail() return 0',levels+explode),'Overflow'],
  [guarded('if eq(0,0){}else{} '.repeat(8)),42],
  [guarded('if eq(1,2){fail()}else{} if lt(0,1){}else{fail()}'),42],
  [seq('bind y=add(a,b) if eq(y,42){}else{fail()} return y',explode,'calc(2,40)').replace('calc()','calc(a:Int,b:Int)'),42],
  [exactJoin,42],[lateJoin,'Limit'],[endFault,'Overflow'],[delayed,'Limit'],
  [stepGuard+'return repeat(0,42,step)',42],
];
const badGuards = [
  highWater.replace('return 42','ping() return 42'),
  ...['fail() fail() fail() fail()','fail() missing()','fail() read()','fail() fail() calc()',
      'fail() fail(1)','fail() fail() bind x=1','fail() if eq(1,1){}else{}',
      'fail() fail() abort(2)','fail() fail() fail(','fail() fail() return 1',
      'fail() fail() write(0)','fail() fail() fail();'].map(arm=>guarded('if eq(1,1){}else{'+arm+'}')),
  guarded('if eq(1,1){}else{fail() pair()}','return 42',explode+'art pair(x:Int,y:Int)->Int{return x} '),
  ...['if eq(0,0){if eq(0,0){}else{}}else{}','if eq(0,0){missing()}else{}',
      'if eq(0,0){bind x=1}else{}',
      'if eq(0,0){read()}else{}','if eq(0,0){calc()}else{}',
      'if eq(0,0){}','if eq(0,0){}else{fail(1)}','if lt(x,1){}else{}',
      'if eq(0,0){}else{} fail()'].map(s=>guarded('if eq(1,1){}else{'+s+'}')),
  fullJoin.replace('if eq(0,0){}','if eq(0,0){if lt(1,2){}else{}}'),
  fullJoin.replace('return a()', 'a() return a()'),
  ...['if eq(1,1){}','if eq(1,1){}else','if eq(1,1){}else{missing()}',
      'if eq(1,1){}else{calc()}','if eq(1,1){}else{read()}','if eq(1,1){}else{fail(1)}',
      'if lt(0,1){return 1}else{}',
      'if lt(0,1){bind x=1}else{}',
      'if 1{}else{}','if add(1,1){}else{}','if eq(1){}else{}','if lt(x,1){}else{} bind x=1',
      'if eq(0,0){}else{} '.repeat(9)].map(s=>guarded(s)),
  guarded('if eq(0,0){}else{fail()}','return 42','art fail(a:Int,b:Int)->Int{return a} '),
  guarded('if eq(0,0){bind x=1}else{}','return x'),
];
for (const s of badGuards) assert.throws(() => locals.reference(s));
const directCases = [
  ...joined,
  ...sequences,
  ...repeated,
  ...scopeRows.map(({source}) => [source,inspect(source).measure(10000)[0]]),
  [atFault,'Overflow'],[afterFault,'Limit'],
  ['system art a(x:Int,y:Int)->Int{bind p=add(x,y) bind q=mul(p,y) return sub(q,x)} '+
   'art b()->Int{bind x=3 bind z=a(x,4) return add(a(x,4),z)} return b()',50],
  [block('bind a=1 bind b=a bind c=b bind d=c bind e=d bind f=e bind g=f bind h=g return add(a,h)'),2],
];
for (const [source,want] of directCases) {
  const raw = '\x03'+source;
  const {prefix,measure,loop,statements} = locals.reference(source);
  assert.equal(measure(10000)[0],want);
  if (loop) {
    if (statements || source.includes('bind ')) assert.throws(() => parseScalar(source));
    else assert.equal(oracle(source),want);
  } else assert.deepEqual(third(Buffer.from(source)),{status:0,bytes:inspect(source).blob});
  for (const frontend of [parse,seededParse])
    assert.deepEqual(frontend(Buffer.from(raw)),{status:0,bytes:prefix});
  for (const host of hosts) {
    const result = host(prefix);
    assert.equal(result.status,0);
    assert.deepEqual(host(prefix),result);
    const body = result.bytes.subarray(549);
    const events = validate(prefix,body);
    assert.deepEqual(result.bytes,locals.envelope(body,events.start));
    const [,cost] = measure();
    for (const fuel of new Set([0,1,cost-1,cost,9997,9999,10000,10001]))
      assert.equal(model(events,fuel),measure(fuel)[0],source);
    if (loop && !statements && !source.includes('bind '))
      assert.deepEqual(result.bytes,compile(source,'linux-x64').object);
    if (statements && !loop)
      assert.deepEqual(inspect(source).measure(),measure());
    if (source === parserShape || source === twoGuards || source === wideArm || source === both || source === pattern || source === burst(8) || source === directCases.at(-1)[0] || source === addIndex) {
      for (let at=0; at<body.length; at++) {
        const bad = Buffer.from(body);
        bad[at] ^= 1;
        assert.throws(() => validate(prefix,bad));
      }
    }
    if (host === stageThreeEmitter) roots.push([raw,want,body,result.bytes,prefix,source]);
  }
}
const directBad = [
  ...[twoCalls,innerCalls,parserShape].flatMap(s=>[s,'\x01'+s,'\x02'+s]),
  acceptedGuard,'\x01'+acceptedGuard,'\x02'+acceptedGuard,
  ...badGuards.map(s=>'\x03'+s),pattern,'\x01'+pattern,'\x02'+pattern,
  ...badStatements.map(s => '\x03'+s),burst(1),'\x01'+burst(1),'\x02'+burst(1),
  ...badRepeat.map(s => '\x03'+s),'\x02'+addIndex,'\x01'+addIndex,
  ...scopeRejected.filter(s => s.startsWith('\x02')).map(s => '\x03'+s.slice(1)),
  ...['bind x=1 return if eq(x,1){x}else{0}','bind x=1 while x{} return x',
      'bind x=0 bind y=write(x) return y','bind x=0 x=1 return x'].map(body => '\x03'+block(body)),
];
for (const raw of directBad)
  for (const frontend of [parse,seededParse])
    assert.deepEqual(frontend(Buffer.from(raw)),{status:2,bytes:Buffer.alloc(0)});
scopeRejected.push(...directBad);
const single = locals.reference(block('bind x=1 return x')).prefix;
const lit = [0,1,0,0,0];
const loopTree = locals.reference(addIndex).prefix;
const maxLoop = locals.reference(fullLoop).prefix;
assert.equal(maxLoop[6],0); // no locals on first of four declarations
const guardTree = locals.reference(pattern).prefix;
const fullGuardTree = locals.reference(fullJoin).prefix;
const shallowTree = locals.reference(acceptedGuard).prefix;
const marker = shallowTree.indexOf(254);
assert(marker > 0);
const orderedTree = locals.reference(parserShape).prefix;
const trioStart = orderedTree.indexOf(Buffer.of(16,17,2));
assert(trioStart > 0);
const invalidArm = (...selectors) => Buffer.concat([orderedTree.subarray(0,trioStart),
  Buffer.from(selectors),orderedTree.subarray(trioStart+3)]);
const fullArms = locals.reference(highWater).prefix;
assert.equal(fullArms[10],6);
const malformedLocals = [
  Buffer.concat([fullArms.subarray(0,10),Buffer.of(7,4,0),fullArms.subarray(11)]),
  ...[16,17,18,32,254,255,5,15].map(id=>invalidArm(16,17,id)),
  ...[32,254,255,21,31].map(id=>invalidArm(16,id,2)),
  invalidArm(16,17,18,0),invalidArm(32,0),invalidArm(16,254,11,...lit,...lit,255,255),
  ...[1,2,3].map(n=>orderedTree.subarray(0,trioStart+n)),
  Buffer.of(4,3,0,2,0,0,...lit,0,...lit,1,11,...lit,...lit,16,1,255,...lit,...lit),
  Buffer.of(4,3,0,2,0,0,...lit,0,...lit,1,11,...lit,...lit,17,0,255,...lit,...lit),
  ...Array.from({length:shallowTree.length-marker},(_,j)=>shallowTree.subarray(0,marker+j)),
  ...[0,4,6,7,10,13,254,255].map(tag=>Buffer.concat([shallowTree.subarray(0,marker+1),Buffer.of(tag),shallowTree.subarray(marker+2)])),
  Buffer.of(4,1,0,1,11,...lit,...lit,254,...lit,255,...lit,...lit),
  Buffer.of(4,1,0,1,11,...lit,...lit,254,12,...lit,...lit,254,11,...lit,...lit,255,255,255,255,...lit,...lit),
  Buffer.of(4,1,0,1,11,...lit,...lit,254,12,9,0,...lit,255,255,255,...lit,...lit),
  Buffer.concat([fullGuardTree.subarray(0,-2),Buffer.of(1,4,1,4,1)]),
  ...Array.from({length:guardTree.length-1},(_,j)=>guardTree.subarray(0,j+1)),
  ...[1,2,254].map(id=>Buffer.of(4,1,0,1,11,...lit,...lit,255,id,...lit,...lit)),
  Buffer.of(4,2,2,0,0,...lit,1,12,...lit,...lit,0,255,...lit,...lit),
  Buffer.of(4,1,0,0,...lit,11,...lit,...lit,255,255),
  Buffer.of(4,1,0,1,1,11,...lit,...lit,255,255,...lit,...lit,...lit),
  Buffer.of(1,12,...lit,...lit,255,255),
  Buffer.concat([maxLoop.subarray(0,6),Buffer.of(1,...lit),maxLoop.subarray(7)]),
  ...Array.from({length:loopTree.length-1},(_,j) => loopTree.subarray(0,j+1)),
  ...[1,255].map(index => Buffer.concat([loopTree.subarray(0,-1),Buffer.of(index)])),
  Buffer.of(4,1,0,0,...lit,10,...lit,...lit,0),
  Buffer.of(4,1,2,0,...lit,10,10,...lit,...lit,0,...lit,0),
  Buffer.of(4,1,2,0,10,...lit,...lit,0,...lit),
  Buffer.of(1,10,...lit,...lit,0),Buffer.of(3,1,2,...lit,10,...lit,...lit,0),
  Buffer.of(4,0),Buffer.of(4,17),Buffer.of(4,1,1),Buffer.of(4,1,0,9),
  Buffer.of(4,1,0,1,9,0,...lit,4,0), // reads its own unfinished slot
  Buffer.of(4,1,0,2,...lit,9,1,...lit,4,0),
  Buffer.of(4,1,0,1,...lit,9,1,4,0),
  Buffer.of(4,1,0,1,...lit,9,255,4,0),
  Buffer.of(4,1,0,1,...lit,9,0,9,0), // root cannot read an art's slot
  Buffer.of(4,2,0,0,1,...lit,9,0,0,9,0,4,1), // stale earlier frame
  Buffer.of(4,1,0,0,6,7,...lit,...lit,...lit,...lit,4,0),
  Buffer.of(1,9,0),Buffer.concat([single,Buffer.of(0)]),
  ...Array.from({length:single.length-1},(_,i) => single.subarray(0,i+1)),
];
console.log(repeated.length,'repeat cases,',repeated.filter(([s]) => !s.includes('bind ')).length,'checked against public scalar interpreter and ELF');
console.log(directCases.length,'version 4 objects,',directBad.length,'source and',malformedLocals.length,'prefix rejections');

const valid = encode('program return '+left);
const mixed = encode('program return sub(mul(6,8),add(9,-3))');
const validCall = encode(calls[0][0]);
const pair = encode(two);
const conditional = encode('program return if lt(1,2){3}else{4}');
const invalid = [
  ...Array.from({length:conditional.length-1},(_,n) => conditional.subarray(0,n+1)),
  ...[[1,7],[1,8],[2,0],[2,6],[2,9],[3,7],[8,8],[13,7],[18,8],[18,255]].map(([at,tag]) => {
    const bad = Buffer.from(conditional);
    bad[at] = tag;
    return bad;
  }),
  Buffer.concat([conditional,Buffer.of(0)]),
  Buffer.of(3,0),Buffer.of(3,17),Buffer.of(3,1,1),Buffer.of(3,1,3),
  Buffer.of(3,1,0,0,0,0,0,0,0,0,0,0,0),
  Buffer.of(1,5,0),Buffer.of(2,1,5,0,4,0),Buffer.of(3,1,2,5,2,5,0),
  Buffer.of(3,1,2,5,0,5,1),Buffer.of(3,1,2,5,0,4,0,5,0,5,1),
  Buffer.of(3,1,2,4,0,5,0,5,1,0,0,0,0,0),
  Buffer.concat([pair,Buffer.of(0,1,0,0,0)]),
  ...Array.from({length:pair.length-1},(_,n) => pair.subarray(0,n+1)),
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
for (const input of [...invalid,...malformedLocals]) {
  for (const host of hosts) assert.deepEqual(host(input),{status:2,bytes:Buffer.alloc(0)});
}
console.log(cases.length,'valid and',invalid.length,'invalid fixtures passed on both hosted builds');

// The optional Linux test consumes only these fixed compiler outputs after
// all hosted checks, including every malformed-input rejection, have passed.
assert.equal(roots.length,cases.length+directCases.length);
const hostTarget = process.platform+'-'+process.arch;
if (hostTarget === 'win32-x64' || hostTarget === 'darwin-arm64' ||
    (hostTarget === 'linux-x64' && require.main !== module)) {
  const reader = require('./native-bootstrap').qualify({
    seedBytes,compilerBytes:thirdBytes,parserBytes:parser,emitterBytes:emitter,
    fixtures:roots,rejected:[...rejected,...scopeRejected],invalid:[...invalid,...scopeRows.map(r => r.tree),...malformedLocals],scopeRows,
  });
  if (hostTarget === 'linux-x64') qualifySnapshot(reader);
}
// Restore the checked source for assembly comparison after both replays.
// Only the historical helper cases use a transformed scalar source.
for (const row of roots) row[0] = row[5];
module.exports = roots;
