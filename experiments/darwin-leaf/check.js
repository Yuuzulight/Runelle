'use strict';
// Offline qualification only. No input, exported compiler, linker or executable.
const assert = require('node:assert/strict');
const { lower } = require('../../compiler/scalar');
const { fromScalarIR } = require('../../ir/schema');
const { validateModule } = require('../../ir/validator');
const { evaluateModule } = require('../../ir/evaluator');
const { validateMachoArm64 } = require('../../bootstrap/prelink-validate');
const { run } = require('../../runelle/pure');
const decode = require('./decode');

function leaf(mod) {
  validateModule(mod);
  const entry = mod.functions[mod.entry].body;
  const helper = mod.functions[0];
  const calls = entry.instructions.filter(i => i.op === 'call' || i.op === 'repeat');
  const [call] = calls;
  const final = call && call === entry.instructions.at(-1) && entry.terminator.value === call.id;
  let resumeBL;
  if (mod.functions.length !== 1) {
    // validateModule has checked the callee, arguments and result. Direct
    // calls may mix scalar types. Only repeat requires a shared state type.
    assert.ok(mod.functions.length === 2 && mod.entry === 1 &&
      calls.length === 1 && call.callee === 0 &&
      helper.params.length === 2 && (final || call.op === 'call'),
      'unsupported functions');
    if (call.op === 'repeat') {
      assert.ok(helper.params[0].type === call.type && helper.params[1].type === 'Int' &&
        helper.returnType === call.type, 'unsupported repeat signature');
    }
  }
  let instructionsLeft = 32;
  const words = [], edges = [], divisionEdges = [], regs = new Map();
  const put = w => words.push(w);
  const mov = (d, n) => put(0x52800000 + (n & 65535) * 32 + d);
  function branch(cond) {
    edges.push([words.length, cond]);
    put(0);
  }
  function repeat(i) {
    // IR has already evaluated count, then seed. Unsigned HI catches negatives too.
    put(0x2a0003e2 + regs.get(i.count) * 65536);
    put(0x2a0003e1 + regs.get(i.seed) * 65536);
    mov(15, 10000);
    put(0x6b0f005f); // cmp w2,w15
    put(0x54000069); // b.ls valid
    mov(2, 3);       // invalid count retains remaining fuel
    put(0xd65f03c0);
    put(0x35000042); // valid: cbnz w2,enter
    put(0xd65f03c0); // zero count returns seed, status already zero

    put(0xa9bf7bfd); // enter: save fp/lr
    put(0x910003fd);
    put(0xa9bf53f3); // stp x19,x20,[sp,#-16]!
    put(0x2a0203f3); // mov w19,w2 (count)
    mov(20, 0);      // i
    put(0x2a1403e2); // loop: mov w2,w20 (w0 fuel, w1 acc)
    put(0x94000008); // bl helper
    put(0x35000082); // cbnz w2,restore on first fault
    put(0x11000694); // add w20,w20,#1, proven i < count <= 10000
    put(0x6b13029f); // cmp w20,w19
    put(0x54ffff63); // b.lo loop (-5 words)
    put(0xa8c153f3); // restore: ldp x19,x20,[sp],#16
    put(0xa8c17bfd);
    put(0xd65f03c0);
  }
  // A straight-line continuation may read one pre-call value. Look only
  // at operands already allocated, never at future definitions or the result.
  function liveAcrossCall() {
    const live = new Set();
    function read(id) {
      if (regs.has(id)) live.add(regs.get(id));
    }
    for (const i of entry.instructions.slice(entry.instructions.indexOf(call) + 1)) {
      if (i.op === 'charge' || i.op === 'const') continue;
      if (i.op === 'not') read(i.operand);
      else {
        assert.ok(['add','sub','mul','div','eq','lt'].includes(i.op), 'unsupported continuation');
        read(i.lhs);
        read(i.rhs);
      }
    }
    read(entry.terminator.value);
    assert.ok(live.size <= 1, 'unsupported live set');
    return [...live][0];
  }
  function block({instructions, terminator}, destination) {
    instructionsLeft -= instructions.length;
    assert.ok(instructionsLeft >= 0, 'instruction cap');
    for (const i of instructions) {
      assert.ok(i.cost <= 4095, 'imm12');
      if (i.cost) {
        put(0x71000000 + i.cost * 1024); // subs w0,w0,#cost
        branch(3); // lo
      }
      if (i.op === 'charge') continue;
      if (i.op === 'repeat') {
        assert.ok(i === call && instructions === entry.instructions, 'unsupported repeat');
        return repeat(i);
      }
      if (i.op === 'call') {
        assert.ok(i === call && instructions === entry.instructions, 'unsupported call');
        // w0 retains shared fuel. Arguments have already evaluated in IR order.
        // Full W words carry signed Int or canonical Bool. Neither move
        // overwrites an SSA source (w3..w15). Do not coerce a Bool here.
        for (const [arg, id] of i.args.entries()) {
          const src = regs.get(id);
          assert.ok(src >= 3 && src <= 15, 'invalid call argument register');
          put(0x2a0003e1 + arg + src * 65536);
        }
        put(0xa9bf7bfd); // stp x29,x30,[sp,#-16]!
        put(0x910003fd); // mov x29,sp
        if (!final) {
          const live = liveAcrossCall();
          const result = 3 + regs.size;
          assert.ok(result <= 15, 'register cap');
          if (live) put(0xb81f0fe0 + live); // str wN,[sp,#-16]!
          resumeBL = words.length;
          put(0); // helper follows the successful entry return
          if (live) put(0xb84107e0 + live); // ldr wN,[sp],#16
          put(0xa8c17bfd); // restore before propagating any helper fault
          put(0x34000042); // cbz w2,success
          put(0xd65f03c0);
          put(0x2a0103e0 + result); // success: mov wD,w1
          regs.set(i.id, result);
          continue;
        }
        put(0x94000003); // bl helper, immediately after restore and ret
        put(0xa8c17bfd); // ldp x29,x30,[sp],#16
        put(0xd65f03c0); // forward w0/w1/w2 unchanged on success or fault
        return;
      }
      const d = 3 + regs.size;
      assert.ok(d <= 15, 'register cap');
      regs.set(i.id, d);
      if (i.op === 'param') {
        put(0x2a0003e0 + (1 + i.index) * 65536 + d);
      } else if (i.op === 'const') {
        mov(d, i.value);
        put(0x72a00000 + (i.value >>> 16) * 32 + d);
      } else if (i.op === 'if') {
        // The validator guarantees unique SSA ids and lexical dominance.
        // Allocate both arms statically, debit only the arm actually entered.
        const test = words.length;
        put(0);
        block(i.then, d);
        const jump = words.length;
        put(0);
        const offset = words.length - test;
        assert.ok(offset > 0 && offset < 2 ** 18);
        words[test] = 0x34000000 + offset * 32 + regs.get(i.cond); // cbz
        block(i.else, d);
        const skip = words.length - jump;
        assert.ok(skip > 0 && skip < 2 ** 25);
        words[jump] = 0x14000000 + skip; // b
      } else if (i.op === 'div') {
        const lhs = regs.get(i.lhs), rhs = regs.get(i.rhs);
        // A64 SDIV alone reports neither fault. Check zero first. When rhs
        // is -1, subtraction from zero sets V exactly for INT_MIN.
        divisionEdges.push([words.length, rhs]);
        put(0); // cbz wR,division
        put(0x3100041f + rhs * 32);    // cmn wR,#1
        put(0x54000061);               // b.ne divide
        put(0x6b0003ff + lhs * 65536); // cmp wzr,wL
        branch(6);                     // b.vs overflow
        put(0x1ac00c00 + rhs * 65536 + lhs * 32 + d); // sdiv wD,wL,wR
      } else if (['add','sub','mul','lt','eq'].includes(i.op)) {
        const operands = regs.get(i.rhs) * 65536 + regs.get(i.lhs) * 32;
        if (i.op === 'add' || i.op === 'sub') {
          put((i.op === 'add' ? 0x2b000000 : 0x6b000000) + operands + d);
          branch(6); // vs
        } else if (i.op === 'mul') {
          put(0x9b207c00 + operands + d); // smull xd,wn,wm
          put(0xeb20c01f + d * 65536 + d * 32); // cmp xd,wd,sxtw
          branch(1); // ne
        } else {
          put(0x6b00001f + operands); // cmp
          put((i.op === 'lt' ? 0x1a9fa7e0 : 0x1a9f17e0) + d); // cset
        }
      } else if (i.op === 'not') {
        put(0x52000000 + regs.get(i.operand) * 32 + d); // eor #1
      } else throw Error('unsupported ' + i.op);
    }
    put(0x2a0003e0 + regs.get(terminator.value) * 65536 + destination);
  }
  function finish(status) {
    mov(2, status);
    put(0xd65f03c0);
  }
  block(entry, 1);
  if (mod.functions.length === 2) {
    if (resumeBL !== undefined) {
      finish(0);
      const delta = words.length - resumeBL;
      assert.ok(delta > 0 && delta < 2 ** 25);
      words[resumeBL] = 0x94000000 + delta;
    }
    regs.clear(); // SSA names and register allocation are function-local
    block(helper.body, 1);
  }
  finish(0);
  const limit = words.length;
  mov(0, 0);
  finish(3);
  const overflow = words.length;
  finish(1);
  for (const [at, cond] of edges) {
    const delta = (cond === 3 ? limit : overflow) - at;
    assert.ok(delta > 0 && delta < 2 ** 18);
    words[at] = 0x54000000 + delta * 32 + cond;
  }
  // Leave every pre-division fixture byte-identical.
  if (divisionEdges.length) {
    for (const [at, rhs] of divisionEdges) {
      const delta = words.length - at;
      assert.ok(delta > 0 && delta < 2 ** 18);
      words[at] = 0x34000000 + delta * 32 + rhs;
    }
    finish(2);
  }
  const text = Buffer.alloc(words.length * 4);
  words.forEach((w, j) => text.writeUInt32LE(w, j * 4));
  return text;
}

