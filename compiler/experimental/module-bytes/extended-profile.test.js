'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../../../runelle/pure');
const mb = require('./index');
const { assembly } = require('./linux-assembly');
const { executeArm64 } = require('./arm64-decode');

function balanced(n) {
  const fns = [];
  for (let i = n - 2; i >= 0; i--) {
    const a = 2 * i + 1;
    const b = 2 * i + 2;
    if (b < n - 1) fns.push(`fn f${i}()->Int { return add(f${a}(), f${b}()) }`);
    else if (a < n - 1) fns.push(`fn f${i}()->Int { return add(f${a}(), 1) }`);
    else fns.push(`fn f${i}()->Int { return 1 }`);
  }
  return `program input Bytes ${fns.join(' ')} return add(length(input()), f0())`;
}

function makeChain(n) {
  const fns = [`fn f0()->Int { return length(input()) }`];
  for (let i = 1; i < n - 1; i++) fns.push(`fn f${i}()->Int { return f${i - 1}() }`);
  return `program input Bytes ${fns.join(' ')} return f${n - 2}()`;
}

test('extended profile accepts 128 functions, call depth 32, and rejects 129 / 33 while strict default stays unchanged', () => {
  // Invalid options refused
  assert.throws(() => mb.lowerModuleBytes('program input Bytes return length(input())', [], { profile: 'huge' }), /Unsupported module bytes profile/);
  assert.throws(() => mb.lowerModuleBytes('program input Bytes return length(input())', [], { extra: true }), /Unexpected module bytes option/);
  assert.throws(() => mb.lowerModuleBytes('program input Bytes return length(input())', [], null), /Invalid module bytes options/);

  // 128 functions: rejected by default, accepted by extended across all targets
  const src128 = balanced(128);
  assert.throws(() => mb.lowerModuleBytes(src128, []), /at most 36 functions/);
  const ext128 = mb.lowerModuleBytes(src128, [], { profile: 'extended' });
  assert.equal(ext128.frames.length, 128);
  const wasm128 = mb.bindWasmModuleBytes(src128, [], { profile: 'extended' });
  const input = Uint8Array.of(10, 20, 30);
  assert.equal(wasm128.execute(input).value, run(src128, input));
  mb.compileLinuxModuleBytes(src128, [], 'linux-x64', { profile: 'extended' });
  mb.compileWin64ModuleBytes(src128, [], 'win64-coff', { profile: 'extended' });
  const arm128 = mb.compileArm64ModuleBytes(src128, [], 'arm64-macho', { profile: 'extended' });
  assert.equal(executeArm64(arm128.text, 10000, mb.encodeFrame(input), arm128.type).value, run(src128, input));

  // 129 functions rejected by extended
  assert.throws(() => mb.lowerModuleBytes(balanced(129), [], { profile: 'extended' }), /at most 128 functions/);

  // Call depth 32 accepted by extended, 33 rejected (strict default rejects 17)
  assert.throws(() => mb.lowerModuleBytes(makeChain(17), []), /call depth exceeds 16/);
  const chain32 = mb.lowerModuleBytes(makeChain(32), [], { profile: 'extended' });
  assert.equal(chain32.frames.length, 32);
  assert.throws(() => mb.lowerModuleBytes(makeChain(33), [], { profile: 'extended' }), /call depth exceeds 32/);

  // Synthetic branch depth 32 vs 33 check directly on planBytesModule
  function makeNestedMod(depth) {
    let blk = { instructions: [{ op: 'const', id: 'vBase', type: 'Int', value: 1, cost: 1 }], terminator: { kind: 'yield', value: 'vBase' } };
    for (let i = depth - 1; i >= 0; i--) {
      const cid = 'c' + i;
      const iid = 'i' + i;
      const els = { instructions: [{ op: 'const', id: 'e' + i, type: 'Int', value: 0, cost: 1 }], terminator: { kind: 'yield', value: 'e' + i } };
      blk = {
        instructions: [
          { op: 'const', id: cid, type: 'Bool', value: 1, cost: 1 },
          { op: 'if', id: iid, type: 'Int', cond: cid, then: blk, else: els, cost: 0 },
        ],
        terminator: { kind: i === 0 ? 'return' : 'yield', value: iid },
      };
    }
    return {
      version: 'runelle-typed-bytes-ir/1',
      entry: 0,
      functions: [{ name: 'main', params: [], returnType: 'Int', body: blk }],
    };
  }
  assert.equal(mb.planBytesModule(makeNestedMod(16)).frames.length, 1);
  assert.throws(() => mb.planBytesModule(makeNestedMod(17)), /branch depth exceeds 16/);
  // Note: upstream ir/validator.js caps block depth at 32 starting from 1 (so 31 nested ifs via validator).
  assert.equal(mb.planBytesModule(makeNestedMod(31), { profile: 'extended' }).frames.length, 1);
  assert.throws(() => mb.planBytesModule(makeNestedMod(32), { profile: 'extended' }), /Block nesting depth exceeds 32/);
});

