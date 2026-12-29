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
  assert.equal(mod.functions.length, 1, 'unsupported functions');
  const { instructions, terminator } = mod.functions[0].body;
  assert.ok(instructions.length <= 32, 'instruction cap');
  const words = [], edges = [], regs = new Map();
  const put = w => words.push(w);
  const mov = (d, n) => put(0x52800000 + (n & 65535) * 32 + d);
  function branch(cond) {
    edges.push([words.length, cond]);
    put(0);
  }
  for (const i of instructions) {
    assert.ok(i.cost <= 4095, 'imm12');
    if (i.cost) {
      put(0x71000000 + i.cost * 1024); // subs w0,w0,#cost
      branch(3); // lo
    }
    if (i.op === 'charge') continue;
    const d = 3 + regs.size;
    assert.ok(d <= 15, 'register cap');
    regs.set(i.id, d);
    if (i.op === 'const') {
      mov(d, i.value);
      put(0x72a00000 + (i.value >>> 16) * 32 + d);
    } else if (['add','sub','lt','eq'].includes(i.op)) {
      const operands = regs.get(i.rhs) * 65536 + regs.get(i.lhs) * 32;
      if (i.op === 'add' || i.op === 'sub') {
        put((i.op === 'add' ? 0x2b000000 : 0x6b000000) + operands + d);
        branch(6); // vs
      } else {
        put(0x6b00001f + operands); // cmp
        put((i.op === 'lt' ? 0x1a9fa7e0 : 0x1a9f17e0) + d); // cset
      }
    } else if (i.op === 'not') {
      put(0x52000000 + regs.get(i.operand) * 32 + d); // eor #1
    } else throw Error('unsupported ' + i.op);
  }
  function finish(status) {
    mov(2, status);
    put(0xd65f03c0);
  }
  put(0x2a0003e1 + regs.get(terminator.value) * 65536); // mov w1,result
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

const fixtures = [
  ['add(21,21)', 42], ['add(2147483647,1)', 'Overflow'],
  ['sub(-2147483648,1)', 'Overflow'], ['sub(-2147483648,0)', -2147483648],
  ['sub(2147483647,-1)', 'Overflow'], ['add(-2147483648,-1)', 'Overflow'],
  ['add(2147483647,0)', 2147483647], ['sub(add(-5,10),12)', -7],
  ['lt(-2147483648,2147483647)', true], ['lt(2147483647,-1)', false],
  ['not(eq(-7,-7))', false], ['not(eq(0,1))', true],
  ['add(add(2147483647,1),sub(1,2))', 'Overflow'],
];
const checked = expr => fromScalarIR(lower('program return ' + expr));
let comparisons = 0;
for (const [expr, expected] of fixtures) {
  const mod = checked(expr);
  assert.deepEqual(fromScalarIR(lower('system return ' + expr)), mod);
  if (expected === 'Overflow') assert.throws(() => run('program return ' + expr), e => e.detail.code === expected);
  else assert.equal(run('program return ' + expr), expected);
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
  for (const fuel of [0,1,2,3,4,5,6,7,8,10000]) {
    const ref = evaluateModule(mod, {fuel});
    const got = model(fuel);
    assert.deepEqual(got, [ref.fuelRemaining, ref.ok ? ref.raw : ref.fault], expr + ' fuel ' + fuel);
    if (ref.ok && ref.returnType === 'Bool') assert.ok(got[1] === 0 || got[1] === 1);
    comparisons++;
  }
}
for (const expr of ['mul(1,2)','div(1,0)','if true { 1 } else { 0 }'])
  assert.throws(() => leaf(checked(expr)), /unsupported/);
assert.throws(() => leaf(fromScalarIR(lower('system art id(x:Int)->Int{return x} return id(7)'))),
  /unsupported functions/);
assert.throws(() => leaf(checked('not('.repeat(13) + 'true' + ')'.repeat(13))), /register cap/);
const bad = checked('true');
bad.functions[0].body.instructions[0].value = 2;
assert.throws(() => leaf(bad), e => e.code === 'TYPE_ERROR');
const large = checked('1');
large.functions[0].body.instructions[0].cost = 4096;
assert.throws(() => leaf(large), /imm12/);
const bytes = leaf(checked('add(21,21)'));
assert.throws(() => validateMachoArm64(specimen(bytes).subarray(0, 233)));
assert.throws(() => decode(bytes.subarray(1)));
bytes.writeUInt32LE(0x54000003, 4); // self edge
assert.throws(() => decode(bytes));
bytes.writeUInt32LE(0xffffffff, 4);
assert.throws(() => decode(bytes));
console.log(fixtures.length, 'objects,', comparisons, 'decoded outcomes matched, no native execution');

// Only these trusted fixtures are available to the hosted hardware check.
module.exports = ['add(21,21)', 'add(2147483647,1)', 'lt(-2147483648,2147483647)'].map(expr => {
  const mod = checked(expr);
  return { expr, text: leaf(mod), expected: [0, 2, 3, 10000].map(fuel => {
    const r = evaluateModule(mod, { fuel });
    return [fuel, r.fuelRemaining, r.ok ? 0 : r.fault === 'Limit' ? 3 : 1, r.ok ? r.raw : 0].join(' ');
  }).join('\n') + '\n' };
});