// Minimal in-memory MH_OBJECT specimen, no relocations or external references.
function specimen(text) {
  const sym = Math.ceil((232 + text.length) / 8) * 8;
  const b = Buffer.alloc(sym + 32);
  function fields(off, ...values) {
    values.forEach((v, j) => b.writeUInt32LE(v, off + j * 4));
  }
  fields(0, 0xfeedfacf, 0x0100000c, 0, 1, 3, 200);
  fields(32, 0x19, 152);
  fields(64, text.length, 0, 232, 0, text.length, 0, 5, 5, 1);
  b.write('__text', 104);
  b.write('__TEXT', 120);
  fields(144, text.length, 0, 232, 2, 0, 0, 0x80000400);
  fields(184, 0x32, 24, 1, 11 << 16); // macOS 11
  fields(208, 2, 24, sym, 1, sym + 16, 16);
  text.copy(b, 232);
  fields(sym, 1, 0x10f); // external N_SECT, section 1, offset zero
  b.write('_runelle_leaf', sym + 17);
  return b;
}

const boolRepeats = [
  ['repeat(0,true,flip)', true], ['repeat(0,false,flip)', false],
  ['repeat(1,false,flip)', true], ['repeat(3,true,flip)', false],
  ['repeat(4,true,flip)', true], ['repeat(-1,false,flip)', 'Limit'],
  ['repeat(10001,true,flip)', 'Limit'], ['repeat(10000,false,flip)', 'Limit'],
  ['repeat(2,lt(-1,0),flip)', true],
  ['repeat(10001,eq(div(1,0),0),flip)', 'Division'],
  ['repeat(1,true,pulse)', true], ['repeat(2,true,pulse)', false],
  ['repeat(3,true,pulse)', 'Division'], ['repeat(1,false,pulse)', 'Division'],
  ['repeat(0,false,pulse)', false],
];
// Fixed qualification sources. The emitter sees validated IR only.
const declarations = new Map([
  ['less','less(a:Int,b:Int)->Bool{return lt(a,b)}'],
  ['mask','mask(on:Bool,x:Int)->Int{return if on { x } else { 0 }}'],
  ['pick','pick(x:Int,on:Bool)->Int{return if on { x } else { sub(0,x) }}'],
  ['flag','flag(x:Int,on:Bool)->Bool{return not(on)}'],
  ['both','both(a:Bool,b:Bool)->Bool{return if a { b } else { false }}'],
  ['weight','weight(a:Bool,b:Bool)->Int{return if a { 1 } else { if b { 2 } else { 0 } }}'],
  ['pulse','pulse(x:Bool,i:Int)->Bool{return if x { lt(i,1) } else { eq(div(1,0),1) }}'],
  ['flip','flip(x:Bool,i:Int)->Bool{return not(x)}'],
  ['step','step(x:Int,i:Int)->Int{return sub(x,i)}'],
]);
const boolCalls = [
  ['less(-2147483648,2147483647)',true], ['less(1,-1)',false],
  ['mask(true,-2147483648)',-2147483648], ['mask(false,-1)',0],
  ['mask(lt(-1,0),sub(3,7))',-4], ['mask(false,div(1,0))','Division'],
  ['pick(-2147483648,true)',-2147483648], ['pick(-2147483648,false)','Overflow'],
  ['pick(-21,not(true))',21],
  ['flag(-7,false)',true], ['flag(42,true)',false],
  ['flag(add(2147483647,1),eq(div(1,0),1))','Overflow'],
  ['flag(div(1,0),eq(add(2147483647,1),1))','Division'],
  ['both(true,false)',false], ['both(false,true)',false], ['both(true,true)',true],
  ['both(false,eq(div(1,0),0))','Division'],
  ['weight(false,false)',0], ['weight(false,true)',2], ['weight(true,false)',1],
  ['weight(true,true)',1], ['pulse(true,-1)',true], ['pulse(false,1)','Division'],
  ['flip(false,1)',true], ['flip(false,div(1,0))','Division'],
];
const fixtures = [
  ...boolCalls,
  ['add(40,step(5,3))',42], ['add(step(5,3),40)',42],
  ['add(step(2,1),3)',4], ['not(flip(false,1))',false],
  ['not(less(-1,0))',false], ['not(less(2,1))',true],
  ['add(1,step(-2147483648,1))','Overflow'],
  ['add(2147483647,step(2,1))','Overflow'],
  ['add(step(-2147483648,1),div(1,0))','Overflow'],
  ['add(div(1,0),step(-2147483648,1))','Division'],
  ['add(step(2,1),div(1,0))','Division'],
  ['div(-2147483648,step(1,2))','Overflow'],
  ['div(8,step(1,1))','Division'],
  ['not(pulse(false,1))','Division'],
  ['lt(mul(-2,3),pick(-5,true))',true],
  ['sub(if false { 0 } else { -9 },mask(true,3))',-12],
  ['mul(7,add(step(10,5),1))',42],
  ...boolRepeats,
  ['div(-7,2)', -3], ['div(7,-2)', -3], ['div(-7,-2)', 3],
  ['div(-2147483648,1)', -2147483648], ['div(2147483647,-1)', -2147483647],
  ['div(-2147483648,-1)', 'Overflow'], ['div(-2147483648,0)', 'Division'],
  ['div(0,0)', 'Division'], ['div(0,-1)', 0], ['div(1,-2147483648)', 0],
  ['div(-2147483648,-2147483648)', 1],
  ['add(div(9,0),add(2147483647,1))', 'Division'],
  ['add(add(2147483647,1),div(9,0))', 'Overflow'],
  ['div(div(-17,3),sub(1,3))', 2],
  ['if true { 1 } else { div(1,0) }', 1],
  ['if false { div(-2147483648,-1) } else { div(1,0) }', 'Division'],
  ['step(div(19,2),2)', 7], ['repeat(10001,div(7,0),step)', 'Division'],
  ['repeat(0,10,step)', 10], ['repeat(1,-7,step)', -7],
  ['repeat(3,10,step)', 7], ['repeat(2,-2147483648,step)', 'Overflow'],
  ['repeat(-1,10,step)', 'Limit'], ['repeat(10001,10,step)', 'Limit'],
  ['repeat(10001,add(2147483647,1),step)', 'Overflow'],
  ['repeat(0,add(2147483647,1),step)', 'Overflow'],
  ['repeat(10000,10,step)', 'Limit'],
  ['repeat(add(1,2),sub(5,2),step)', 0],
  ['step(10,4)', 6],
  ['step(-2147483648,1)', 'Overflow'],
  ['step(add(2147483647,1),4)', 'Overflow'],
  ['step(0,mul(65536,65536))', 'Overflow'],
  ['step(add(40,4),mul(1,2))', 42],
  ['step(if false { mul(65536,65536) } else { 1 },2)', -1],
  ['sub(5,12)', -7],
  ['mul(-32768,65536)', -2147483648], ['mul(65536,65536)', 'Overflow'],
  ['mul(-2147483648,-1)', 'Overflow'], ['mul(46340,46340)', 2147395600],
  ['mul(46341,46341)', 'Overflow'], ['mul(-2147483648,0)', 0],
  ['mul(-2147483648,2147483647)', 'Overflow'],
  ['if true { 7 } else { mul(65536,65536) }', 7],
  ['if false { 7 } else { mul(65536,65536) }', 'Overflow'],
  ['if lt(-1,0) { mul(3,4) } else { sub(-2147483648,1) }', 12],
  ['if false { mul(65536,65536) } else { -8 }', -8],
  ['add(if false { 8 } else { if true { 9 } else { 10 } },1)', 10],
  ['not(if false { true } else { eq(4,5) })', true],
  ['add(21,21)', 42], ['add(2147483647,1)', 'Overflow'],
  ['sub(-2147483648,1)', 'Overflow'], ['sub(-2147483648,0)', -2147483648],
  ['sub(2147483647,-1)', 'Overflow'], ['add(-2147483648,-1)', 'Overflow'],
  ['add(2147483647,0)', 2147483647], ['sub(add(-5,10),12)', -7],
  ['lt(-2147483648,2147483647)', true], ['lt(2147483647,-1)', false],
  ['not(eq(-7,-7))', false], ['not(eq(0,1))', true],
  ['add(add(2147483647,1),sub(1,2))', 'Overflow'],
];
function source(expr, system = false) {
  const keyword = system ? 'art ' : 'fn ';
  const name = expr.startsWith('repeat(') ? expr.slice(expr.lastIndexOf(',') + 1,-1)
    : [...declarations.keys()].find(key => expr.includes(key + '('));
  const decl = declarations.has(name) ? keyword + declarations.get(name) + ' ' : '';
  return (system ? 'system ' : 'program ') + decl + 'return ' + expr;
}
const checked = expr => fromScalarIR(lower(source(expr)));
let comparisons = 0;
for (const [expr, expected] of fixtures) {
  const mod = checked(expr);
  assert.deepEqual(fromScalarIR(lower(source(expr, true))), mod);
  if (typeof expected === 'string') assert.throws(() => run(source(expr)), e => e.detail.code === expected);
  else assert.equal(run(source(expr)), expected);
  const text = leaf(mod), obj = specimen(text);
  assert.deepEqual(obj, specimen(leaf(checked(expr))));
  const { sections, symtab } = validateMachoArm64(obj);
  assert.equal(sections.length, 1);
  const s = sections[0];
  assert.deepEqual([s.segname,s.sectname,s.align,s.nreloc,symtab.nsyms], ['__TEXT','__text',2,0,1]);
  assert.deepEqual(symtab.symbols[0], {
    index: 0, name: '_runelle_leaf', type: 15, sect: 1, desc: 0, value: 0n,
  });
  const bytes = obj.subarray(s.offset, s.offset + Number(s.size));
  assert.deepEqual(bytes, text);
  const model = decode(bytes);
  const last = mod.functions[mod.entry].body.instructions.at(-1);
  const boolLoop = last.op === 'repeat' && last.type === 'Bool';
  const direct = mod.functions[mod.entry].body.instructions.some(i => i.op === 'call');
  const budgets = [0,1,2,3,4,5,6,7,8,9,10,11,12,10000];
  if (boolLoop) budgets.push(13,18,19,20);
  for (const fuel of budgets) {
    const ref = evaluateModule(mod, {fuel});
    const trace = boolLoop || direct ? [] : undefined;
    const got = model(fuel, trace);
    if (direct) {
      assert.ok(trace.length <= 1);
      if (expr === 'add(40,step(5,3))') {
        assert.deepEqual(trace, fuel < 5 ? [] : [[3,5,fuel - 5]]);
        assert.deepEqual(got, fuel < 8 ? [0,'Limit'] : [fuel - 8,42]);
      }
      if (expr === 'add(step(-2147483648,1),div(1,0))')
        assert.deepEqual(got, fuel < 7 ? [0,'Limit'] : [fuel - 7,'Overflow']);
      if (expr === 'add(div(1,0),step(-2147483648,1))') assert.deepEqual(trace, []);
      if (trace.length) {
        const [second,first,left] = trace[0];
        assert.ok(left < fuel);
        for (const [k, word] of [first,second].entries()) {
          assert.ok(Number.isInteger(word) && (word | 0) === word);
          if (mod.functions[0].params[k].type === 'Bool') assert.ok(word === 0 || word === 1);
        }
      }
      if (expr === 'pick(-2147483648,false)' && fuel >= 3)
        assert.deepEqual(trace, [[0,-2147483648,fuel - 3]]);
      if (expr === 'mask(true,-2147483648)' && fuel >= 3)
        assert.deepEqual(trace, [[-2147483648,1,fuel - 3]]);
      if (expr === 'both(false,eq(div(1,0),0))') assert.deepEqual(trace, []);
      if (expr === 'flag(add(2147483647,1),eq(div(1,0),1))' ||
          expr === 'flag(div(1,0),eq(add(2147483647,1),1))') {
        assert.deepEqual(trace, []);
        assert.deepEqual(got, fuel < 4 ? [0,'Limit'] : [fuel - 4,expected]);
      }
      if (expr === 'pulse(false,1)' && fuel === 8) assert.deepEqual(got,[0,'Limit']);
      if (expr === 'pulse(false,1)' && fuel === 9) assert.deepEqual(got,[0,'Division']);
    }
    if (boolLoop) {
      for (const [i, [index, acc, remaining]] of trace.entries()) {
        assert.equal(index, i);
        assert.ok(acc === 0 || acc === 1);
        assert.ok(remaining < (i ? trace[i-1][2] : fuel));
      }
      if (expr === 'repeat(3,true,pulse)' && fuel === 19) {
        assert.deepEqual(trace, [[0,1,16],[1,1,11],[2,0,6]]);
        assert.deepEqual(got, [0,'Division']);
      }
      if (expr === 'repeat(3,true,pulse)' && fuel === 18)
        assert.deepEqual(got, [0,'Limit']);
    }
    assert.deepEqual(got, [ref.fuelRemaining, ref.ok ? ref.raw : ref.fault], expr + ' fuel ' + fuel);
    if (ref.ok && ref.returnType === 'Bool') assert.ok(got[1] === 0 || got[1] === 1);
    comparisons++;
  }
}
// Offline only. This custom evaluator budget reaches the maximum legal count.
// The last index is 9999, so 10 - sum(0..9999) = -49994990.
const maximum = checked('repeat(10000,10,step)');
const modelMaximum = decode(leaf(maximum));
for (const [fuel, expected] of [[30002,'Limit'], [30003,-49994990]]) {
  const ref = evaluateModule(maximum, {fuel});
  assert.deepEqual([ref.fuelRemaining, ref.ok ? ref.raw : ref.fault], [0,expected]);
  assert.deepEqual(modelMaximum(fuel), [0,expected]);
  comparisons++;
}
// A full legal Bool loop must run all 10000 steps even though the first
// and last accumulator agree. Use a custom offline budget, never the CLI.
const maxBool = checked('repeat(10000,false,flip)');
const maxFlip = decode(leaf(maxBool));
for (const [fuel, expected] of [[20002,'Limit'], [20003,0]]) {
  const trace = [];
  const ref = evaluateModule(maxBool, {fuel});
  assert.deepEqual([ref.fuelRemaining, ref.ok ? ref.raw : ref.fault], [0,expected]);
  assert.deepEqual(maxFlip(fuel,trace), [0,expected]);
  assert.equal(trace.length, 10000);
  for (let i = 0; i < trace.length; i++)
    assert.deepEqual(trace[i], [i, i % 2, fuel - 3 - 2*i]);
  comparisons++;
}
// The broader IR admits copy. This target still declines it, even when dead.
const unsupported = checked('div(1,2)');
const body = unsupported.functions[0].body;
body.instructions.push({op:'copy', id:'extra', type:'Int', src:body.terminator.value, cost:0});
validateModule(unsupported);
assert.throws(() => leaf(unsupported), /unsupported copy/);
const illTyped = checked('div(1,2)');
illTyped.functions[0].body.instructions.at(-1).type = 'Bool';
assert.throws(() => leaf(illTyped), e => e.code === 'TYPE_ERROR');
assert.throws(() => leaf(fromScalarIR(lower('system art id(x:Int)->Int{return x} return id(7)'))),
  /unsupported functions/);
