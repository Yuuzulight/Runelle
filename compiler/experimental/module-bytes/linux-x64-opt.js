'use strict';

// Opt-in verified optimizing Linux x64 ELF64 emitter for the module-bytes profile.
// Preserves exact Runelle semantics, signed i32 overflow (2147483648), division
// by zero (2147483649), fuel limit (2147483650), bounds (2147483651), exact
// remaining fuel on every fault, fault ordering, deterministic output, and the
// strict read-only r13 frame pointer invariant verified by assertReadOnlyR13.
//
// Transformations applied per frame (strictly intra-frame):
//   1. Consecutive infallible fuel charge coalescing: merges fuel charges across
//      straight-line infallible prefixes (charge/const/input/length/param/copy/
//      not/eq/lt) up to and including the next fallible/branching/call op's own
//      cost. Exact on Limit (remaining=0) and on every non-Limit fault.
//   2. Pure operand forwarding (const/param/input/copy aliases) with direct
//      imm8/imm32 and [rbp+disp] operands for add/sub/imul/cmp/call-push.
//   3. Direct comparison-to-branch fusion for single-use eq/lt/not consumed by
//      an immediately following `if` (with operand swap for `lt(imm, x)`).
//   4. Constant-divisor idiv guard elimination when divisor is neither 0 nor -1
//      (retains exact signed `cdq; idiv ecx` for all int32_t including negatives).
//   5. Single-use `eax` forwarding & dead stack-slot elimination with compacted
//      16-byte-aligned frame sizes (0 bytes when no slots spill).
const { MAX_FUEL, MAX_REPEAT } = require('../../../ir/schema');
const { LIMITS, lowerModuleBytes } = require('./plan');
const { packElf } = require('./linux-x64');

const INFALLIBLE = new Set(['charge', 'const', 'input', 'length', 'param', 'copy', 'not', 'eq', 'lt']);
const isImm8 = n => n >= -128 && n <= 127;