test('extended profile supports 16 params (disp32 param & imm32 stack cleanup) and >128 slots across x64, Wasm, and ARM64', () => {
  const names = Array.from({ length: 16 }, (_, i) => 'p' + i);
  const decl = names.map(n => `${n}:Int`).join(',');
  function sumNames(arr) {
    if (arr.length === 1) return arr[0];
    const m = arr.length >> 1;
    return `add(${sumNames(arr.slice(0, m))}, ${sumNames(arr.slice(m))})`;
  }
  const args = names.map((_, i) => String(i + 1)).join(',');
  const src16 = `program input Bytes fn s16(${decl})->Int { return ${sumNames(names)} } return add(length(input()), s16(${args}))`;

  // Rejected under default strict limits
  assert.throws(() => mb.lowerModuleBytes(src16, []), /parameter limit exceeds 8/);

  // Accepted under extended
  const input = Uint8Array.of(7, 8, 9);
  const want = 3 + (16 * 17) / 2; // 3 + 136 = 139
  assert.equal(run(src16, input), want);

  const lin = mb.compileLinuxModuleBytes(src16, [], 'linux-x64', { profile: 'extended' });
  const wasm = mb.bindWasmModuleBytes(src16, [], { profile: 'extended' });
  const arm = mb.compileArm64ModuleBytes(src16, [], 'arm64-macho', { profile: 'extended' });
  const win = mb.compileWin64ModuleBytes(src16, [], 'win64-coff', { profile: 'extended' });
  assert(win.object.length > 0);
  assert.equal(wasm.execute(input).value, want);
  assert.equal(executeArm64(arm.text, 10000, mb.encodeFrame(input), arm.type).value, want);

  // Also test >128 slots (and <= 256) with extended profile
  const leaves = Array.from({ length: 64 }, (_, i) =>
    i === 0 ? 'byte(input(), 0)' : `add(${i}, 1)`
  );
  const srcSlots = `program input Bytes return ${sumNames(leaves)}`;
  assert.throws(() => mb.lowerModuleBytes(srcSlots, []), /slot limit exceeds 128/);
  const linSlots = mb.compileLinuxModuleBytes(srcSlots, [], 'linux-x64', { profile: 'extended' });
  const slotCount = linSlots.plan.frames[0].slots.length;
  assert(slotCount > 128 && slotCount <= 256, 'Expected 129..256 slots, got ' + slotCount);
  const wasmSlots = mb.bindWasmModuleBytes(srcSlots, [], { profile: 'extended' });
  const armSlots = mb.compileArm64ModuleBytes(srcSlots, [], 'arm64-elf', { profile: 'extended' });
  const wantSlots = run(srcSlots, input);
  assert.equal(wasmSlots.execute(input).value, wantSlots);
  assert.equal(executeArm64(armSlots.text, 10000, mb.encodeFrame(input), armSlots.type).value, wantSlots);

  // Verify Linux x64 extended machine code matches GNU as byte-for-byte & executes cleanly!
  if (process.platform === 'linux' && process.arch === 'x64') {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-ext-x64-'));
    try {
      for (const [label, prog, compiled, expected] of [
        ['16param', src16, lin, want],
        ['highslot', srcSlots, linSlots, wantSlots],
      ]) {
        const refO = path.join(cwd, label + '.ref.o');
        const refBin = path.join(cwd, label + '.ref.bin');
        execFileSync('as', ['--64', '-o', refO], { input: assembly(compiled.plan.mod) });
        execFileSync('objcopy', ['-O', 'binary', '-j', '.text', refO, refBin]);
        assert(fs.readFileSync(refBin).equals(compiled.text), label + ' differs from GNU as');
        mb.validateElf(compiled.object, compiled.text, mb.MAX_TEXT_EXTENDED);

        const objFile = path.join(cwd, label + '.o');
        const exeFile = path.join(cwd, label + '.exe');
        fs.writeFileSync(objFile, compiled.object);
        execFileSync('cc', ['-std=c11', '-O2', '-x', 'c', '-', '-x', 'none', objFile, '-Wl,-z,noexecstack', '-o', exeFile], {
          input: `
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct { int64_t r; uint64_t f; } obs;
extern obs runelle_bytes(uint32_t fuel, const uint8_t *frame);
int main(void) {
  uint8_t f[264] = {1,0,0,0, 3,0,0,0, 7,8,9};
  obs o = runelle_bytes(10000, f);
  printf("%lld\\n", (long long)o.r);
  return 0;
}`,
        });
        const got = execFileSync(exeFile, [], { encoding: 'utf8' }).trim();
        assert.equal(got, String(expected), label + ' native runtime result');
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }
});