const stepDecl = 'program fn step(x:Int,i:Int)->Int{return sub(x,i)} return ';
for (const expr of ['add(1,add(2,step(2,1)))', 'add(step(1,2),step(3,4))',
  'if true { step(1,2) } else { 0 }', 'add(step(1,2),if true { 1 } else { 0 })',
  'add(repeat(2,1,step),1)', 'repeat(2,repeat(1,1,step),step)', 'repeat(2,step(1,2),step)', 'step(step(2,1),1)'])
  assert.throws(() => leaf(fromScalarIR(lower(stepDecl + expr))), /unsupported/);
const boolDecl = 'program fn flip(x:Bool,i:Int)->Bool{return not(x)} return ';
for (const expr of ['flip(flip(false,1),2)', 'not(repeat(1,false,flip))', 'repeat(2,repeat(1,true,flip),flip)'])
  assert.throws(() => leaf(fromScalarIR(lower(boolDecl + expr))), /unsupported/);
for (const mutate of [
  call => call.args.reverse(), call => call.args.pop(), call => { call.type = 'Int'; },
]) {
  const badCall = checked('flag(-7,false)');
  mutate(badCall.functions[1].body.instructions.at(-1));
  assert.throws(() => leaf(badCall), e => e.code === 'TYPE_ERROR');
}
const badSeed = checked('repeat(3,true,flip)');
badSeed.functions[1].body.instructions.at(-1).seed = 'v0'; // Int count as Bool seed
assert.throws(() => leaf(badSeed), e => e.code === 'TYPE_ERROR');
const badIndex = checked('repeat(3,true,flip)');
badIndex.functions[0].params[1].type = 'Bool';
assert.throws(() => leaf(badIndex), e => e.code === 'INVALID_CONTROL_FLOW');
const recursive = checked('step(10,4)');
recursive.functions[1].body.instructions.at(-1).callee = 1;
assert.throws(() => leaf(recursive), e => e.code === 'INVALID_CONTROL_FLOW');
assert.throws(() => leaf(checked('not('.repeat(13) + 'true' + ')'.repeat(13))), /register cap/);
const bad = checked('true');
bad.functions[0].body.instructions[0].value = 2;
assert.throws(() => leaf(bad), e => e.code === 'TYPE_ERROR');
const large = checked('1');
large.functions[0].body.instructions[0].cost = 4096;
assert.throws(() => leaf(large), /imm12/);
// Unreachable arms still need validation and count against the static cap.
const oversized = checked('if true { 1 } else { 0 }');
const otherwise = oversized.functions[0].body.instructions.at(-1).else;
for (let i = 0; i < 28; i++) otherwise.instructions.push({op:'charge', cost:1});
assert.throws(() => leaf(oversized), /instruction cap/);