function encodeLinuxX64Opt(frames) {
  const bytes = [], fixups = [], labels = new Map();
  const emit = hex => bytes.push(...Buffer.from(hex, 'hex'));
  const word = n => bytes.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  function branch(op, name) {
    emit(op);
    fixups.push([bytes.length, name]);
    word(0);
  }
  const mark = name => labels.set(name, bytes.length);

  // Emit ModRM + displacement for signed [rbp + disp].
  function memDisp(opcode, modrm8, disp) {
    emit(opcode);
    if (isImm8(disp)) {
      bytes.push(modrm8, disp & 255);
    } else {
      bytes.push(modrm8 + 0x40);
      word(disp);
    }
  }
  const memDispImm = (opcode, modrm8, disp, imm) => {
    memDisp(opcode, modrm8, disp);
    if (opcode === '83' || opcode === '81') {
      if (opcode === '83') bytes.push(imm & 255);
      else word(imm);
    }
  };

  function encodeFrame(id, frame) {
    // 1. Collect pure definitions (const, param, input) and copy aliases.
    const defs = new Map();     // slot -> { kind: 'const'|'param'|'input', value? }
    const aliases = new Map();  // slot -> canonical slot
    const resolve = slot => {
      let cur = slot;
      while (aliases.has(cur)) cur = aliases.get(cur);
      return cur;
    };
    const isPure = slot => defs.has(resolve(slot));
    const getPure = slot => defs.get(resolve(slot));

    function collectDefs(block) {
      for (const s of block.steps) {
        if (s.op === 'charge') continue;
        if (s.op === 'const') defs.set(s.out, { kind: 'const', value: s.value | 0 });
        else if (s.op === 'param') defs.set(s.out, { kind: 'param', param: s.param });
        else if (s.op === 'input') defs.set(s.out, { kind: 'input' });
        else if (s.op === 'copy') {
          const target = resolve(s.left);
          aliases.set(s.out, target);
        } else if (s.op === 'if') {
          collectDefs(s.yes);
          collectDefs(s.no);
        }
      }
    }
    collectDefs(frame.body);

    // 2. Count canonical uses of every non-pure slot.
    // Note: repeat reads s.count twice (before and inside the loop).
    const uses = new Map();
    const addUse = slot => {
      const r = resolve(slot);
      if (defs.has(r)) return;
      uses.set(r, (uses.get(r) || 0) + 1);
    };
    function countUses(block) {
      for (const s of block.steps) {
        if (s.op === 'charge' || s.op === 'const' || s.op === 'param' || s.op === 'input' || s.op === 'copy') continue;
        if (s.op === 'length') continue; // r13 holds frame pointer; s.input is ignored
        if (s.op === 'byte') { addUse(s.right); }
        else if (s.op === 'not') { addUse(s.left); }
        else if (s.op === 'repeat') { addUse(s.count); addUse(s.count); addUse(s.seed); }
        else if (s.op === 'call') { for (const a of s.args) addUse(a); }
        else if (s.op === 'if') {
          addUse(s.left);
          countUses(s.yes);
          countUses(s.no);
        } else {
          // add, sub, mul, div, eq, lt
          addUse(s.left);
          addUse(s.right);
        }
      }
      addUse(block.result);
    }
    countUses(frame.body);

    // 3. Identify fused compare/not -> if steps and single-use eax-forwarded steps.
    const fusedSteps = new Set(); // step object of eq/lt/not fused directly into next `if`
    const noSpill = new Set();    // canonical slot that never needs a [rbp-disp] stack slot

    function findNextReal(steps, idx) {
      for (let j = idx + 1; j < steps.length; j++) {
        const t = steps[j];
        if (t.op === 'charge' || t.op === 'const' || t.op === 'param' || t.op === 'input' || t.op === 'copy') continue;
        return t;
      }
      return null;
    }

    function markLocalOpts(block) {
      const steps = block.steps;
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        if (s.op === 'if') {
          markLocalOpts(s.yes);
          markLocalOpts(s.no);
        }
        if (s.op === 'charge' || s.op === 'const' || s.op === 'param' || s.op === 'input' || s.op === 'copy') continue;
        const r = resolve(s.out);
        if (uses.get(r) !== 1) continue;
        const next = findNextReal(steps, i);
        if (!next) {
          // Only used as block result!
          if (resolve(block.result) === r) noSpill.add(r);
          continue;
        }
        if (next.op === 'if' && resolve(next.left) === r) {
          if (s.op === 'eq' || s.op === 'lt' || s.op === 'not') {
            fusedSteps.add(s);
          }
          noSpill.add(r);
        } else if (next.op === 'byte' && resolve(next.right) === r) {
          noSpill.add(r);
        } else if (next.op === 'not' && resolve(next.left) === r) {
          noSpill.add(r);
        } else if (next.op === 'call' && next.args.length > 0 && resolve(next.args[next.args.length - 1]) === r) {
          // Pushed FIRST before any other arg can clobber eax!
          noSpill.add(r);
        } else if (next.op === 'add' || next.op === 'sub' || next.op === 'mul' || next.op === 'div' || next.op === 'eq' || next.op === 'lt') {
          const leftR = resolve(next.left);
          const rightR = resolve(next.right);
          if (leftR === r && rightR !== r) {
            noSpill.add(r);
          } else if (rightR === r && leftR !== r && (next.op === 'add' || next.op === 'mul' || next.op === 'eq')) {
            noSpill.add(r);
          }
        }
      }
    }
    markLocalOpts(frame.body);

    // 4. Assign compact stack offsets [rbp - 4*(k+1)] ONLY to spilled slots.
    const slotDisp = new Map();
    let spilled = 0;
    for (let s = 0; s < frame.slots.length; s++) {
      if (defs.has(s) || aliases.has(s) || noSpill.has(s) || !uses.has(s)) continue;
      if (spilled >= LIMITS.maxSlots) throw Error('Too many spilled slots: ' + spilled);
      slotDisp.set(s, -4 * (spilled + 1));
      spilled++;
    }
    const fsize = spilled === 0 ? 0 : Math.ceil((spilled * 4) / 16) * 16;

    // Operand description helper: returns
    //   { kind: 'const', value }
    //   { kind: 'mem', disp }   (either param [rbp+16+8*i] or spilled [rbp-4*(k+1)])
    //   { kind: 'eax' }
    let eaxSlot = -1;
    const opOf = slot => {
      const r = resolve(slot);
      if (defs.has(r)) {
        const d = defs.get(r);
        if (d.kind === 'const') return { kind: 'const', value: d.value };
        if (d.kind === 'input') return { kind: 'const', value: 0 };
        return { kind: 'mem', disp: 16 + 8 * d.param, isParam: true };
      }
      if (eaxSlot === r) return { kind: 'eax' };
      if (!slotDisp.has(r)) throw Error('Internal opt error: unspilled slot ' + r + ' (eax=' + eaxSlot + ')');
      return { kind: 'mem', disp: slotDisp.get(r), isParam: false };
    };

    const loadEaxOp = op => {
      if (op.kind === 'eax') return;
      if (op.kind === 'const') {
        if (op.value === 0) emit('31c0');
        else { emit('b8'); word(op.value); }
      } else {
        memDisp('8b', 0x45, op.disp);
      }
    };

    const loadEcxOp = op => {
      if (op.kind === 'eax') emit('89c1');
      else if (op.kind === 'const') {
        if (op.value === 0) emit('31c9');
        else { emit('b9'); word(op.value); }
      } else {
        memDisp('8b', 0x4d, op.disp);
      }
    };

    const emitFuel = cost => {
      if (!cost) return;
      if (cost <= 127) { emit('83ef'); bytes.push(cost); }
      else { emit('81ef'); word(cost); }
      branch('0f82', 'limit'); // unsigned borrow before evaluation
    };

    // Emit comparison between two operands; returns { swapped } indicating if
    // operands were flipped (a < b became b > a).
    function emitCmp(a, b) {
      if (a.kind === 'mem' && b.kind === 'const') {
        if (isImm8(b.value)) memDispImm('83', 0x7d, a.disp, b.value);
        else memDispImm('81', 0x7d, a.disp, b.value);
        return false;
      }
      if (a.kind === 'const' && b.kind === 'mem') {
        if (isImm8(a.value)) memDispImm('83', 0x7d, b.disp, a.value);
        else memDispImm('81', 0x7d, b.disp, a.value);
        return true;
      }
      if (a.kind === 'eax' && b.kind === 'const') {
        if (isImm8(b.value)) { emit('83f8'); bytes.push(b.value & 255); }
        else { emit('3d'); word(b.value); }
        return false;
      }
      if (a.kind === 'const' && b.kind === 'eax') {
        if (isImm8(a.value)) { emit('83f8'); bytes.push(a.value & 255); }
        else { emit('3d'); word(a.value); }
        return true;
      }
      if (a.kind === 'eax' && b.kind === 'mem') {
        memDisp('3b', 0x45, b.disp);
        return false;
      }
      if (a.kind === 'mem' && b.kind === 'eax') {
        memDisp('3b', 0x45, a.disp);
        return true;
      }
      // Fallback: load into eax / ecx
      if (b.kind === 'eax') {
        emit('89c1'); // mov ecx, eax
        loadEaxOp(a);
        emit('39c8'); // cmp eax, ecx
        return false;
      }
      loadEaxOp(a);
      if (b.kind === 'const') {
        if (isImm8(b.value)) { emit('83f8'); bytes.push(b.value & 255); }
        else { emit('3d'); word(b.value); }
      } else {
        memDisp('3b', 0x45, b.disp);
      }
      return false;
    }

    const emitStoreIfNeeded = slot => {
      const r = resolve(slot);
      eaxSlot = r;
      if (slotDisp.has(r)) {
        memDisp('89', 0x45, slotDisp.get(r));
      }
    };

    // Emit a single frame's block with fuel charge coalescing.
    function emitBlock({ steps, result }) {
      let pendingFused = null; // fused compare/not waiting for the next `if`
      let runFlushed = false;

      // Scan forward from i to sum infallible fuel charges up to & including next non-infallible op.
      function flushChargeFrom(i) {
        if (runFlushed) return;
        let sum = 0;
        for (let j = i; j < steps.length; j++) {
          const t = steps[j];
          sum += t.cost || 0;
          if (!INFALLIBLE.has(t.op)) break;
        }
        emitFuel(sum);
        runFlushed = true;
      }

      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        flushChargeFrom(i);
        if (!INFALLIBLE.has(s.op)) runFlushed = false;

        if (s.op === 'charge' || s.op === 'const' || s.op === 'param' || s.op === 'input' || s.op === 'copy') {
          continue;
        }
        if (fusedSteps.has(s)) {
          pendingFused = s;
          continue;
        }
        if (s.op === 'length') {
          emit('418b4504'); // mov eax, DWORD PTR [r13+4] (exact assertReadOnlyR13 form)
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'byte') {
          loadEaxOp(opOf(s.right));
          emit('85c0'); branch('0f88', 'bounds');
          emit('413b4504'); branch('0f8d', 'bounds'); // exact assertReadOnlyR13 form
          emit('410fb6440508');                       // exact assertReadOnlyR13 form
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'repeat') {
          const loop = Symbol(), exit = Symbol();
          const countR = resolve(s.count);
          const countOp = defs.has(countR)
            ? (() => {
                const d = defs.get(countR);
                if (d.kind === 'const') return { kind: 'const', value: d.value };
                if (d.kind === 'input') return { kind: 'const', value: 0 };
                return { kind: 'mem', disp: 16 + 8 * d.param, isParam: true };
              })()
            : { kind: 'mem', disp: slotDisp.get(countR), isParam: false };
          if (countOp.kind === 'mem' && countOp.disp === undefined) {
            throw Error('Internal opt error: unspilled repeat count ' + countR);
          }
          loadEcxOp(countOp);
          emit('81f9'); word(MAX_REPEAT); branch('0f87', 'badCount');
          loadEaxOp(opOf(s.seed));
          emit('6a0050'); // push 0; push rax
          mark(loop);
          eaxSlot = -1;
          loadEcxOp(countOp);
          emit('394c2408'); branch('0f83', exit);
          branch('e8', s.callee); branch('0f82', 'fault_done');
          emit('890424ff442408'); // mov [rsp], eax; inc DWORD PTR [rsp+8]
          branch('e9', loop);
          mark(exit);
          emit('584883c408'); // pop rax; add rsp, 8
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'call') {
          const n = s.args.length;
          if (n % 2) emit('6a00');
          for (let k = n - 1; k >= 0; k--) {
            const arg = opOf(s.args[k]);
            if (arg.kind === 'eax') {
              emit('50'); // push rax
            } else if (arg.kind === 'const') {
              if (isImm8(arg.value)) { emit('6a'); bytes.push(arg.value & 255); }
              else { emit('68'); word(arg.value); }
            } else if (arg.isParam) {
              memDisp('ff', 0x75, arg.disp); // push QWORD PTR [rbp+16+8*p]
            } else {
              loadEaxOp(arg);
              eaxSlot = resolve(s.args[k]);
              emit('50');
            }
          }
          branch('e8', s.callee);
          branch('0f82', 'fault_done');
          if (n) { emit('4883c4'); bytes.push(8 * (n + (n % 2))); }
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'if') {
          const alt = Symbol(), end = Symbol();
          if (pendingFused) {
            const f = pendingFused;
            pendingFused = null;
            if (f.op === 'not') {
              const condOp = opOf(f.left);
              if (condOp.kind === 'eax') emit('85c0');
              else if (condOp.kind === 'mem') memDispImm('83', 0x7d, condOp.disp, 0);
              else { loadEaxOp(condOp); emit('85c0'); }
              branch('0f85', alt); // !(x == 0) => skip yes arm
            } else {
              const a = opOf(f.left), b = opOf(f.right);
              const swapped = emitCmp(a, b);
              if (f.op === 'eq') branch('0f85', alt);            // jne alt
              else branch(swapped ? '0f8e' : '0f8d', alt);       // jle / jge alt
            }
          } else {
            const condOp = opOf(s.left);
            if (condOp.kind === 'eax') emit('85c0');
            else if (condOp.kind === 'mem') memDispImm('83', 0x7d, condOp.disp, 0);
            else { loadEaxOp(condOp); emit('85c0'); }
            branch('0f84', alt);
          }
          eaxSlot = -1;
          emitBlock(s.yes);
          branch('e9', end);
          mark(alt);
          eaxSlot = -1;
          emitBlock(s.no);
          mark(end);
          eaxSlot = -1; // result of both arms is already in eax!
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'not') {
          loadEaxOp(opOf(s.left));
          emit('83f001');
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'eq' || s.op === 'lt') {
          const a = opOf(s.left), b = opOf(s.right);
          const swapped = emitCmp(a, b);
          if (s.op === 'eq') emit('0f94c0');
          else emit(swapped ? '0f9fc0' : '0f9cc0'); // setg / setl al
          emit('0fb6c0');
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'div') {
          let a = opOf(s.left), b = opOf(s.right);
          if (b.kind === 'eax') {
            emit('89c1'); // mov ecx, eax
            b = { kind: 'ecx' };
          }
          loadEaxOp(a);
          if (b.kind === 'const' && b.value !== 0 && b.value !== -1) {
            // Divisor statically proven neither 0 nor -1: exact signed idiv only.
            emit('b9'); word(b.value);
            emit('99f7f9'); // cdq; idiv ecx
          } else {
            if (b.kind !== 'ecx') loadEcxOp(b);
            const safe = Symbol();
            emit('85c9'); branch('0f84', 'division');
            emit('83f9ff'); branch('0f85', safe);
            emit('3d00000080'); branch('0f84', 'overflow');
            mark(safe); emit('99f7f9');
          }
          emitStoreIfNeeded(s.out);
        } else {
          // Checked add, sub, mul
          let a = opOf(s.left), b = opOf(s.right);
          if ((s.op === 'add' || s.op === 'mul') && b.kind === 'eax' && a.kind !== 'eax') {
            const tmp = a; a = b; b = tmp;
          }
          if (b.kind === 'eax' && a.kind !== 'eax') {
            emit('89c1'); // mov ecx, eax
            loadEaxOp(a);
            emit(s.op === 'sub' ? '29c8' : s.op === 'add' ? '01c8' : '0fafc1');
          } else {
            loadEaxOp(a);
            if (b.kind === 'const') {
              if (s.op === 'add') {
                if (isImm8(b.value)) { emit('83c0'); bytes.push(b.value & 255); }
                else { emit('05'); word(b.value); }
              } else if (s.op === 'sub') {
                if (isImm8(b.value)) { emit('83e8'); bytes.push(b.value & 255); }
                else { emit('2d'); word(b.value); }
              } else {
                if (isImm8(b.value)) { emit('6bc0'); bytes.push(b.value & 255); }
                else { emit('69c0'); word(b.value); }
              }
            } else if (b.kind === 'mem') {
              if (s.op === 'add') memDisp('03', 0x45, b.disp);
              else if (s.op === 'sub') memDisp('2b', 0x45, b.disp);
              else memDisp('0faf', 0x45, b.disp);
            } else {
              // b is eax and a is eax
              emit(s.op === 'add' ? '01c0' : s.op === 'sub' ? '29c0' : '0fafc0');
            }
          }
          branch('0f80', 'overflow');
          emitStoreIfNeeded(s.out);
        }
      }
      // Ensure block result is loaded into eax (no-op if already live in eax).
      loadEaxOp(opOf(result));
      eaxSlot = resolve(result);
    }

    mark(id);
    if (fsize === 0) {
      emit('554889e5'); // push rbp; mov rbp, rsp
    } else {
      emit('554889e54881ec'); word(fsize); // push rbp; mov rbp, rsp; sub rsp, fsize
    }
    emitBlock(frame.body);
    emit('f8c9c3'); // clc; leave; ret
  }

  const entryId = frames.length - 1;
  // Outer SysV trampoline: saves/restores callee-saved r13, binds read-only frame pointer.
  emit('554889e54883ec10');    // push rbp; mov rbp, rsp; sub rsp, 16
  emit('4c896df8');            // mov QWORD PTR [rbp-8], r13
  emit('4989f5');              // mov r13, rsi
  emit('81ff'); word(MAX_FUEL); branch('0f87', 'outer_limit');
  branch('e8', entryId);
  branch('0f82', 'outer_done');
  emit('4898'); branch('e9', 'outer_done');
  mark('outer_limit'); emit('31ff'); emit('b802000080');
  mark('outer_done');
  emit('89fa');                // mov edx, edi
  emit('4c8b6df8');            // mov r13, QWORD PTR [rbp-8]
  emit('c9c3');                // leave; ret

  mark('overflow'); emit('b800000080'); branch('e9', 'fault_done');
  mark('division'); emit('b801000080'); branch('e9', 'fault_done');
  mark('bounds');   emit('b803000080'); branch('e9', 'fault_done');
  mark('limit');    emit('31ff');
  mark('badCount'); emit('b802000080');
  mark('fault_done'); emit('f9c9c3');

  for (let id = 0; id < frames.length; id++) {
    encodeFrame(id, frames[id]);
  }

  const text = Buffer.from(bytes);
  if (!text.length || text.length > 65536) throw Error('Invalid module bytes text size: ' + text.length);
  for (const [at, label] of fixups) {
    if (!labels.has(label)) throw Error('Missing module bytes label');
    text.writeInt32LE(labels.get(label) - at - 4, at);
  }
  return { type: frames[entryId].type, text };
}

function compileLinuxModuleBytesOpt(entry, libs, target) {
  if (target !== 'linux-x64' || arguments.length !== 3) {
    throw Error('Unsupported module bytes target or options');
  }
  const plan = lowerModuleBytes(entry, libs);
  const { type, text } = encodeLinuxX64Opt(plan.frames);
  return { type, text, object: packElf(text), plan };
}

module.exports = { encodeLinuxX64Opt, compileLinuxModuleBytesOpt };
