'use strict';

// Private ELF test support. Neither the stage outputs nor the Runelle
// specializer can be selected by command-line or snapshot input.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {decode} = require('./hosted');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function disassemble(run,name) {
  const output = run('objdump',['-D','-b','binary','-m','i386:x86-64','-Mintel',
    '--no-show-raw-insn',name]).toString();
  const ops = new Map();
  for (const line of output.split('\n')) {
    const m = /^\s*([\da-f]+):\s+(.+)$/.exec(line);
    if (m) ops.set(parseInt(m[1],16),m[2].trim().replace(/\s+/g,' '));
  }
  assert.equal(ops.get(0),'mov r14d,0x200');
  const loads = [];
  for (const [pc,op] of ops) {
    assert(!/\(bad\)|syscall|r15|\(null\)/.test(op));
    if (/^(call|j)/.test(op)) {
      const target = /^(?:call|jmp|je|jne|jae|jns|jno) 0x([\da-f]+)$/.exec(op);
      assert(target && ops.has(parseInt(target[1],16)));
    }
    if (op.includes('[')) loads.push([pc,op]);
  }
  assert.deepEqual(loads,[[571,'movzx eax,BYTE PTR [rdi+r13*1+0xc]'],[581,'cmp BYTE PTR [rdi+0x6],0x0']]);
  assert.equal(ops.get(566),'cmp r13d,esi');
  assert.equal(ops.get(569),'jae 0x245');
  assert.equal(ops.get(577),'inc r13d');
  return ops;
}

module.exports = function specialize({raw,pass,specialized},cwd,run,pinned) {
  assert.equal(digest(raw),'743d28ab030d33f8f913fb483330d04b5d0c26dcc2407f069e59a9fa3b5b47b4');
  assert.equal(digest(pass),'30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504');
  const reference = pinned('reader-reference.S','9bc34fb2ad678c57b9e0d325eebd6e35d919d9d9538852a4c6f637d9981fafea');
  function assemble(flag) {
    run('as',['--64','--defsym','RAW='+flag,'-o','ref.o'],reference);
    assert.match(run('readelf',['-r','ref.o']).toString(),/no relocations/);
    run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    return fs.readFileSync(join(cwd,'ref.bin'));
  }
  assert.deepEqual(raw,assemble(1));
  decode(raw,true);
  decode(pass,true);
  const expected = assemble(0);
  assert.equal(digest(expected),'72d14528c9ffbdde661ea5d6398e63d75ff85db6e3a17258839886ffd60bc3f9');
  assert.deepEqual(specialized,expected);
  fs.writeFileSync(join(cwd,'reader.bin'),specialized,{flag:'wx',mode:0o400});
  const instructions = disassemble(run,'reader.bin');
  console.log('Verified native-generated reader instructions',instructions.size);
  return {expected,verifyLinked(linked) {
    // 206 bytes through register initialization, then 31 adapter bytes.
    const start = 4096+206+31;
    const text = linked.subarray(start,start+expected.length);
    assert.deepEqual(text,expected);
    fs.writeFileSync(join(cwd,'reader.linked'),text);
    assert.deepEqual(disassemble(run,'reader.linked'),instructions);
  }};
};