// Decode-only tampering. No mutated buffer reaches the hosted fixture list.
const loop = leaf(checked('repeat(3,10,step)'));
const back = loop.indexOf(Buffer.from('63ffff54','hex'));
assert.ok(back > 0);
for (const [relative, mutation] of [[0,0x54ffff83], [4,0xd65f03c0], [-12,0x35000062]]) {
  const corrupt = Buffer.from(loop);
  corrupt.writeUInt32LE(mutation, back + relative);
  assert.throws(() => decode(corrupt));
}
// The decoder must reject even valid opcodes with the wrong guard, operand
// or exit status. These objects are never submitted for hardware execution.
const quotient = leaf(checked('div(-7,2)'));
assert.equal(quotient.readUInt32LE(60), 0x1ac40c65);
for (const [offset, word] of [
  [40, 0x340001c3], // cbz tests dividend
  [48, 0x54000041], // b.ne enters overflow branch
  [52, 0x6b0403ff], // negation tests divisor
  [56, 0x54000066], // b.vs targets success exit
  [60, 0x1ac40865], // unsigned udiv
  [quotient.length - 8, 0x52800022], // Division mapped to Overflow
]) {
  const corrupt = Buffer.from(quotient);
  corrupt.writeUInt32LE(word, offset);
  assert.throws(() => decode(corrupt));
}
const mixed = leaf(checked('pick(-2147483648,false)'));
assert.equal(mixed.readUInt32LE(44), 0x2a0403e2);
for (const word of [0x2a0403e1, 0x2a0103e2]) {
  const corrupt = Buffer.from(mixed);
  corrupt.writeUInt32LE(word, 44); // clobbered w1 or reused w1 as source
  assert.throws(() => decode(corrupt));
}
const resumed = leaf(checked('add(40,step(5,3))'));
const spill = resumed.indexOf(Buffer.from('e30f1fb8','hex'));
assert.ok(spill > 0 && spill % 4 === 0);
for (const [off, word] of [[0,0xb81f8fe3], [4,0x94000003], [8,0xb84107e4],
  [12,0xd65f03c0], [16,0x34000062], [20,0x2a0103e6], [24,0x2a0203e6]]) {
  const corrupt = Buffer.from(resumed);
  corrupt.writeUInt32LE(word,spill + off);
  assert.throws(() => decode(corrupt));
}
const brokenCall = leaf(checked('step(10,4)'));
assert.equal(brokenCall.readUInt32LE(56), 0x94000003);
brokenCall.writeUInt32LE(0x94000002, 56); // would land on the caller's ret
assert.throws(() => decode(brokenCall));
brokenCall.writeUInt32LE(0x94000003, 56);
brokenCall.writeUInt32LE(0xd65f03c0, 60); // missing frame restore
assert.throws(() => decode(brokenCall));
const product = leaf(checked('mul(65536,65536)'));
assert.equal(product.readUInt32LE(44), 0xeb25c0bf); // cmp x5,w5,sxtw
product.writeUInt32LE(0xeb24c0bf, 44); // wrong sign-extension source
assert.throws(() => decode(product), /unknown word/);
const choice = leaf(checked('if true { 1 } else { 0 }'));
assert.equal(choice.readUInt32LE(24) >>> 24, 0x34);
choice.writeUInt32LE(0x34000003, 24); // cbz w3 to itself
assert.throws(() => decode(choice));
const bytes = leaf(checked('add(21,21)'));
assert.throws(() => validateMachoArm64(specimen(bytes).subarray(0, 233)));
assert.throws(() => decode(bytes.subarray(1)));
bytes.writeUInt32LE(0x54000003, 4); // self edge
assert.throws(() => decode(bytes));
bytes.writeUInt32LE(0xffffffff, 4);
assert.throws(() => decode(bytes));
console.log(fixtures.length, 'objects,', comparisons, 'decoded outcomes matched, no native execution');

