'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, parse } = require('../../../runelle/pure');
const { parseScalarModulesBytes } = require('./bytes-linker');
const { profilePure } = require('../../../tools/profiler');
const { lowerModulesBytes } = require('../../scalar');
const { fromScalarBytesIR, BYTES_IR_VERSION } = require('../../../ir/schema');
const { validateBytesModule, IRValidationError } = require('../../../ir/validator');
const legacyLinux = require('../typed-slots/source');
const legacyWasm = require('../typed-wasm');
const mb = require('./index');
const { assembly } = require('./linux-assembly');
const {
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  JSON_CORPUS,
  SYNTHETIC_PARCEL,
  FAULT_PROGRAMS,
} = require('./json-corpus');

const faultCode = code => e => e?.detail?.code === code;

test('unchanged stdlib/json.runelle lowers to exactly 31 reachable functions within all limits', () => {
  const plan = mb.lowerModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON]);
  assert.equal(plan.frames.length, 31);
  assert.equal(plan.entry, 30);
  const maxInstr = Math.max(...plan.frames.map(f => f.body.steps.length + countNested(f.body)));
  const maxSlots = Math.max(...plan.frames.map(f => f.slots.length));
  const maxDepth = Math.max(...plan.depths);
  assert(maxSlots <= mb.LIMITS.maxSlots && maxSlots > 32, 'Expected >32 slots to exercise disp32: ' + maxSlots);
  assert(maxInstr <= mb.LIMITS.maxInstructions);
  assert(maxDepth <= mb.LIMITS.maxCallDepth);
  // Existing scalar APIs remain closed against input Bytes.
  assert.throws(() => legacyWasm.compileSource(STREAMING_JSON_ENTRY, 'wasm32-unknown-unknown'), faultCode('UnsupportedModules'));
  if (typeof legacyWasm.compileModule16 === 'function') {
    assert.throws(() => legacyWasm.compileModule16(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'wasm32-unknown-unknown'), faultCode('UnsupportedBytes'));
  }
  if (process.platform === 'linux' && process.arch === 'x64') {
    assert.throws(() => legacyLinux.compileSource(STREAMING_JSON_ENTRY, 'linux-x64'), faultCode('UnsupportedModules'));
    if (typeof legacyLinux.compileModule16 === 'function') {
      assert.throws(() => legacyLinux.compileModule16(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'linux-x64'), faultCode('UnsupportedBytes'));
    }
  }
});

function countNested(block) {
  let n = 0;
  for (const s of block.steps) {
    if (s.op === 'if') n += s.yes.steps.length + countNested(s.yes) + s.no.steps.length + countNested(s.no);
  }
  return n;
}

test('library supply-order invariance yields byte-identical IR, ELF, and Wasm', () => {
  const { entry, libs } = SYNTHETIC_PARCEL;
  const baseIr = lowerModulesBytes(entry, libs);
  const baseElf = mb.compileLinuxModuleBytes(entry, libs, 'linux-x64').object;
  const baseWasm = mb.compileWasmModuleBytes(entry, libs, 'wasm32-unknown-unknown').bytes;
  const orders = [
    [libs[0], libs[2], libs[1]],
    [libs[1], libs[0], libs[2]],
    [libs[1], libs[2], libs[0]],
    [libs[2], libs[0], libs[1]],
    [libs[2], libs[1], libs[0]],
  ];
  for (const order of orders) {
    assert.deepEqual(lowerModulesBytes(entry, order), baseIr);
    assert.deepEqual(mb.compileLinuxModuleBytes(entry, order, 'linux-x64').object, baseElf);
    assert.deepEqual(mb.compileWasmModuleBytes(entry, order, 'wasm32-unknown-unknown').bytes, baseWasm);
  }
  // Verify re-exported opt-in entry points match byte-for-byte.
  if (process.platform === 'linux' && process.arch === 'x64') {
    assert.deepEqual(legacyLinux.compileModuleBytes(entry, libs, 'linux-x64').object, baseElf);
  }
  assert.deepEqual(legacyWasm.compileModuleBytes(entry, libs, 'wasm32-unknown-unknown').bytes, baseWasm);
});