// Only these trusted fixtures are available to the hosted hardware check.
module.exports = [
  'add(21,21)', 'add(2147483647,1)', 'lt(-2147483648,2147483647)',
  'sub(5,12)', 'sub(-2147483648,1)',
  'mul(-32768,65536)', 'mul(65536,65536)', 'mul(-2147483648,-1)',
  'if true { 7 } else { mul(65536,65536) }',
  'if false { 7 } else { mul(65536,65536) }',
  'step(10,4)', 'step(-2147483648,1)', 'step(add(2147483647,1),4)',
  'repeat(0,10,step)', 'repeat(3,10,step)', 'repeat(2,-2147483648,step)',
  'repeat(-1,10,step)', 'repeat(10001,10,step)', 'repeat(10001,add(2147483647,1),step)',
  'div(-7,2)', 'div(7,-2)', 'div(-2147483648,1)', 'div(2147483647,-1)',
  'div(-2147483648,-1)', 'div(-2147483648,0)',
  'repeat(0,true,flip)', 'repeat(3,true,flip)', 'repeat(4,true,flip)',
  'repeat(2,true,pulse)', 'repeat(3,true,pulse)', 'repeat(1,false,pulse)',
  'less(-2147483648,2147483647)', 'mask(true,-2147483648)',
  'pick(-2147483648,true)', 'pick(-2147483648,false)', 'flag(-7,false)',
  'both(true,false)', 'weight(false,true)', 'pulse(false,1)',
  'add(40,step(5,3))', 'add(1,step(-2147483648,1))',
  'add(2147483647,step(2,1))', 'add(step(5,3),40)', 'not(less(-1,0))',
].map(expr => {
  const mod = checked(expr);
  return { expr, text: leaf(mod), expected: [0, 2, 3, 4, 5, 6, 8, 9, 11, 12, 10000].map(fuel => {
    const r = evaluateModule(mod, { fuel });
    return [fuel, r.fuelRemaining, r.ok ? 0 : {Overflow:1, Division:2, Limit:3}[r.fault], r.ok ? r.raw : 0].join(' ');
  }).join('\n') + '\n' };
});