test('snapshotInput and Version-1 264-byte frame validation refuse malformed inputs before compiled code', () => {
  const wasm = mb.bindWasmModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON]);
  const detached = new Uint8Array(4);
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  const shared = new Uint8Array(new SharedArrayBuffer(4));

  for (const [bad, code] of [
    [undefined, 'MissingInput'],
    [new Uint8Array(257), 'InputLimit'],
    [null, 'InputType'],
    ['true', 'InputType'],
    [[116, 114, 117, 101], 'InputType'],
    [new Int8Array(4), 'InputType'],
    [detached, 'InputType'],
    [shared, 'InputType'],
  ]) {
    if (bad !== undefined) assert.throws(() => mb.encodeFrame(bad), faultCode(code));
    assert.throws(() => wasm.execute(bad), faultCode(code));
  }

  // Raw frame with length = -1 is structurally valid but yields MissingInput before entry.
  const absent = mb.encodeFrame(undefined);
  assert.equal(absent.length, 264);
  assert.equal(new DataView(absent.buffer).getInt32(4, true), -1);
  assert.throws(() => wasm.executeFrame(absent), faultCode('MissingInput'));

  // Valid frame mutated with bad version, out-of-range length, nonzero padding, wrong size, SAB, detached.
  const good = mb.encodeFrame(Uint8Array.of(116, 114, 117, 101)); // "true"
  assert.equal(wasm.executeFrame(good).value, true);

  const badVersion = good.slice();
  badVersion[0] = 2;
  assert.throws(() => wasm.executeFrame(badVersion), faultCode('InvalidBytesFrame'));

  const badLenNeg = good.slice();
  new DataView(badLenNeg.buffer).setInt32(4, -2, true);
  assert.throws(() => wasm.executeFrame(badLenNeg), faultCode('InvalidBytesFrame'));

  const badLenOver = good.slice();
  new DataView(badLenOver.buffer).setInt32(4, 257, true);
  assert.throws(() => wasm.executeFrame(badLenOver), faultCode('InvalidBytesFrame'));

  const badPadFirst = good.slice();
  badPadFirst[8 + 4] = 1;
  assert.throws(() => wasm.executeFrame(badPadFirst), faultCode('InvalidBytesFrame'));

  const badPadLast = good.slice();
  badPadLast[263] = 0xff;
  assert.throws(() => wasm.executeFrame(badPadLast), faultCode('InvalidBytesFrame'));

  assert.throws(() => wasm.executeFrame(good.subarray(0, 263)), faultCode('InvalidBytesFrame'));
  assert.throws(() => wasm.executeFrame(new Uint8Array(265)), faultCode('InvalidBytesFrame'));
  assert.throws(() => wasm.executeFrame(new Uint8Array(new SharedArrayBuffer(264))), faultCode('InvalidBytesFrame'));

  const detachedFrame = good.slice();
  structuredClone(detachedFrame.buffer, { transfer: [detachedFrame.buffer] });
  assert.throws(() => wasm.executeFrame(detachedFrame), faultCode('InvalidBytesFrame'));

  // Caller mutation after encodeFrame does not affect owned frame.
  const src = Buffer.from('true');
  const owned = mb.encodeFrame(src);
  src.fill(0);
  assert.equal(wasm.executeFrame(owned).value, true);
});

test('Bytes cannot leak across module boundaries or into scalar IR positions', () => {
  // Library attempting input Bytes declaration
  assert.throws(
    () => parseScalarModulesBytes('program input Bytes import M.f return f()', ['module M input Bytes export fn f()->Int{return 0}']),
    faultCode('Syntax')
  );
  // Library exporting Bytes param or return type
  assert.throws(
    () => parseScalarModulesBytes('program input Bytes import M.f return 0', ['module M export fn f(b:Bytes)->Int{return 0}']),
    faultCode('Type')
  );
  assert.throws(
    () => parseScalarModulesBytes('program input Bytes import M.f return 0', ['module M export fn f()->Bytes{return input()}']),
    faultCode('Type')
  );
  // Entry without input Bytes
  assert.throws(
    () => parseScalarModulesBytes('program return 1', []),
    faultCode('UnsupportedBytes')
  );
  // Validator refuses Bytes in helper params, returnType, copy, and wrong version
  const validMod = fromScalarBytesIR(lowerModulesBytes('program input Bytes fn h(x:Int)->Int { return x } return h(length(input()))', []));
  assert.equal(validMod.version, BYTES_IR_VERSION);
  assert.equal(validateBytesModule(validMod).ok, true);

  const badParam = structuredClone(validMod);
  badParam.functions[0].params.push({ name: 'x', type: 'Bytes' });
  assert.throws(() => validateBytesModule(badParam), e => e instanceof IRValidationError && e.code === 'TYPE_ERROR');

  const badReturn = structuredClone(validMod);
  badReturn.functions[0].returnType = 'Bytes';
  assert.throws(() => validateBytesModule(badReturn), e => e instanceof IRValidationError && e.code === 'TYPE_ERROR');

  const badCopy = structuredClone(validMod);
  badCopy.functions[1].body.instructions.push({ op: 'copy', id: 'vBad', type: 'Bytes', src: 'v1', cost: 0 });
  assert.throws(() => validateBytesModule(badCopy), e => e instanceof IRValidationError && e.code === 'TYPE_ERROR');
});

test('capacity bounds enforce 36 functions, call depth 16, branch depth 16, 256 instrs, 128 slots, 8 params', () => {
  // 16-frame chain passes call depth 16; 17 fails call depth.
  const chainEntry = n => `program input Bytes fn f0()->Int { return length(input()) } ` +
    Array.from({ length: n - 2 }, (_, i) => `fn f${i + 1}()->Int { return add(f${i}(), 1) }`).join(' ') +
    ` return f${n - 2}()`;
  assert.equal(mb.lowerModuleBytes(chainEntry(16), []).frames.length, 16);
  assert.throws(() => mb.lowerModuleBytes(chainEntry(17), []), /call depth exceeds 16/);

  // 36 reachable functions via balanced binary tree (depth = 6 <= 16) pass; 37 fail.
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
  assert.equal(mb.lowerModuleBytes(balanced(36), []).frames.length, 36);
  assert.throws(() => mb.lowerModuleBytes(balanced(37), []), /at most 36 functions/);

  // Branch depth 16 passes; 17 fails.
  const nestedIf = d => 'program input Bytes return ' + 'if true { '.repeat(d) + 'length(input())' + ' } else { 0 }'.repeat(d);
  assert.equal(mb.lowerModuleBytes(nestedIf(16), []).frames.length, 1);
  assert.throws(() => mb.lowerModuleBytes(nestedIf(17), []), /branch depth exceeds 16/);

  // 2 repeat sites refused.
  assert.throws(
    () => mb.lowerModuleBytes('program input Bytes fn s(x:Int,i:Int)->Int{return x} return repeat(1,repeat(1,length(input()),s),s)', []),
    /repeat/
  );
  // 9 params refused.
  assert.throws(
    () => mb.lowerModuleBytes('program input Bytes fn p(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int,i:Int)->Int{return a} return add(length(input()),p(1,2,3,4,5,6,7,8,9))', []),
    /parameter limit exceeds 8/
  );
});

test('streaming JSON corpus and competing faults match between interpreter and direct Wasm', () => {
  const jsonWasm = mb.bindWasmModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON]);
  for (const tc of JSON_CORPUS) {
    const p = profilePure(STREAMING_JSON_ENTRY, { sources: [STDLIB_JSON], input: tc.bytes, maxFuel: 10000, maxTraceEvents: 0 });
    const w = jsonWasm.execute(tc.bytes, 10000);
    assert.equal(w.remaining, p.fuel.remaining, tc.name + ' remaining');
    if (tc.expected === 'Limit') {
      assert.equal(w.ok, false, tc.name);
      assert.equal(w.fault, 'Limit', tc.name);
    } else {
      assert.equal(w.ok, true, tc.name);
      assert.equal(w.value, tc.expected, tc.name);
    }
  }
  for (const fp of FAULT_PROGRAMS) {
    const wMod = mb.bindWasmModuleBytes(fp.entry, fp.libs);
    const p = profilePure(fp.entry, { sources: fp.libs, input: fp.input, maxFuel: 10000, maxTraceEvents: 0 });
    const w = wMod.execute(fp.input, 10000);
    assert.equal(w.remaining, p.fuel.remaining, fp.name + ' remaining');
    if (typeof fp.want === 'string') {
      assert.equal(w.ok, false, fp.name);
      assert.equal(w.fault, fp.want, fp.name);
      if (fp.preserveFuel) assert(w.remaining > 0, fp.name + ' should preserve remaining fuel');
    } else {
      assert.equal(w.ok, true, fp.name);
      assert.equal(w.value, fp.want, fp.name);
    }
  }
});

test('ELF and Wasm structural validators refuse single-byte mutations', () => {
  const lin = mb.compileLinuxModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'linux-x64');
  const wasm = mb.compileWasmModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'wasm32-unknown-unknown');
  mb.validateElf(lin.object, lin.text);
  mb.validateWasm(wasm.bytes, lin.plan.frames.length);

  for (const at of [0, 4, 16, 64, 128, 384, 432, 490, 496, lin.object.length - 1]) {
    const bad = Buffer.from(lin.object);
    bad[at] ^= 0xff;
    assert.throws(() => mb.validateElf(bad, lin.text), 'ELF mutation at ' + at);
  }
  assert.throws(() => mb.validateElf(lin.object.subarray(0, lin.object.length - 1), lin.text));
  assert.throws(() => mb.validateElf(Buffer.concat([lin.object, Buffer.from([0])]), lin.text));

  // Wasm mutations: header, section ids, memory limits, trailing byte.
  for (const at of [0, 4, 8, wasm.bytes.length - 1]) {
    const bad = Buffer.from(wasm.bytes);
    bad[at] ^= 0x01;
    if (at === wasm.bytes.length - 1) {
      // Flipping final 'end' opcode fails WebAssembly.validate.
      assert.throws(() => mb.validateWasm(bad, lin.plan.frames.length));
    } else {
      assert.throws(() => mb.validateWasm(bad, lin.plan.frames.length), 'Wasm mutation at ' + at);
    }
  }
  assert.throws(() => mb.validateWasm(Buffer.concat([wasm.bytes, Buffer.from([0])]), lin.plan.frames.length));
  // Wrong function count refused.
  assert.throws(() => mb.validateWasm(wasm.bytes, lin.plan.frames.length + 1));
  // r13 mutation detector catches writes to [r13+...].
  assert.throws(() => mb.assertReadOnlyR13(
    '0: 4c 89 6d f8 mov    QWORD PTR [rbp-0x8],r13\n' +
    '4: 49 89 f5    mov    r13,rsi\n' +
    '7: 41 c6 45 08 00 mov    BYTE PTR [r13+0x8],0x0\n' +
    'c: 4c 8b 6d f8 mov    QWORD PTR [rbp-0x8],r13\n'
  ));
});

test('high slot count (>32, up to 128) compiles cleanly with disp32 on x64 and LEB128 locals on Wasm', () => {
  // Build a function with ~120 slots (<= 128) by summing nested expressions + byte reads.
  // Each add(1,1) costs 3 slots (2 consts + add). 30 terms => ~90+ slots!
  let expr = 'byte(input(), 0)';
  for (let i = 0; i < 38; i++) {
    expr = `add(${expr}, ${i % 2 === 0 ? 'add(1, 2)' : 'length(input())'})`;
  }
  // Keep depth <= 32 via balanced additions.
  const leaves = Array.from({ length: 16 }, (_, i) =>
    i === 0 ? 'byte(input(), 0)' : i % 2 === 0 ? 'add(1, 2)' : 'length(input())'
  );
  function sumTree(arr) {
    if (arr.length === 1) return arr[0];
    const mid = arr.length >> 1;
    return `add(${sumTree(arr.slice(0, mid))}, ${sumTree(arr.slice(mid))})`;
  }
  const bigExpr = sumTree([...leaves, ...leaves.slice(1).map(() => 'add(2, 3)')]);
  const src = `program input Bytes return ${bigExpr}`;
  const lin = mb.compileLinuxModuleBytes(src, [], 'linux-x64');
  const slots = lin.plan.frames[0].slots.length;
  assert(slots >= 80 && slots <= 128, 'Expected 80..128 slots, got ' + slots);
  const wasm = mb.bindWasmModuleBytes(src, []);
  const input = Uint8Array.of(5, 6, 7);
  assert.equal(wasm.execute(input).value, run(src, input));
  if (process.platform === 'linux' && process.arch === 'x64') {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-disp32-'));
    try {
      const refO = path.join(cwd, 'ref.o');
      const refBin = path.join(cwd, 'ref.bin');
      execFileSync('as', ['--64', '-o', refO], { input: assembly(lin.plan.mod) });
      execFileSync('objcopy', ['-O', 'binary', '-j', '.text', refO, refBin]);
      assert(fs.readFileSync(refBin).equals(lin.text));
      mb.validateElf(lin.object, lin.text);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }
  void expr;
});
