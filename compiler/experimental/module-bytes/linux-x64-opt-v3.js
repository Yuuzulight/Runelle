'use strict';

// Opt-in verified v3 optimizing Linux x64 ELF64 emitter for the module-bytes profile.
// Preserves 100% exact Runelle semantics: signed i32 overflow (2147483648), division
// by zero (2147483649), fuel limit (2147483650), bounds (2147483651), exact remaining
// fuel on every fault, deterministic output, fault ordering, validateElf, and strict
// read-only r13 invariant verified by assertReadOnlyR13.
//
// Every optimization pass is independently toggleable via `opts` for honest ablation.
const { MAX_FUEL, MAX_REPEAT } = require('../../../ir/schema');
const { LIMITS, EXTENDED_LIMITS, resolveLimits, lowerModuleBytes } = require('./plan');
const { MAX_TEXT, MAX_TEXT_EXTENDED, frameSizeFor, packElf } = require('./linux-x64');

const DEFAULT_OPTS = Object.freeze({
  // Inherited v2 passes
  inline: true,                 // Exact fuel-preserving inlining of small/leaf pure callees
  inlineMaxReal: 96,            // Max real (non-meta) ops for callee inlining (inlines f18 -> 0 calls!)
  inlineSingleCaller: true,     // Inline non-repeat callees with exactly 1 call site
  inlineRepeat: true,           // Inline repeat callee directly into the repeat loop body
  inlineDepthLimit: 6,          // Max transitive inline depth
  inlineMaxFrameSteps: 6144,    // Cap expanded steps per frame (stay safely under 64KB MAX_TEXT)
  divMagic: true,               // Exact signed truncating const-divisor strength reduction (no idiv)
  remPattern: true,             // Exact signed truncating sub(x, mul(div(x, 2^k), 2^k)) & eq(..., 1)
  constFold: true,              // Exact constant folding & identities (+0, -0, *1, *0, /1, dead if)
  rangeOpt: true,               // Sound 32-bit interval analysis (skip proven-safe jo & sign fixups)
  regArgs: true,                // Private register calling convention (esi, edx, r8d, r9d, r10d)
  callerRegAlloc: true,         // Zero-save caller-saved regs in call-free frames
  regAlloc: false,              // Callee-saved regAlloc (off by default: regressed in v2 ablation)
  repeatRegs: true,             // Keep repeat count/index/accumulator in r15d/r14d/ebx
  fuelCoalesceConstDiv: true,   // Treat provably non-trapping const div (!=0,-1) & rem as infallible
  byteConstIdx: true,           // Skip negative check when byte index is a non-negative constant
  peepholeTestZero: true,       // Use `test r, r` instead of `cmp r, 0`
  deadFrameElim: true,          // Skip emitting frames unreachable from entry after inlining
  minimalTrampolineSaves: true, // Save/restore only used callee-saved regs (+ always r13)
  framelessLeaf: false,         // Experimental: omit rbp on zero-spill leaves (off: regressed v2)

  // New v3 passes (each individually toggleable for ablation)
  inlineEntryFrame: true,       // 1. Inline entry frame directly into runelle_bytes (no trampoline call)
  lenAndBoundsOpt: true,        // 2. Symbolic len interval + repeat(length(input)) in-bounds proof + skip MAX_REPEAT
  constIfFold: true,            // 3. Range-driven constant-if folding (exact fuel preserved)
  shortCircuitIf: true,         // 4. Short-circuit control-flow threading for if (cond_if) { T } else { E }
  fuelHoist: true,              // 5. Bottom-up exact-fuel hoisting across infallible if trees
  jumpTables: true,             // 6. O(1) PIC relative jump tables in .text (zero relocations)
  jumpTableMinCases: 3,         //    Min eq(x, c_i) cases for jump table
  jumpTableMaxSpan: 8,          //    Max (maxC - minC) span for dense jump table (sweet spot: 6884B, 18.75us)
  shortBranches: true,          // 7. 2-pass optimistic rel8 short-branch relaxation + fallthrough jmp elim
  hotLoopRegs: true,            // 8. Unlock callerRegAlloc in call-free inlined-repeat frames + lea peepholes
  alignLoop: true,              // 9. 16-byte align repeat loop headers for DSB/fetch-window alignment
});

const META_OPS = new Set(['charge', 'const', 'param', 'input', 'copy']);
const BASE_INFALLIBLE = new Set(['charge', 'const', 'input', 'length', 'param', 'copy', 'not', 'eq', 'lt']);
const isImm8 = n => n >= -128 && n <= 127;

const REG = {
  eax: 0, ecx: 1, edx: 2, ebx: 3, esp: 4, ebp: 5, esi: 6, edi: 7,
  r8d: 8, r9d: 9, r10d: 10, r11d: 11, r12d: 12, r13d: 13, r14d: 14, r15d: 15,
};
const ARG_REGS = ['esi', 'edx', 'r8d', 'r9d', 'r10d']; // max 5 params in regs; p5+ on stack
const CALLEE_REGS = ['ebx', 'r12d', 'r14d', 'r15d'];
const CALLER_POOL = ['esi', 'edx', 'r8d', 'r9d', 'r10d']; // safe in call-free frames

// x86 condition codes (0x70 + cc for rel8, 0x0f 0x80 + cc for rel32)
const CC = {
  o: 0x0, b: 0x2, ae: 0x3, e: 0x4, ne: 0x5, be: 0x6, a: 0x7,
  s: 0x8, ns: 0x9, l: 0xc, ge: 0xd, le: 0xe, g: 0xf,
};
const INV_CC = {
  [CC.o]: 0x1, [CC.b]: CC.ae, [CC.ae]: CC.b, [CC.e]: CC.ne, [CC.ne]: CC.e,
  [CC.be]: CC.a, [CC.a]: CC.be, [CC.s]: CC.ns, [CC.ns]: CC.s,
  [CC.l]: CC.ge, [CC.ge]: CC.l, [CC.le]: CC.g, [CC.g]: CC.le,
};

const isPow2 = n => n > 0 && (n & (n - 1)) === 0;
const ctz32 = n => {
  let k = 0, v = n;
  while ((v & 1) === 0) { v >>>= 1; k++; }
  return k;
};

// Hacker's Delight (2nd ed.) Figure 10-1: exact signed 32-bit truncating magic multiplier.
function magicSigned32(d) {
  const two31 = 1n << 31n;
  const ad = BigInt(d);
  const anc = two31 - 1n - (two31 % ad);
  let p = 31n;
  let q1 = two31 / anc, r1 = two31 - q1 * anc;
  let q2 = two31 / ad, r2 = two31 - q2 * ad;
  let delta;
  do {
    p += 1n;
    q1 *= 2n; r1 *= 2n;
    if (r1 >= anc) { q1 += 1n; r1 -= anc; }
    q2 *= 2n; r2 *= 2n;
    if (r2 >= ad) { q2 += 1n; r2 -= ad; }
    delta = ad - r2;
  } while (q1 < delta || (q1 === delta && r1 === 0n));
  const unsignedM = Number(q2 + 1n);
  const s = Number(p - 32n);
  return { unsignedM, s, fitsSigned32: unsignedM <= 0x7fffffff };
}

function countBlockStats(block) {
  let total = 0, real = 0, hasRepeat = false, hasCall = false, maxBranch = 0;
  function walk(b, d) {
    if (d > maxBranch) maxBranch = d;
    for (const s of b.steps) {
      total++;
      if (!META_OPS.has(s.op)) real++;
      if (s.op === 'repeat') hasRepeat = true;
      if (s.op === 'call') hasCall = true;
      if (s.op === 'if') { walk(s.yes, d + 1); walk(s.no, d + 1); }
    }
  }
  walk(block, 0);
  return { total, real, hasRepeat, hasCall, maxBranch };
}

function hasMultiStep(block) {
  if (block.results) return true;
  for (const s of block.steps) {
    if (s.outs || s.seeds) return true;
    if (s.op === 'if' && (hasMultiStep(s.yes) || hasMultiStep(s.no))) return true;
  }
  return false;
}

function frameIsMulti(f) {
  return (f.returnArity || 1) > 1 || hasMultiStep(f.body);
}

function cloneFrame(f) {
  function cb(b) {
    return {
      steps: b.steps.map(s =>
        s.op === 'if'
          ? {
              ...s,
              ...(s.outs ? { outs: [...s.outs] } : {}),
              yes: cb(s.yes),
              no: cb(s.no),
            }
          : {
              ...s,
              ...(s.args ? { args: [...s.args] } : {}),
              ...(s.seeds ? { seeds: [...s.seeds] } : {}),
              ...(s.outs ? { outs: [...s.outs] } : {}),
            }
      ),
      ...(b.results ? { results: [...b.results] } : { result: b.result }),
    };
  }
  const copy = {
    params: [...f.params],
    type: f.type,
    slots: f.slots.map(x => ({ ...x })),
    body: cb(f.body),
  };
  if (f.returnArity) copy.returnArity = f.returnArity;
  return copy;
}

// ============================================================================
// Pass A: Exact fuel-preserving inlining (operates on plan frames DAG)
// ============================================================================
function inlineFrames(origFrames, opts) {
  if (!opts.inline && !opts.inlineRepeat) return origFrames.map(f => cloneFrame(f));

  const outFrames = [];
  const origMulti = origFrames.map(frameIsMulti);
  const origStats = origFrames.map((f, i) => origMulti[i] ? { total: 0, real: 0, hasRepeat: true, hasCall: true, maxBranch: 0 } : countBlockStats(f.body));

  function mapSlot(id, slotMap) {
    if (!slotMap.has(id)) throw Error('Inline slot map missing slot ' + id);
    return slotMap.get(id);
  }

  function cloneBlockWithMap(block, slotMap, newSlots) {
    const steps = [];
    for (const s of block.steps) {
      if (s.op === 'charge') {
        steps.push({ op: 'charge', cost: s.cost });
        continue;
      }
      if (s.op === 'param') {
        if (s.cost > 0) steps.push({ op: 'charge', cost: s.cost });
        continue;
      }
      const ns = { op: s.op, cost: s.cost };
      if (s.op === 'const') ns.value = s.value;
      else if (s.op === 'input') { /* none */ }
      else if (s.op === 'length') ns.input = mapSlot(s.input, slotMap);
      else if (s.op === 'byte') { ns.input = mapSlot(s.input, slotMap); ns.right = mapSlot(s.right, slotMap); }
      else if (s.op === 'copy' || s.op === 'not') ns.left = mapSlot(s.left, slotMap);
      else if (s.op === 'call') { ns.callee = s.callee; ns.args = s.args.map(a => mapSlot(a, slotMap)); }
      else if (s.op === 'repeat') {
        ns.callee = s.callee;
        ns.count = mapSlot(s.count, slotMap);
        ns.seed = mapSlot(s.seed, slotMap);
        if (s.inlinedCallee) ns.inlinedCallee = s.inlinedCallee;
      } else if (s.op === 'if') {
        ns.left = mapSlot(s.left, slotMap);
        ns.yes = cloneBlockWithMap(s.yes, new Map(slotMap), newSlots);
        ns.no = cloneBlockWithMap(s.no, new Map(slotMap), newSlots);
      } else {
        ns.left = mapSlot(s.left, slotMap);
        ns.right = mapSlot(s.right, slotMap);
      }
      const out = newSlots.length;
      newSlots.push({ id: out, type: 'Int' });
      slotMap.set(s.out, out);
      ns.out = out;
      steps.push(ns);
    }
    return { steps, result: mapSlot(block.result, slotMap) };
  }

  function buildParamMap(calleeFrame, argSlots) {
    const pm = new Map();
    (function findParams(b) {
      for (const s of b.steps) {
        if (s.op === 'param') pm.set(s.out, argSlots[s.param]);
        else if (s.op === 'if') { findParams(s.yes); findParams(s.no); }
      }
    })(calleeFrame.body);
    return pm;
  }

  const callSites = new Array(origFrames.length).fill(0);
  for (const f of origFrames) {
    (function countSites(b) {
      for (const s of b.steps) {
        if (s.op === 'call') callSites[s.callee]++;
        else if (s.op === 'repeat') callSites[s.callee] += 2;
        else if (s.op === 'if') { countSites(s.yes); countSites(s.no); }
      }
    })(f.body);
  }

  function shouldInlineCall(calleeId, callerStepsCount, depth) {
    if (!opts.inline) return false;
    if (origMulti[calleeId]) return false;
    const cf = outFrames[calleeId];
    const st = countBlockStats(cf.body);
    if (st.hasRepeat) return false;
    if (st.real === 0) return true;
    if (opts.inlineSingleCaller && callSites[calleeId] === 1) {
      return callerStepsCount + st.total <= opts.inlineMaxFrameSteps;
    }
    if (depth >= opts.inlineDepthLimit) return false;
    if (st.real <= opts.inlineMaxReal && (!st.hasCall || st.real <= Math.max(8, opts.inlineMaxReal >> 1))) {
      return callerStepsCount + st.total <= opts.inlineMaxFrameSteps;
    }
    return false;
  }

  for (let id = 0; id < origFrames.length; id++) {
    const orig = origFrames[id];
    if (origMulti[id]) {
      outFrames.push(cloneFrame(orig));
      continue;
    }
    const newSlots = [];
    const budget = { steps: origStats[id].total };

    function expandBlock(block, outerMap, depth) {
      const slotMap = new Map(outerMap);
      const steps = [];
      for (const s of block.steps) {
        if (s.op === 'charge') {
          steps.push({ op: 'charge', cost: s.cost });
          continue;
        }
        if (s.op === 'call' && shouldInlineCall(s.callee, budget.steps, depth)) {
          const cf = outFrames[s.callee];
          const mappedArgs = s.args.map(a => mapSlot(a, slotMap));
          if (s.cost > 0) steps.push({ op: 'charge', cost: s.cost });
          const cMap = buildParamMap(cf, mappedArgs);
          const inlined = cloneBlockWithMap(cf.body, cMap, newSlots);
          budget.steps += countBlockStats(inlined).total;
          steps.push(...inlined.steps);
          const out = newSlots.length;
          newSlots.push({ id: out, type: cf.type });
          slotMap.set(s.out, out);
          steps.push({ op: 'copy', cost: 0, left: inlined.result, out });
          continue;
        }
        if (s.op === 'repeat') {
          const ns = {
            op: 'repeat',
            cost: s.cost,
            callee: s.callee,
            count: mapSlot(s.count, slotMap),
            seed: mapSlot(s.seed, slotMap),
          };
          const out = newSlots.length;
          newSlots.push({ id: out, type: orig.slots[s.out]?.type || 'Int' });
          slotMap.set(s.out, out);
          ns.out = out;
          if (opts.inlineRepeat && !origMulti[s.callee]) {
            const cf = outFrames[s.callee];
            const st = countBlockStats(cf.body);
            if (!st.hasRepeat && st.total <= opts.inlineMaxFrameSteps) {
              const cMap = buildParamMap(cf, [-100, -101]);
              ns.inlinedCallee = {
                body: cloneBlockWithMap(cf.body, cMap, newSlots),
                calleeId: s.callee,
              };
            }
          }
          steps.push(ns);
          continue;
        }
        const ns = { op: s.op, cost: s.cost };
        if (s.op === 'param') ns.param = s.param;
        else if (s.op === 'const') ns.value = s.value;
        else if (s.op === 'input') { /* none */ }
        else if (s.op === 'length') ns.input = mapSlot(s.input, slotMap);
        else if (s.op === 'byte') { ns.input = mapSlot(s.input, slotMap); ns.right = mapSlot(s.right, slotMap); }
        else if (s.op === 'copy' || s.op === 'not') ns.left = mapSlot(s.left, slotMap);
        else if (s.op === 'call') { ns.callee = s.callee; ns.args = s.args.map(a => mapSlot(a, slotMap)); }
        else if (s.op === 'if') {
          ns.left = mapSlot(s.left, slotMap);
          ns.yes = expandBlock(s.yes, slotMap, depth);
          ns.no = expandBlock(s.no, slotMap, depth);
        } else {
          ns.left = mapSlot(s.left, slotMap);
          ns.right = mapSlot(s.right, slotMap);
        }
        const out = newSlots.length;
        newSlots.push({ id: out, type: orig.slots[s.out]?.type || 'Int' });
        slotMap.set(s.out, out);
        ns.out = out;
        steps.push(ns);
      }
      return { steps, result: mapSlot(block.result, slotMap) };
    }

    const body = expandBlock(orig.body, new Map(), 0);
    outFrames.push({ params: [...orig.params], type: orig.type, slots: newSlots, body });
  }
  return outFrames;
}

// ============================================================================
// Pass B: Exact constant folding & algebraic identities (fuel-preserving!)
// ============================================================================
function foldFrame(frame, opts) {
  if (!opts.constFold) return;
  const consts = new Map();
  const aliases = new Map();
  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const getConst = s => {
    if (s < 0) return null;
    const r = resolve(s);
    return consts.has(r) ? consts.get(r) : null;
  };

  function foldBlock(block) {
    const out = [];
    for (const s of block.steps) {
      if (s.op === 'charge') { if (s.cost > 0) out.push(s); continue; }
      if (s.op === 'const') { consts.set(s.out, s.value | 0); out.push(s); continue; }
      if (s.op === 'copy') {
        if (s.left >= 0) aliases.set(s.out, resolve(s.left));
        if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
        out.push({ ...s, cost: 0 });
        continue;
      }
      if (s.op === 'not') {
        const c = getConst(s.left);
        if (c !== null) {
          const val = (c ^ 1) | 0;
          consts.set(s.out, val);
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'const', cost: 0, value: val, out: s.out });
          continue;
        }
        out.push(s);
        continue;
      }
      if (s.op === 'add' || s.op === 'sub' || s.op === 'mul' || s.op === 'div' || s.op === 'eq' || s.op === 'lt') {
        const lc = getConst(s.left), rc = getConst(s.right);
        if (lc !== null && rc !== null) {
          let val = null;
          if (s.op === 'add') { const r = lc + rc; if (r >= -2147483648 && r <= 2147483647) val = r | 0; }
          else if (s.op === 'sub') { const r = lc - rc; if (r >= -2147483648 && r <= 2147483647) val = r | 0; }
          else if (s.op === 'mul') { const r = lc * rc; if (r >= -2147483648 && r <= 2147483647) val = r | 0; }
          else if (s.op === 'div') { if (rc !== 0 && !(lc === -2147483648 && rc === -1)) val = Math.trunc(lc / rc) | 0; }
          else if (s.op === 'eq') val = lc === rc ? 1 : 0;
          else if (s.op === 'lt') val = lc < rc ? 1 : 0;
          if (val !== null) {
            consts.set(s.out, val);
            if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
            out.push({ op: 'const', cost: 0, value: val, out: s.out });
            continue;
          }
        }
        if (s.op === 'add' && rc === 0) {
          if (s.left >= 0) aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'add' && lc === 0) {
          if (s.right >= 0) aliases.set(s.out, resolve(s.right));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.right, out: s.out });
          continue;
        }
        if (s.op === 'sub' && rc === 0) {
          if (s.left >= 0) aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'mul' && rc === 1) {
          if (s.left >= 0) aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'mul' && lc === 1) {
          if (s.right >= 0) aliases.set(s.out, resolve(s.right));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.right, out: s.out });
          continue;
        }
        if (s.op === 'mul' && (rc === 0 || lc === 0)) {
          consts.set(s.out, 0);
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'const', cost: 0, value: 0, out: s.out });
          continue;
        }
        if (s.op === 'div' && rc === 1) {
          if (s.left >= 0) aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        out.push(s);
        continue;
      }
      if (s.op === 'if') {
        const c = getConst(s.left);
        if (c !== null) {
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          const taken = c !== 0 ? foldBlock(s.yes) : foldBlock(s.no);
          out.push(...taken.steps);
          if (taken.result >= 0) aliases.set(s.out, resolve(taken.result));
          out.push({ op: 'copy', cost: 0, left: taken.result, out: s.out });
          continue;
        }
        out.push({ ...s, yes: foldBlock(s.yes), no: foldBlock(s.no) });
        continue;
      }
      if (s.op === 'repeat' && s.inlinedCallee) {
        out.push({ ...s, inlinedCallee: { ...s.inlinedCallee, body: foldBlock(s.inlinedCallee.body) } });
        continue;
      }
      out.push(s);
    }
    return { steps: out, result: block.result };
  }
  frame.body = foldBlock(frame.body);
}

// ============================================================================
// Pass C: Exact signed truncating remainder pattern recognition
// ============================================================================
function rewriteRemPatterns(frame, opts) {
  if (!opts.remPattern) return;
  const consts = new Map();
  const aliases = new Map();
  const defStep = new Map();
  const resolve = s => {
    if (s < 0) return s;
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const getConst = s => {
    if (s < 0) return null;
    const r = resolve(s);
    return consts.has(r) ? consts.get(r) : null;
  };
  function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'const') consts.set(s.out, s.value | 0);
      else if (s.op === 'copy' && s.left >= 0) aliases.set(s.out, resolve(s.left));
      else if (s.op === 'if') { collect(s.yes); collect(s.no); }
      else if (s.op === 'repeat' && s.inlinedCallee) collect(s.inlinedCallee.body);
      if (s.out !== undefined) defStep.set(s.out, s);
    }
  }
  collect(frame.body);

  const uses = new Map();
  const addUse = s => { if (s < 0) return; const r = resolve(s); uses.set(r, (uses.get(r) || 0) + 1); };
  function count(b) {
    for (const s of b.steps) {
      if (META_OPS.has(s.op) || s.op === 'length') continue;
      if (s.op === 'byte') addUse(s.right);
      else if (s.op === 'not') addUse(s.left);
      else if (s.op === 'repeat') {
        addUse(s.count); addUse(s.count); addUse(s.seed);
        if (s.inlinedCallee) count(s.inlinedCallee.body);
      } else if (s.op === 'call') { for (const a of s.args) addUse(a); }
      else if (s.op === 'if') { addUse(s.left); count(s.yes); count(s.no); }
      else { addUse(s.left); addUse(s.right); }
    }
    addUse(b.result);
  }
  count(frame.body);

  const deadSteps = new Set();
  const remReplacements = new Map();
  const mulSafeSteps = new Set();

  function scan(b) {
    for (const s of b.steps) {
      if (s.op === 'if') { scan(s.yes); scan(s.no); continue; }
      if (s.op === 'repeat' && s.inlinedCallee) { scan(s.inlinedCallee.body); continue; }
      if (s.op === 'mul') {
        const dc = getConst(s.right);
        const ldef = defStep.get(resolve(s.left));
        if (dc !== null && Math.abs(dc) >= 2 && ldef && ldef.op === 'div' && getConst(ldef.right) === dc) {
          mulSafeSteps.add(s);
        }
      }
      if (s.op === 'sub') {
        const mdef = defStep.get(resolve(s.right));
        if (mdef && mdef.op === 'mul') {
          const dc = getConst(mdef.right);
          const ddef = defStep.get(resolve(mdef.left));
          if (
            dc !== null && isPow2(dc) && dc >= 2 && dc <= (1 << 30) &&
            ddef && ddef.op === 'div' && getConst(ddef.right) === dc &&
            resolve(ddef.left) === resolve(s.left) &&
            uses.get(resolve(mdef.out)) === 1 &&
            uses.get(resolve(ddef.out)) === 1
          ) {
            deadSteps.add(ddef);
            deadSteps.add(mdef);
            remReplacements.set(s, { op: 'rem_pow2', x: resolve(s.left), d: dc, k: ctz32(dc), cost: s.cost, out: s.out });
          }
        }
      }
    }
  }
  scan(frame.body);

  function apply(b) {
    const out = [];
    for (const s of b.steps) {
      if (deadSteps.has(s)) {
        if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
        continue;
      }
      if (remReplacements.has(s)) { out.push(remReplacements.get(s)); continue; }
      if (s.op === 'if') { out.push({ ...s, yes: apply(s.yes), no: apply(s.no) }); continue; }
      if (s.op === 'repeat' && s.inlinedCallee) {
        out.push({ ...s, inlinedCallee: { ...s.inlinedCallee, body: apply(s.inlinedCallee.body) } });
        continue;
      }
      if (mulSafeSteps.has(s)) { out.push({ ...s, infallibleMul: true }); continue; }
      out.push(s);
    }
    return { steps: out, result: b.result };
  }
  frame.body = apply(frame.body);
}

// ============================================================================
// Pass D + Pass 2 + Pass 3: Sound 32-bit interval analysis, symbolic len &
// repeat(length(input)) in-bounds proof, and range-driven constant-if folding.
// ============================================================================
const I32_MIN = -2147483648;
const I32_MAX = 2147483647;
const TOP_RANGE = [I32_MIN, I32_MAX];
const LEN_SYM = -200;        // canonical symbolic key for length(input)
const LOOP_LEN_BOUND = -201; // boolean flag in env: loop index -101 is proven < length(input)
const clampRange = (lo, hi) => [Math.max(I32_MIN, lo), Math.min(I32_MAX, hi)];
const joinRange = (a, b) => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];

function analyzeRangesAndFold(frame, opts) {
  if (!opts.rangeOpt && !opts.lenAndBoundsOpt && !opts.constIfFold) return;
  const aliases = new Map();
  const defStep = new Map();
  const lenOrigin = new Set();
  const loopIdxOrigin = new Set([-101]);

  const resolve = s => {
    if (s < 0) return s;
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'copy' && s.left >= 0) {
        aliases.set(s.out, resolve(s.left));
      } else if (s.op === 'copy' && s.left === -101) {
        loopIdxOrigin.add(s.out);
      } else if (s.op === 'length') {
        lenOrigin.add(s.out);
      } else if (s.op === 'if') {
        collect(s.yes);
        collect(s.no);
      } else if (s.op === 'repeat' && s.inlinedCallee) {
        collect(s.inlinedCallee.body);
      }
      if (s.out !== undefined) defStep.set(s.out, s);
    }
  }
  collect(frame.body);

  const isLenSlot = s => s >= 0 && lenOrigin.has(resolve(s));
  const isLoopIdxSlot = s => s === -101 || (s >= 0 && loopIdxOrigin.has(resolve(s)));

  function getR(env, slot) {
    if (slot < 0) return env.get(slot) || TOP_RANGE;
    const r = resolve(slot);
    if (opts.lenAndBoundsOpt && lenOrigin.has(r)) return env.get(LEN_SYM) || [0, 256];
    return env.get(r) || TOP_RANGE;
  }

  function setR(env, slot, range) {
    if (slot < 0) { env.set(slot, range); return; }
    const r = resolve(slot);
    env.set(r, range);
    if (opts.lenAndBoundsOpt && lenOrigin.has(r)) {
      const cur = env.get(LEN_SYM) || [0, 256];
      env.set(LEN_SYM, clampRange(Math.max(cur[0], range[0]), Math.min(cur[1], range[1])));
    }
  }

  function refineCond(env, condSlot, truth) {
    if (condSlot < 0) return;
    const condDef = defStep.get(resolve(condSlot));
    if (!condDef) return;
    if (condDef.op === 'not') {
      refineCond(env, condDef.left, !truth);
      return;
    }
    if (condDef.op === 'lt') {
      const lSlot = resolve(condDef.left);
      const rSlot = resolve(condDef.right);
      const lr = getR(env, lSlot);
      const rr = getR(env, rSlot);
      if (truth) {
        // l < r => l <= r.hi - 1, r >= l.lo + 1
        if (rr[1] < I32_MAX) setR(env, lSlot, clampRange(lr[0], Math.min(lr[1], rr[1] - 1)));
        if (lr[0] > I32_MIN) setR(env, rSlot, clampRange(Math.max(rr[0], lr[0] + 1), rr[1]));
      } else {
        // l >= r => l >= r.lo, r <= l.hi
        setR(env, lSlot, clampRange(Math.max(lr[0], rr[0]), lr[1]));
        setR(env, rSlot, clampRange(rr[0], Math.min(rr[1], lr[1])));
      }
      return;
    }
    if (condDef.op === 'eq' && opts.lenAndBoundsOpt) {
      const lSlot = resolve(condDef.left);
      const rSlot = resolve(condDef.right);
      const lr = getR(env, lSlot);
      const rr = getR(env, rSlot);
      if (truth) {
        const lo = Math.max(lr[0], rr[0]);
        const hi = Math.min(lr[1], rr[1]);
        if (lo <= hi) {
          setR(env, lSlot, [lo, hi]);
          setR(env, rSlot, [lo, hi]);
        }
      } else {
        // Exclude singleton constant from the edge of an interval.
        if (rr[0] === rr[1]) {
          const c = rr[0];
          if (lr[0] === c && lr[0] < lr[1]) setR(env, lSlot, [c + 1, lr[1]]);
          else if (lr[1] === c && lr[0] < lr[1]) setR(env, lSlot, [lr[0], c - 1]);
        }
        if (lr[0] === lr[1]) {
          const c = lr[0];
          if (rr[0] === c && rr[0] < rr[1]) setR(env, rSlot, [c + 1, rr[1]]);
          else if (rr[1] === c && rr[0] < rr[1]) setR(env, rSlot, [rr[0], c - 1]);
        }
      }
    }
  }

  function proveCondConst(env, condSlot) {
    if (condSlot < 0) return null;
    const r = resolve(condSlot);
    const cr = getR(env, r);
    if (cr[0] === 0 && cr[1] === 0) return 0;
    if (cr[0] === 1 && cr[1] === 1) return 1;
    const d = defStep.get(r);
    if (!d) return null;
    if (d.op === 'not') {
      const inner = proveCondConst(env, d.left);
      return inner === null ? null : (inner ^ 1);
    }
    if (d.op === 'lt') {
      const lr = getR(env, d.left), rr = getR(env, d.right);
      if (lr[1] < rr[0]) return 1;
      if (lr[0] >= rr[1]) return 0;
    } else if (d.op === 'eq') {
      const lr = getR(env, d.left), rr = getR(env, d.right);
      if (lr[1] < rr[0] || rr[1] < lr[0]) return 0;
      if (lr[0] === lr[1] && rr[0] === rr[1] && lr[0] === rr[0]) return 1;
    }
    return null;
  }

  function walk(block, outerEnv) {
    const env = new Map(outerEnv);
    const outSteps = [];
    for (const s of block.steps) {
      if (s.op === 'charge') { outSteps.push(s); continue; }
      if (s.op === 'const') {
        env.set(s.out, [s.value | 0, s.value | 0]);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'length') {
        if (opts.lenAndBoundsOpt) {
          env.set(s.out, env.get(LEN_SYM) || [0, 256]);
        } else {
          env.set(s.out, [0, 256]);
        }
        outSteps.push(s);
        continue;
      }
      if (s.op === 'byte') {
        const idxR = getR(env, s.right);
        const lenR = env.get(LEN_SYM) || [0, 256];
        if (opts.lenAndBoundsOpt) {
          if (idxR[0] >= 0) s.idxNonNeg = true;
          if ((idxR[0] >= 0 && idxR[1] < lenR[0]) || (env.get(LOOP_LEN_BOUND) && isLoopIdxSlot(s.right))) {
            s.inBounds = true;
            s.idxNonNeg = true;
          }
        }
        env.set(s.out, [0, 255]);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'eq') {
        const lr = getR(env, s.left), rr = getR(env, s.right);
        if (opts.constIfFold && (lr[1] < rr[0] || rr[1] < lr[0])) env.set(s.out, [0, 0]);
        else if (opts.constIfFold && lr[0] === lr[1] && rr[0] === rr[1] && lr[0] === rr[0]) env.set(s.out, [1, 1]);
        else env.set(s.out, [0, 1]);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'lt') {
        const lr = getR(env, s.left), rr = getR(env, s.right);
        if (opts.constIfFold && lr[1] < rr[0]) env.set(s.out, [1, 1]);
        else if (opts.constIfFold && lr[0] >= rr[1]) env.set(s.out, [0, 0]);
        else env.set(s.out, [0, 1]);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'not') {
        const ir = getR(env, s.left);
        if (opts.constIfFold && ir[0] === 0 && ir[1] === 0) env.set(s.out, [1, 1]);
        else if (opts.constIfFold && ir[0] === 1 && ir[1] === 1) env.set(s.out, [0, 0]);
        else env.set(s.out, [0, 1]);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'copy') {
        if (s.left === -101) {
          env.set(s.out, getR(env, s.left));
        } else {
          env.set(resolve(s.out), getR(env, s.left));
        }
        outSteps.push(s);
        continue;
      }
      if (s.op === 'param' || s.op === 'input' || s.op === 'call') {
        env.set(s.out, TOP_RANGE);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'rem_pow2') {
        const xr = getR(env, s.x);
        s.xRange = xr;
        const m = (1 << s.k) - 1;
        env.set(s.out, xr[0] >= 0 ? [0, Math.min(m, xr[1])] : [-m, m]);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'add') {
        const a = getR(env, s.left), b = getR(env, s.right);
        const lo = a[0] + b[0], hi = a[1] + b[1];
        if (opts.rangeOpt && lo >= I32_MIN && hi <= I32_MAX) {
          s.noOverflow = true;
          env.set(s.out, [lo, hi]);
        } else {
          env.set(s.out, TOP_RANGE);
        }
        outSteps.push(s);
        continue;
      }
      if (s.op === 'sub') {
        const a = getR(env, s.left), b = getR(env, s.right);
        const lo = a[0] - b[1], hi = a[1] - b[0];
        let range = (lo >= I32_MIN && hi <= I32_MAX) ? [lo, hi] : TOP_RANGE;
        if (opts.rangeOpt && lo >= I32_MIN && hi <= I32_MAX) s.noOverflow = true;
        // Tighter range for sub(x, mul(div(x, d), d)) (even if non-pow2)
        if (opts.rangeOpt) {
          const rDef = defStep.get(resolve(s.right));
          if (rDef && rDef.op === 'mul' && rDef.infallibleMul) {
            const dDef = defStep.get(resolve(rDef.left));
            const rrR = getR(env, rDef.right);
            if (dDef && dDef.op === 'div' && resolve(dDef.left) === resolve(s.left) && rrR[0] === rrR[1] && rrR[0] > 0) {
              const d = rrR[0];
              const xl = getR(env, s.left);
              const remR = xl[0] >= 0 ? [0, Math.min(d - 1, xl[1])] : [-(d - 1), d - 1];
              if (range === TOP_RANGE) range = remR;
              else range = [Math.max(range[0], remR[0]), Math.min(range[1], remR[1])];
              s.noOverflow = true;
            }
          }
        }
        env.set(s.out, range);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'mul') {
        const a = getR(env, s.left), b = getR(env, s.right);
        const p1 = a[0] * b[0], p2 = a[0] * b[1], p3 = a[1] * b[0], p4 = a[1] * b[1];
        const lo = Math.min(p1, p2, p3, p4), hi = Math.max(p1, p2, p3, p4);
        if (opts.rangeOpt && lo >= I32_MIN && hi <= I32_MAX) {
          s.noOverflow = true;
          env.set(s.out, [lo, hi]);
        } else if (s.infallibleMul) {
          env.set(s.out, clampRange(lo, hi));
        } else {
          env.set(s.out, TOP_RANGE);
        }
        outSteps.push(s);
        continue;
      }
      if (s.op === 'div') {
        const a = getR(env, s.left), b = getR(env, s.right);
        s.lhsRange = a;
        if (b[0] === b[1] && b[0] > 0) {
          const d = b[0];
          env.set(s.out, [Math.trunc(a[0] / d), Math.trunc(a[1] / d)]);
        } else {
          env.set(s.out, TOP_RANGE);
        }
        outSteps.push(s);
        continue;
      }
      if (s.op === 'if') {
        if (opts.constIfFold) {
          const folded = proveCondConst(env, s.left);
          if (folded !== null) {
            if (s.cost > 0) outSteps.push({ op: 'charge', cost: s.cost });
            const taken = walk(folded !== 0 ? s.yes : s.no, env);
            outSteps.push(...taken.steps);
            outSteps.push({ op: 'copy', cost: 0, left: taken.result, out: s.out });
            if (taken.result >= 0) aliases.set(s.out, resolve(taken.result));
            env.set(s.out, taken.range);
            continue;
          }
        }
        const yesEnv = new Map(env);
        const noEnv = new Map(env);
        if (opts.rangeOpt || opts.lenAndBoundsOpt) {
          refineCond(yesEnv, s.left, true);
          refineCond(noEnv, s.left, false);
        }
        const yRes = walk(s.yes, yesEnv);
        const nRes = walk(s.no, noEnv);
        env.set(s.out, joinRange(yRes.range, nRes.range));
        outSteps.push({ ...s, yes: { steps: yRes.steps, result: yRes.result }, no: { steps: nRes.steps, result: nRes.result } });
        continue;
      }
      if (s.op === 'repeat') {
        const countR = getR(env, s.count);
        if (opts.lenAndBoundsOpt && countR[0] >= 0 && countR[1] <= MAX_REPEAT) {
          s.noBadCount = true;
        }
        if (s.inlinedCallee) {
          const loopEnv = new Map(env);
          const idxHi = countR[1] > 0 ? Math.min(MAX_REPEAT - 1, countR[1] - 1) : 0;
          loopEnv.set(-101, [0, idxHi]);
          if (opts.lenAndBoundsOpt && isLenSlot(s.count)) {
            loopEnv.set(LOOP_LEN_BOUND, true);
          }
          const bodyRes = walk(s.inlinedCallee.body, loopEnv);
          outSteps.push({
            ...s,
            inlinedCallee: { ...s.inlinedCallee, body: { steps: bodyRes.steps, result: bodyRes.result } },
          });
        } else {
          outSteps.push(s);
        }
        env.set(s.out, TOP_RANGE);
        continue;
      }
      outSteps.push(s);
    }
    return { steps: outSteps, result: block.result, range: getR(env, block.result) };
  }

  const initEnv = new Map();
  if (opts.lenAndBoundsOpt) initEnv.set(LEN_SYM, [0, 256]);
  const res = walk(frame.body, initEnv);
  frame.body = { steps: res.steps, result: res.result };
}

// ============================================================================
// Pass 5: Bottom-up exact-fuel hoisting across infallible `if` trees
// ============================================================================
function hoistFuelInFrame(frame, opts) {
  if (!opts.fuelHoist) return;
  const consts = new Map();
  const aliases = new Map();
  const resolve = s => {
    if (s < 0) return s;
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const getConstVal = s => {
    if (s < 0) return null;
    const r = resolve(s);
    return consts.has(r) ? consts.get(r) : null;
  };
  (function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'const') consts.set(s.out, s.value | 0);
      else if (s.op === 'copy' && s.left >= 0) aliases.set(s.out, resolve(s.left));
      else if (s.op === 'if') { collect(s.yes); collect(s.no); }
      else if (s.op === 'repeat' && s.inlinedCallee) collect(s.inlinedCallee.body);
    }
  })(frame.body);

  const isInfallible = s => {
    if (BASE_INFALLIBLE.has(s.op)) return true;
    if (opts.rangeOpt && s.noOverflow) return true;
    if (opts.lenAndBoundsOpt && s.op === 'byte' && s.inBounds) return true;
    if (opts.fuelCoalesceConstDiv) {
      if (s.op === 'rem_pow2') return true;
      if (s.op === 'mul' && s.infallibleMul) return true;
      if (s.op === 'div') {
        const d = getConstVal(s.right);
        if (d !== null && d !== 0 && d !== -1) return true;
      }
    }
    return false;
  };

  function leadFuel(block) {
    let sum = 0;
    for (const s of block.steps) {
      sum += s.cost || 0;
      if (s.op === 'if') {
        sum += Math.min(leadFuel(s.yes), leadFuel(s.no));
        return sum;
      }
      if (!isInfallible(s)) return sum;
    }
    return sum;
  }

  function consumeLeadFuel(block, m) {
    let rem = m;
    for (const s of block.steps) {
      if (rem === 0) break;
      const c = s.cost || 0;
      if (c > 0) {
        const take = Math.min(c, rem);
        s.cost = c - take;
        rem -= take;
      }
      if (rem === 0) break;
      if (s.op === 'if') {
        consumeLeadFuel(s.yes, rem);
        consumeLeadFuel(s.no, rem);
        rem = 0;
        break;
      }
      if (!isInfallible(s)) break;
    }
    if (rem !== 0) throw Error('fuelHoist internal error: unconsumed fuel ' + rem);
  }

  function hoistBlock(block) {
    for (const s of block.steps) {
      if (s.op === 'if') {
        hoistBlock(s.yes);
        hoistBlock(s.no);
        const m = Math.min(leadFuel(s.yes), leadFuel(s.no));
        if (m > 0) {
          consumeLeadFuel(s.yes, m);
          consumeLeadFuel(s.no, m);
          s.cost = (s.cost || 0) + m;
        }
      } else if (s.op === 'repeat' && s.inlinedCallee) {
        hoistBlock(s.inlinedCallee.body);
      }
    }
  }
  hoistBlock(frame.body);
}

function findReachableFrames(frames, entryId, opts) {
  const seen = new Set();
  const stack = [entryId];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    (function walk(b) {
      for (const s of b.steps) {
        if (s.op === 'call') stack.push(s.callee);
        else if (s.op === 'repeat') {
          if (!s.inlinedCallee || !opts.repeatRegs) stack.push(s.callee);
          else walk(s.inlinedCallee.body);
        } else if (s.op === 'if') { walk(s.yes); walk(s.no); }
      }
    })(frames[id].body);
  }
  return seen;
}

// ============================================================================
// x86-64 Instruction-Stream Assembler (supports rel8 relaxation & PIC tables)
// ============================================================================
function createAssembler(opts) {
  const items = [];
  const tables = []; // deferred aligned jump tables emitted at end of .text
  let curBytes = null;

  const flush = () => { curBytes = null; };
  const raw = (...arr) => {
    if (!curBytes) { curBytes = { k: 'b', d: [] }; items.push(curBytes); }
    for (const v of arr) curBytes.d.push(v & 255);
  };
  const emit = hex => {
    const buf = Buffer.from(hex, 'hex');
    if (!curBytes) { curBytes = { k: 'b', d: [] }; items.push(curBytes); }
    for (let i = 0; i < buf.length; i++) curBytes.d.push(buf[i]);
  };
  const word = n => raw(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  const mark = name => { flush(); items.push({ k: 'lbl', n: name }); };
  const jmp = target => { flush(); items.push({ k: 'jmp', t: target, s: !!opts.shortBranches }); };
  const jcc = (cc, target) => { flush(); items.push({ k: 'jcc', cc, t: target, s: !!opts.shortBranches }); };
  const call = target => { flush(); items.push({ k: 'call', t: target }); };
  const ripLeaRcx = target => { flush(); items.push({ k: 'ripLea', t: target }); };

  const alignCode = a => { flush(); items.push({ k: 'align', a }); };

  function addJumpTable(tableLbl, targets) {
    tables.push({ tableLbl, targets });
  }

  function snapshot() {
    flush();
    return items.splice(0, items.length);
  }
  function appendItems(list) {
    flush();
    items.push(...list);
  }

  function finalize() {
    flush();
    const codeEndLbl = Symbol('codeEnd');
    items.push({ k: 'lbl', n: codeEndLbl });
    // Append deferred PIC jump tables at end of .text (keeps hot code dense!).
    for (const tbl of tables) {
      items.push({ k: 'align', a: 4 });
      items.push({ k: 'lbl', n: tbl.tableLbl });
      for (const t of tbl.targets) {
        items.push({ k: 'tbl4', t, base: tbl.tableLbl });
      }
    }

    // Fallthrough jump elimination: jmp T followed only by labels containing T.
    const active = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.k === 'jmp') {
        let fallsThrough = false;
        for (let j = i + 1; j < items.length; j++) {
          if (items[j].k === 'lbl') {
            if (items[j].n === it.t) { fallsThrough = true; break; }
          } else {
            break;
          }
        }
        if (fallsThrough) continue;
      }
      active.push(it);
    }

    // Optimistic fixed-point rel8 branch relaxation.
    let labelOff;
    for (;;) {
      labelOff = new Map();
      let off = 0;
      for (let i = 0; i < active.length; i++) {
        const it = active[i];
        it._off = off;
        if (it.k === 'lbl') labelOff.set(it.n, off);
        else if (it.k === 'b') off += it.d.length;
        else if (it.k === 'jmp') off += it.s ? 2 : 5;
        else if (it.k === 'jcc') off += it.s ? 2 : 6;
        else if (it.k === 'call') off += 5;
        else if (it.k === 'ripLea') off += 7;
        else if (it.k === 'align') off = Math.ceil(off / it.a) * it.a;
        else if (it.k === 'tbl4') off += 4;
      }
      if (!opts.shortBranches) break;
      let changed = false;
      for (let i = 0; i < active.length; i++) {
        const it = active[i];
        if ((it.k === 'jmp' || it.k === 'jcc') && it.s) {
          if (!labelOff.has(it.t)) throw Error('Missing label in assembler: ' + String(it.t));
          const disp = labelOff.get(it.t) - (it._off + 2);
          if (disp < -128 || disp > 127) {
            it.s = false;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }

    const out = [];
    for (let i = 0; i < active.length; i++) {
      const it = active[i];
      if (it.k === 'lbl') continue;
      if (it.k === 'b') { for (const v of it.d) out.push(v); continue; }
      if (it.k === 'align') {
        while (out.length % it.a !== 0) out.push(0x90); // NOP padding
        continue;
      }
      if (!labelOff.has(it.t)) throw Error('Missing module bytes label: ' + String(it.t));
      const targetOff = labelOff.get(it.t);
      if (it.k === 'jmp') {
        if (it.s) {
          const d = targetOff - (out.length + 2);
          out.push(0xeb, d & 255);
        } else {
          const d = targetOff - (out.length + 5);
          out.push(0xe9, d & 255, (d >>> 8) & 255, (d >>> 16) & 255, (d >>> 24) & 255);
        }
      } else if (it.k === 'jcc') {
        if (it.s) {
          const d = targetOff - (out.length + 2);
          out.push(0x70 + it.cc, d & 255);
        } else {
          const d = targetOff - (out.length + 6);
          out.push(0x0f, 0x80 + it.cc, d & 255, (d >>> 8) & 255, (d >>> 16) & 255, (d >>> 24) & 255);
        }
      } else if (it.k === 'call') {
        const d = targetOff - (out.length + 5);
        out.push(0xe8, d & 255, (d >>> 8) & 255, (d >>> 16) & 255, (d >>> 24) & 255);
      } else if (it.k === 'ripLea') {
        const d = targetOff - (out.length + 7);
        out.push(0x48, 0x8d, 0x0d, d & 255, (d >>> 8) & 255, (d >>> 16) & 255, (d >>> 24) & 255);
      } else if (it.k === 'tbl4') {
        const baseOff = labelOff.get(it.base);
        const d = targetOff - baseOff;
        out.push(d & 255, (d >>> 8) & 255, (d >>> 16) & 255, (d >>> 24) & 255);
      }
    }
    return { text: Buffer.from(out), codeEnd: labelOff.get(codeEndLbl) };
  }

  return { raw, emit, word, mark, jmp, jcc, call, ripLeaRcx, alignCode, addJumpTable, snapshot, appendItems, finalize };
}

// ============================================================================
// Main encoder
// ============================================================================
function encodeLinuxX64OptV3(origFrames, userOpts = {}) {
  const profileOpt = userOpts.profile !== undefined ? { profile: userOpts.profile } : undefined;
  const limits = resolveLimits(profileOpt);
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;
  const optCopy = { ...userOpts };
  delete optCopy.profile;
  const opts = { ...DEFAULT_OPTS, ...optCopy };
  const frames = inlineFrames(origFrames, opts);
  const isMultiFrame = frames.map(frameIsMulti);
  for (let i = 0; i < frames.length; i++) {
    if (isMultiFrame[i]) continue;
    foldFrame(frames[i], opts);
    rewriteRemPatterns(frames[i], opts);
    analyzeRangesAndFold(frames[i], opts);
    hoistFuelInFrame(frames[i], opts);
  }
  const entryId = frames.length - 1;
  if (isMultiFrame[entryId]) opts.inlineEntryFrame = false;
  const regArgsFrames = new Set();
  if (opts.regArgs) {
    for (let i = 0; i < frames.length; i++) {
      if (!isMultiFrame[i]) regArgsFrames.add(i);
    }
  }
  const reachable = opts.deadFrameElim
    ? findReachableFrames(frames, entryId, opts)
    : new Set(frames.map((_, i) => i));

  const asm = createAssembler(opts);
  const { raw, emit, word, mark, jmp, jcc, call, ripLeaRcx, alignCode, addJumpTable } = asm;

  const emitRex = (w, r, x, b) => {
    const v = 0x40 | (w ? 8 : 0) | (r ? 4 : 0) | (x ? 2 : 0) | (b ? 1 : 0);
    if (v !== 0x40) raw(v);
  };
  const rCode = name => REG[name] & 7;
  const rExt = name => REG[name] >> 3;

  function emitModrmDisp(regField, disp) {
    if (isImm8(disp)) { raw(0x40 | (regField << 3) | 5, disp & 255); }
    else { raw(0x80 | (regField << 3) | 5); word(disp); }
  }

  const movRegReg = (dst, src) => {
    if (dst === src) return;
    emitRex(0, rExt(src), 0, rExt(dst));
    raw(0x89, 0xc0 | (rCode(src) << 3) | rCode(dst));
  };
  const movRegImm = (dst, imm) => {
    imm = imm | 0;
    if (imm === 0) {
      emitRex(0, rExt(dst), 0, rExt(dst));
      raw(0x31, 0xc0 | (rCode(dst) << 3) | rCode(dst));
    } else {
      emitRex(0, 0, 0, rExt(dst));
      raw(0xb8 + rCode(dst));
      word(imm);
    }
  };
  const movRegMem = (dst, disp) => {
    emitRex(0, rExt(dst), 0, 0);
    raw(0x8b);
    emitModrmDisp(rCode(dst), disp);
  };
  const movMemReg = (disp, src) => {
    emitRex(0, rExt(src), 0, 0);
    raw(0x89);
    emitModrmDisp(rCode(src), disp);
  };
  const movQwordMemReg = (disp, src) => {
    emitRex(1, rExt(src), 0, 0);
    raw(0x89);
    emitModrmDisp(rCode(src), disp);
  };
  const movRegQwordMem = (dst, disp) => {
    emitRex(1, rExt(dst), 0, 0);
    raw(0x8b);
    emitModrmDisp(rCode(dst), disp);
  };
  const pushReg64 = name => {
    if (rExt(name)) raw(0x41);
    raw(0x50 + rCode(name));
  };

  // lea dst32, [src32 + imm] (does NOT modify flags!)
  const leaRegRegImm = (dst, src, imm) => {
    imm = imm | 0;
    if (imm === 0) { movRegReg(dst, src); return; }
    emitRex(0, rExt(dst), 0, rExt(src));
    const sc = rCode(src), dc = rCode(dst);
    if (isImm8(imm)) {
      raw(0x8d);
      if (sc === 4) raw(0x44 | (dc << 3), 0x24, imm & 255); // rsp/r12 need SIB
      else raw(0x40 | (dc << 3) | sc, imm & 255);
    } else {
      raw(0x8d);
      if (sc === 4) { raw(0x84 | (dc << 3), 0x24); word(imm); }
      else { raw(0x80 | (dc << 3) | sc); word(imm); }
    }
  };

  // lea dst32, [r1 + r2] (does NOT modify flags!)
  const leaRegRegReg = (dst, r1, r2) => {
    // Avoid rbp/r13 as base (sc===5 needs disp8=0) by swapping if possible
    if (rCode(r1) === 5 && rCode(r2) !== 5) { const t = r1; r1 = r2; r2 = t; }
    emitRex(0, rExt(dst), rExt(r2), rExt(r1));
    if (rCode(r1) === 5) {
      raw(0x8d, 0x44 | (rCode(dst) << 3), (rCode(r2) << 3) | rCode(r1), 0x00);
    } else {
      raw(0x8d, 0x04 | (rCode(dst) << 3), (rCode(r2) << 3) | rCode(r1));
    }
  };

  const aluRegReg = (kind, dst, src) => {
    if (kind === 'imul' || kind === 'mul') {
      emitRex(0, rExt(dst), 0, rExt(src));
      raw(0x0f, 0xaf, 0xc0 | (rCode(dst) << 3) | rCode(src));
      return;
    }
    if (kind === 'test') {
      emitRex(0, rExt(src), 0, rExt(dst));
      raw(0x85, 0xc0 | (rCode(src) << 3) | rCode(dst));
      return;
    }
    const op = kind === 'add' ? 0x01 : kind === 'sub' ? 0x29 : kind === 'cmp' ? 0x39 : kind === 'and' ? 0x21 : 0x31;
    emitRex(0, rExt(src), 0, rExt(dst));
    raw(op, 0xc0 | (rCode(src) << 3) | rCode(dst));
  };
  const aluRegMem = (kind, dst, disp) => {
    if (kind === 'imul' || kind === 'mul') {
      emitRex(0, rExt(dst), 0, 0);
      raw(0x0f, 0xaf);
      emitModrmDisp(rCode(dst), disp);
      return;
    }
    const op = kind === 'add' ? 0x03 : kind === 'sub' ? 0x2b : 0x3b;
    emitRex(0, rExt(dst), 0, 0);
    raw(op);
    emitModrmDisp(rCode(dst), disp);
  };
  const aluRegImm = (kind, dst, imm) => {
    imm = imm | 0;
    if (kind === 'imul' || kind === 'mul') {
      emitRex(0, rExt(dst), 0, rExt(dst));
      if (isImm8(imm)) raw(0x6b, 0xc0 | (rCode(dst) << 3) | rCode(dst), imm & 255);
      else { raw(0x69, 0xc0 | (rCode(dst) << 3) | rCode(dst)); word(imm); }
      return;
    }
    const ext = kind === 'add' ? 0 : kind === 'and' ? 4 : kind === 'sub' ? 5 : kind === 'xor' ? 6 : 7;
    if (isImm8(imm)) {
      emitRex(0, 0, 0, rExt(dst));
      raw(0x83, 0xc0 | (ext << 3) | rCode(dst), imm & 255);
    } else if (dst === 'eax') {
      const op = kind === 'add' ? 0x05 : kind === 'and' ? 0x25 : kind === 'sub' ? 0x2d : kind === 'xor' ? 0x35 : 0x3d;
      raw(op);
      word(imm);
    } else {
      emitRex(0, 0, 0, rExt(dst));
      raw(0x81, 0xc0 | (ext << 3) | rCode(dst));
      word(imm);
    }
  };
  const aluMemImm = (disp, imm) => {
    imm = imm | 0;
    if (isImm8(imm)) { raw(0x83); emitModrmDisp(7, disp); raw(imm & 255); }
    else { raw(0x81); emitModrmDisp(7, disp); word(imm); }
  };
  const emitShiftImm = (opExt, dst, k) => {
    emitRex(0, 0, 0, rExt(dst));
    if (k === 1) raw(0xd1, 0xc0 | (opExt << 3) | rCode(dst));
    else raw(0xc1, 0xc0 | (opExt << 3) | rCode(dst), k & 255);
  };

  function emitDivPosConst(d, lhsRange = null) {
    if (d === 1) return;
    const nonNeg = opts.rangeOpt && lhsRange && lhsRange[0] >= 0;
    if (isPow2(d)) {
      const k = ctz32(d);
      if (nonNeg) { emitShiftImm(5, 'eax', k); return; }
      if (k === 1) { emit('89c1c1e91f01c8d1f8'); }
      else {
        const bias = d - 1;
        if (isImm8(bias)) { emit('8d48'); raw(bias & 255); }
        else { emit('8d88'); word(bias); }
        emit('85c00f48c1c1f8');
        raw(k);
      }
      return;
    }
    if (nonNeg && d === 10 && lhsRange[1] <= 1028) {
      emit('69c0'); word(205);
      emitShiftImm(5, 'eax', 11);
      return;
    }
    const { unsignedM, s, fitsSigned32 } = magicSigned32(d);
    if (nonNeg) {
      if (fitsSigned32) {
        emit('4863c04869c0'); word(unsignedM);
        emit('48c1f8'); raw(32 + s);
      } else {
        emit('4863c041bb'); word(unsignedM);
        emit('490fafc348c1f8'); raw(32 + s);
      }
      return;
    }
    if (fitsSigned32) {
      emit('89c1c1e91f4863c04869c0'); word(unsignedM);
      emit('48c1f8'); raw(32 + s);
      emit('01c8');
    } else {
      emit('89c1c1e91f4863c041bb'); word(unsignedM);
      emit('490fafc348c1f8'); raw(32 + s);
      emit('01c8');
    }
  }

  function emitRemPow2(k, xRange = null) {
    const mask = (1 << k) - 1;
    if (opts.rangeOpt && xRange && xRange[0] >= 0) {
      aluRegImm('and', 'eax', mask);
      return;
    }
    emit('89c1c1f91f31c829c8');
    aluRegImm('and', 'eax', mask);
    emit('31c829c8');
  }

  // Track callee-saved regs used across ALL emitted frames so trampoline / inlined entry
  // saves/restores only what the module actually uses (+ always r13).
  const moduleUsedCallee = new Set();

  // First analyze & encode all NON-entry reachable frames (or all frames if !inlineEntryFrame).
  function encodeFrame(id, frame, isInlinedEntry = false, entryExtraCallee = []) {
    const defs = new Map();
    const aliases = new Map();
    const resolve = slot => {
      if (slot < 0) return slot;
      let cur = slot;
      while (aliases.has(cur)) cur = aliases.get(cur);
      return cur;
    };

    (function collectDefs(block) {
      for (const s of block.steps) {
        if (s.op === 'charge') continue;
        if (s.op === 'const') defs.set(s.out, { kind: 'const', value: s.value | 0 });
        else if (s.op === 'param') defs.set(s.out, { kind: 'param', param: s.param });
        else if (s.op === 'input') defs.set(s.out, { kind: 'input' });
        else if (s.op === 'copy' && s.left >= 0) aliases.set(s.out, resolve(s.left));
        else if (s.op === 'if') { collectDefs(s.yes); collectDefs(s.no); }
        else if (s.op === 'repeat' && s.inlinedCallee) collectDefs(s.inlinedCallee.body);
      }
    })(frame.body);

    const getConstVal = slot => {
      if (slot < 0) return null;
      const r = resolve(slot);
      const d = defs.get(r);
      return d && d.kind === 'const' ? d.value : null;
    };

    const isStepInfallible = s => {
      if (BASE_INFALLIBLE.has(s.op)) return true;
      if (opts.rangeOpt && s.noOverflow) return true;
      if (opts.lenAndBoundsOpt && s.op === 'byte' && s.inBounds) return true;
      if (opts.fuelCoalesceConstDiv) {
        if (s.op === 'rem_pow2') return true;
        if (s.op === 'mul' && s.infallibleMul) return true;
        if (s.op === 'div') {
          const d = getConstVal(s.right);
          if (d !== null && d !== 0 && d !== -1) return true;
        }
      }
      return false;
    };

    let frameHasCall = false, frameHasRepeat = false, frameHasRealIdiv = false;
    (function scanFrameProps(block) {
      for (const s of block.steps) {
        if (s.op === 'call') frameHasCall = true;
        else if (s.op === 'repeat') {
          frameHasRepeat = true;
          if (!s.inlinedCallee) frameHasCall = true;
          else scanFrameProps(s.inlinedCallee.body);
        } else if (s.op === 'div') {
          const d = getConstVal(s.right);
          if (!(opts.divMagic && d !== null && d >= 1)) frameHasRealIdiv = true;
        } else if (s.op === 'if') {
          scanFrameProps(s.yes);
          scanFrameProps(s.no);
        }
      }
    })(frame.body);

    // Count canonical uses of every non-pure slot.
    const uses = new Map();
    const paramUses = new Map();
    const addUse = slot => {
      if (slot < 0) return;
      const r = resolve(slot);
      if (defs.has(r)) {
        const d = defs.get(r);
        if (d.kind === 'param') paramUses.set(d.param, (paramUses.get(d.param) || 0) + 1);
        return;
      }
      uses.set(r, (uses.get(r) || 0) + 1);
    };
    (function countUses(block) {
      for (const s of block.steps) {
        if (META_OPS.has(s.op) || s.op === 'length') continue;
        if (s.op === 'byte') addUse(s.right);
        else if (s.op === 'not') addUse(s.left);
        else if (s.op === 'rem_pow2') addUse(s.x);
        else if (s.op === 'repeat') {
          addUse(s.count); addUse(s.count); addUse(s.seed);
          if (s.inlinedCallee) countUses(s.inlinedCallee.body);
        } else if (s.op === 'call') { for (const a of s.args) addUse(a); }
        else if (s.op === 'if') { addUse(s.left); countUses(s.yes); countUses(s.no); }
        else { addUse(s.left); addUse(s.right); }
      }
      addUse(block.result);
    })(frame.body);

    const stepDefMap = new Map();
    (function indexDefs(b) {
      for (const s of b.steps) {
        if (s.out !== undefined) stepDefMap.set(s.out, s);
        if (s.op === 'if') { indexDefs(s.yes); indexDefs(s.no); }
        else if (s.op === 'repeat' && s.inlinedCallee) indexDefs(s.inlinedCallee.body);
      }
    })(frame.body);
    function findStepDef(_b, slot) { return stepDefMap.get(slot) || null; }

    function isBlockCompletelyInfallible(b) {
      for (const s of b.steps) {
        if (s.op === 'if') {
          if (!isBlockCompletelyInfallible(s.yes) || !isBlockCompletelyInfallible(s.no)) return false;
          continue;
        }
        if (!isStepInfallible(s)) return false;
      }
      return true;
    }

    // Helper: check if an `if` step is a pure, completely infallible boolean expression suitable for threading
    function isThreadableBoolIf(s) {
      if (!opts.shortCircuitIf || s.op !== 'if') return false;
      if (!isBlockCompletelyInfallible(s.yes) || !isBlockCompletelyInfallible(s.no)) return false;
      const yr = getConstVal(s.yes.result);
      const nr = getConstVal(s.no.result);
      const yDef = s.yes.result >= 0 ? findStepDef(s.yes, resolve(s.yes.result)) : null;
      const nDef = s.no.result >= 0 ? findStepDef(s.no, resolve(s.no.result)) : null;
      const okVal = (c, d) =>
        c === 0 || c === 1 ||
        (d && (d.op === 'eq' || d.op === 'lt' || d.op === 'not' || d.op === 'if'));
      return okVal(yr, yDef) && okVal(nr, nDef);
    }

    function isDeadInfallible(s) {
      if (META_OPS.has(s.op) || s.op === 'if' || s.op === 'repeat' || s.op === 'call') return false;
      const r = resolve(s.out);
      if ((uses.get(r) || 0) !== 0) return false;
      return isStepInfallible(s);
    }

    // Identify fused compare/not/rem_pow2/cond-if -> if steps and single-use eax-forwarded steps.
    const fusedSteps = new Set();
    const fusedRemEq = new Map();
    const fusedCondByIf = new Map();   // if-step -> fused producer step (eq/lt/not/rem_eq/if)
    const noSpill = new Set();
    const threadedIfConds = new Map(); // if-step -> cond-if-step

    function findNextRealIdx(steps, idx) {
      for (let j = idx + 1; j < steps.length; j++) {
        if (META_OPS.has(steps[j].op)) continue;
        if (isDeadInfallible(steps[j])) continue;
        return j;
      }
      return -1;
    }

    function markLocalOpts(block) {
      const steps = block.steps;
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        if (s.op === 'if') { markLocalOpts(s.yes); markLocalOpts(s.no); }
        if (s.op === 'repeat' && s.inlinedCallee) markLocalOpts(s.inlinedCallee.body);
        if (META_OPS.has(s.op) || s.op === 'repeat') continue;
        const r = resolve(s.out);
        if (uses.get(r) !== 1) continue;
        const nextIdx = findNextRealIdx(steps, i);
        if (nextIdx === -1) {
          if (resolve(block.result) === r) noSpill.add(r);
          continue;
        }
        const next = steps[nextIdx];
        if (next.op === 'if' && resolve(next.left) === r) {
          if (s.op === 'eq' || s.op === 'lt' || s.op === 'not') {
            fusedSteps.add(s);
            fusedCondByIf.set(next, s);
            noSpill.add(r);
          } else if (isThreadableBoolIf(s)) {
            fusedSteps.add(s);
            fusedCondByIf.set(next, s);
            threadedIfConds.set(next, s);
            noSpill.add(r);
          } else {
            noSpill.add(r);
          }
        } else if (
          next.op === 'eq' && s.op === 'rem_pow2' && s.k === 1 &&
          ((resolve(next.left) === r && getConstVal(next.right) === 1) ||
           (resolve(next.right) === r && getConstVal(next.left) === 1))
        ) {
          const afterIdx = findNextRealIdx(steps, nextIdx);
          const afterNext = afterIdx !== -1 ? steps[afterIdx] : null;
          if (!(afterNext && afterNext.op === 'if' && resolve(afterNext.left) === resolve(next.out))) {
            fusedSteps.add(s);
            noSpill.add(r);
          } else {
            fusedRemEq.set(next, s);
            fusedSteps.add(s);
            noSpill.add(r);
          }
        } else if (next.op === 'byte' && resolve(next.right) === r) {
          noSpill.add(r);
        } else if (next.op === 'not' && resolve(next.left) === r) {
          noSpill.add(r);
        } else if (next.op === 'rem_pow2' && resolve(next.x) === r) {
          noSpill.add(r);
        } else if (!regArgsFrames.has(next.callee) && next.op === 'call' && next.args.length > 0 && resolve(next.args[next.args.length - 1]) === r) {
          noSpill.add(r);
        } else if (next.op === 'call' && regArgsFrames.has(next.callee) && next.args.length === 1 && resolve(next.args[0]) === r) {
          noSpill.add(r);
        } else if (next.op === 'add' || next.op === 'sub' || next.op === 'mul' || next.op === 'div' || next.op === 'eq' || next.op === 'lt') {
          const leftR = resolve(next.left);
          const rightR = resolve(next.right);
          if (leftR === r && rightR !== r) noSpill.add(r);
          else if (rightR === r && leftR !== r && (next.op === 'add' || next.op === 'mul' || next.op === 'eq')) noSpill.add(r);
        }
      }
    }
    markLocalOpts(frame.body);

    // Also mark single-use boolean leaves inside any threaded if-cond as fused/noSpill!
    function markThreadedSubBlock(blk) {
      const steps = blk.steps;
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        if (META_OPS.has(s.op)) continue;
        if (s.op === 'eq' || s.op === 'lt' || s.op === 'not') {
          const r = resolve(s.out);
          if (uses.get(r) === 1 && resolve(blk.result) === r) {
            noSpill.add(r);
          }
        } else if (s.op === 'if') {
          const r = resolve(s.out);
          if (uses.get(r) === 1 && resolve(blk.result) === r && isThreadableBoolIf(s)) {
            noSpill.add(r);
            markThreadedSubBlock(s.yes);
            markThreadedSubBlock(s.no);
          }
        }
      }
    }
    for (const [, condIf] of threadedIfConds) {
      markThreadedSubBlock(condIf.yes);
      markThreadedSubBlock(condIf.no);
    }

    // Register allocation.
    const useRepeatRegs = opts.repeatRegs && frameHasRepeat;
    const availCallee = useRepeatRegs
      ? CALLEE_REGS.filter(r => r !== 'ebx' && r !== 'r14d' && r !== 'r15d')
      : [...CALLEE_REGS];

    const slotReg = new Map();
    const paramLoc = new Map();
    const usedCallee = [];
    const markCalleeUsed = r => {
      if (CALLEE_REGS.includes(r)) {
        moduleUsedCallee.add(r);
        if (!usedCallee.includes(r)) usedCallee.push(r);
      }
    };
    const prologueMoves = [];
    const slotDisp = new Map();

    // When inlined entry, [rbp-8] is r13, then [rbp-16..rbp-8*(1+extra.length)] are entryExtraCallee!
    const spillStartOffset = isInlinedEntry ? 8 * (1 + entryExtraCallee.length) : 0;
    let spilled = 0;
    const allocSpill = () => {
      const disp = -(spillStartOffset + 4 * (spilled + 1));
      spilled++;
      return disp;
    };

    if (useRepeatRegs) {
      markCalleeUsed('ebx');
      markCalleeUsed('r14d');
      markCalleeUsed('r15d');
    }

    const stackParamBase = 16;
    const calleeCursor = { i: 0 };
    const allocCallee = () => calleeCursor.i < availCallee.length ? availCallee[calleeCursor.i++] : null;

    for (let p = 0; p < frame.params.length; p++) {
      const pUse = paramUses.get(p) || 0;
      if (!opts.regArgs || p >= ARG_REGS.length) {
        const idx = opts.regArgs ? p - ARG_REGS.length : p;
        paramLoc.set(p, { kind: 'mem', disp: stackParamBase + 8 * idx });
        continue;
      }
      const inReg = ARG_REGS[p];
      const clobberedByCall = frameHasCall;
      const clobberedByIdiv = frameHasRealIdiv && inReg === 'edx';
      if (!clobberedByCall && !clobberedByIdiv) {
        paramLoc.set(p, { kind: 'reg', reg: inReg });
      } else if (pUse === 0) {
        paramLoc.set(p, { kind: 'reg', reg: inReg });
      } else if (opts.regAlloc) {
        const cr = allocCallee();
        if (cr) {
          markCalleeUsed(cr);
          prologueMoves.push({ dst: cr, src: inReg });
          paramLoc.set(p, { kind: 'reg', reg: cr });
        } else {
          const disp = allocSpill();
          prologueMoves.push({ disp, src: inReg });
          paramLoc.set(p, { kind: 'mem', disp });
        }
      } else {
        const disp = allocSpill();
        prologueMoves.push({ disp, src: inReg });
        paramLoc.set(p, { kind: 'mem', disp });
      }
    }

    // Rank remaining slots needing storage by use count.
    const needStorage = [];
    for (let s = 0; s < frame.slots.length; s++) {
      if (defs.has(s) || aliases.has(s) || noSpill.has(s) || !uses.has(s)) continue;
      needStorage.push({ slot: s, uses: uses.get(s) });
    }
    needStorage.sort((a, b) => b.uses - a.uses || a.slot - b.slot);

    // KEY v3 WIN (Pass 8): allow callerRegAlloc in call-free frames even when frameHasRepeat
    // is true (as long as all repeats are inlined, so frameHasCall === false)!
    const allowCallerPool = opts.hotLoopRegs
      ? (!frameHasCall && (opts.callerRegAlloc || opts.regAlloc))
      : (!frameHasCall && !frameHasRepeat && (opts.callerRegAlloc || opts.regAlloc));

    const freeCaller = allowCallerPool
      ? CALLER_POOL.filter(r => {
          if (frameHasRealIdiv && r === 'edx') return false;
          for (const [, loc] of paramLoc) if (loc.kind === 'reg' && loc.reg === r) return false;
          return true;
        })
      : [];
    let callerCursor = 0;

    for (const item of needStorage) {
      if (opts.callerRegAlloc && callerCursor < freeCaller.length) {
        slotReg.set(item.slot, freeCaller[callerCursor++]);
        continue;
      }
      if (opts.regAlloc) {
        const cr = allocCallee();
        if (cr) { markCalleeUsed(cr); slotReg.set(item.slot, cr); continue; }
        if (callerCursor < freeCaller.length) { slotReg.set(item.slot, freeCaller[callerCursor++]); continue; }
      }
      slotDisp.set(item.slot, allocSpill());
    }

    // Frame size layout.
    const saveOff = {};
    let fsize;
    if (isInlinedEntry) {
      // entryExtraCallee are already allocated at [rbp-16 .. rbp-8*(1+entryExtraCallee.length)]
      const totalBytes = spillStartOffset + spilled * 4;
      fsize = Math.ceil(totalBytes / 16) * 16;
    } else {
      const spillBytes = spilled * 4;
      const saveBase = Math.ceil(spillBytes / 8) * 8;
      for (let k = 0; k < usedCallee.length; k++) {
        saveOff[usedCallee[k]] = -(saveBase + 8 * (k + 1));
      }
      const rawBytes = saveBase + usedCallee.length * 8;
      fsize = rawBytes === 0 ? 0 : Math.ceil(rawBytes / 16) * 16;
    }

    let eaxSlot = -1;
    const opOf = slot => {
      if (slot === -100) return { kind: 'reg', reg: 'ebx' };
      if (slot === -101) return { kind: 'reg', reg: 'r14d' };
      const r = resolve(slot);
      if (defs.has(r)) {
        const d = defs.get(r);
        if (d.kind === 'const') return { kind: 'const', value: d.value };
        if (d.kind === 'input') return { kind: 'const', value: 0 };
        return paramLoc.get(d.param);
      }
      if (eaxSlot === r) return { kind: 'eax' };
      if (slotReg.has(r)) return { kind: 'reg', reg: slotReg.get(r) };
      if (!slotDisp.has(r)) throw Error('Internal opt-v3 error: unspilled slot ' + r + ' (eax=' + eaxSlot + ')');
      return { kind: 'mem', disp: slotDisp.get(r) };
    };

    const loadRegOp = (dst, op) => {
      if (op.kind === 'eax') movRegReg(dst, 'eax');
      else if (op.kind === 'reg') movRegReg(dst, op.reg);
      else if (op.kind === 'const') movRegImm(dst, op.value);
      else movRegMem(dst, op.disp);
    };
    const loadEaxOp = op => loadRegOp('eax', op);
    const loadEcxOp = op => loadRegOp('ecx', op);

    const lblOverflow = isInlinedEntry ? 'entry_overflow' : 'overflow';
    const lblDivision = isInlinedEntry ? 'entry_division' : 'division';
    const lblBounds = isInlinedEntry ? 'entry_bounds' : 'bounds';
    const lblLimit = isInlinedEntry ? 'entry_limit' : 'limit';
    const lblBadCount = isInlinedEntry ? 'entry_badCount' : 'badCount';
    const lblFaultDone = isInlinedEntry ? 'outer_done' : 'fault_done';

    const emitFuel = (cost, faultLabel) => {
      if (!cost) return;
      if (cost <= 127) { emit('83ef'); raw(cost); }
      else { emit('81ef'); word(cost); }
      jcc(CC.b, faultLabel);
    };

    const emitStoreIfNeeded = slot => {
      const r = resolve(slot);
      eaxSlot = r;
      if (slotReg.has(r)) movRegReg(slotReg.get(r), 'eax');
      else if (slotDisp.has(r)) movMemReg(slotDisp.get(r), 'eax');
    };

    function emitCmp(a, b) {
      if (a.kind === 'reg' && b.kind === 'const') {
        if (opts.peepholeTestZero && b.value === 0) aluRegReg('test', a.reg, a.reg);
        else aluRegImm('cmp', a.reg, b.value);
        return false;
      }
      if (a.kind === 'const' && b.kind === 'reg') {
        if (opts.peepholeTestZero && a.value === 0) aluRegReg('test', b.reg, b.reg);
        else aluRegImm('cmp', b.reg, a.value);
        return true;
      }
      if (a.kind === 'mem' && b.kind === 'const') { aluMemImm(a.disp, b.value); return false; }
      if (a.kind === 'const' && b.kind === 'mem') { aluMemImm(b.disp, a.value); return true; }
      if (a.kind === 'eax' && b.kind === 'const') {
        if (opts.peepholeTestZero && b.value === 0) emit('85c0');
        else aluRegImm('cmp', 'eax', b.value);
        return false;
      }
      if (a.kind === 'const' && b.kind === 'eax') {
        if (opts.peepholeTestZero && a.value === 0) emit('85c0');
        else aluRegImm('cmp', 'eax', a.value);
        return true;
      }
      if (a.kind === 'reg' && b.kind === 'reg') { aluRegReg('cmp', a.reg, b.reg); return false; }
      if (a.kind === 'eax' && b.kind === 'reg') { aluRegReg('cmp', 'eax', b.reg); return false; }
      if (a.kind === 'reg' && b.kind === 'eax') { aluRegReg('cmp', a.reg, 'eax'); return false; }
      if (a.kind === 'eax' && b.kind === 'mem') { aluRegMem('cmp', 'eax', b.disp); return false; }
      if (a.kind === 'mem' && b.kind === 'eax') { aluRegMem('cmp', 'eax', a.disp); return true; }
      if (a.kind === 'reg' && b.kind === 'mem') { aluRegMem('cmp', a.reg, b.disp); return false; }
      if (a.kind === 'mem' && b.kind === 'reg') { aluRegMem('cmp', b.reg, a.disp); return true; }
      if (b.kind === 'eax') {
        movRegReg('ecx', 'eax');
        loadEaxOp(a);
        aluRegReg('cmp', 'eax', 'ecx');
        return false;
      }
      loadEaxOp(a);
      if (b.kind === 'const') {
        if (opts.peepholeTestZero && b.value === 0) emit('85c0');
        else aluRegImm('cmp', 'eax', b.value);
      } else if (b.kind === 'reg') aluRegReg('cmp', 'eax', b.reg);
      else aluRegMem('cmp', 'eax', b.disp);
      return false;
    }

    const emitTestCond = op => {
      if (op.kind === 'eax') emit('85c0');
      else if (op.kind === 'reg') aluRegReg('test', op.reg, op.reg);
      else if (op.kind === 'mem') aluMemImm(op.disp, 0);
      else { loadEaxOp(op); emit('85c0'); }
    };

    function emitRegCallArgs(args) {
      const regCount = Math.min(args.length, ARG_REGS.length);
      const stackArgs = args.slice(ARG_REGS.length);
      const pad = stackArgs.length % 2;
      if (pad) emit('6a00');
      for (let k = stackArgs.length - 1; k >= 0; k--) {
        const a = opOf(stackArgs[k]);
        if (a.kind === 'eax') emit('50');
        else if (a.kind === 'reg') pushReg64(a.reg);
        else if (a.kind === 'const') {
          if (isImm8(a.value)) { emit('6a'); raw(a.value & 255); }
          else { emit('68'); word(a.value); }
        } else { loadEaxOp(a); emit('50'); }
      }
      if (regCount === 0) return stackArgs.length + pad;
      const ops = [];
      for (let k = 0; k < regCount; k++) ops.push(opOf(args[k]));
      if (regCount === 1) { loadRegOp(ARG_REGS[0], ops[0]); return stackArgs.length + pad; }
      let conflict = false;
      const written = new Set();
      for (let i = 0; i < regCount; i++) {
        const op = ops[i];
        if ((op.kind === 'reg' && written.has(op.reg)) || (op.kind === 'eax' && written.has('eax'))) {
          conflict = true; break;
        }
        written.add(ARG_REGS[i]);
      }
      if (!conflict) {
        for (let i = 0; i < regCount; i++) loadRegOp(ARG_REGS[i], ops[i]);
      } else {
        const saved = new Map(), pushes = [];
        for (let i = 0; i < regCount; i++) {
          const op = ops[i];
          if (op.kind === 'eax') { saved.set(i, pushes.length); pushes.push('eax'); }
          else if (op.kind === 'reg') { saved.set(i, pushes.length); pushes.push(op.reg); }
        }
        for (const r of pushes) pushReg64(r);
        const totalPushes = pushes.length;
        for (let i = 0; i < regCount; i++) {
          if (saved.has(i)) {
            const dispFromRsp = (totalPushes - 1 - saved.get(i)) * 8;
            emitRex(0, rExt(ARG_REGS[i]), 0, 0);
            raw(0x8b);
            if (dispFromRsp === 0) raw(0x04 | (rCode(ARG_REGS[i]) << 3), 0x24);
            else raw(0x44 | (rCode(ARG_REGS[i]) << 3), 0x24, dispFromRsp & 255);
          } else {
            loadRegOp(ARG_REGS[i], ops[i]);
          }
        }
        if (totalPushes > 0) { emit('4883c4'); raw(totalPushes * 8); }
      }
      return stackArgs.length + pad;
    }

    // ------------------------------------------------------------------------
    // Pass 6 helper: Extract dense eq(x, c_i) switch chains (exact cumCost!)
    // ------------------------------------------------------------------------
    function extractEqChainFromBlock(block, startIdx, baseCost, matchBoolTail = false) {
      let targetSlot = -1;
      const cases = [];
      let curBlock = block;
      let idx = startIdx;
      let cumCost = baseCost;
      let defaultBlock = null;
      let defaultCost = 0;

      for (;;) {
        const steps = curBlock.steps;
        let stepCost = 0;
        let j = idx;
        while (j < steps.length && (META_OPS.has(steps[j].op) || isDeadInfallible(steps[j]))) {
          stepCost += steps[j].cost || 0;
          j++;
        }
        if (j >= steps.length) break;
        const eqS = steps[j];
        if (eqS.op !== 'eq') break;
        const lc = getConstVal(eqS.left), rc = getConstVal(eqS.right);
        let xSlot, cVal;
        if (lc === null && rc !== null && eqS.left >= 0) { xSlot = resolve(eqS.left); cVal = rc; }
        else if (rc === null && lc !== null && eqS.right >= 0) { xSlot = resolve(eqS.right); cVal = lc; }
        else break;
        if (targetSlot === -1) targetSlot = xSlot;
        else if (targetSlot !== xSlot) break;

        stepCost += eqS.cost || 0;
        const eqOut = resolve(eqS.out);
        if (uses.get(eqOut) !== 1) break;

        let k = j + 1;
        while (k < steps.length && (META_OPS.has(steps[k].op) || isDeadInfallible(steps[k]))) {
          stepCost += steps[k].cost || 0;
          k++;
        }
        // Tail eq(x, c_last) in a Bool chain like is_ws(b) or is_escape_char(b)
        if (matchBoolTail && k === steps.length && resolve(curBlock.result) === eqOut) {
          cases.push({ val: cVal, cumCost: cumCost + stepCost, boolResult: 1 });
          defaultBlock = { steps: [], result: -999, boolResult: 0 };
          defaultCost = cumCost + stepCost;
          break;
        }
        if (k >= steps.length) break;
        const ifS = steps[k];
        if (ifS.op !== 'if' || resolve(ifS.left) !== eqOut) break;
        // Must be the tail of curBlock (no steps after ifS except copy/meta returning ifS.out)
        if (curBlock === block) {
          // Outer switch: can have trailing steps in caller (we record resumeIdx)
        } else {
          let m = k + 1;
          while (m < steps.length && (META_OPS.has(steps[m].op) || isDeadInfallible(steps[m]))) {
            if (steps[m].cost) break;
            m++;
          }
          if (m !== steps.length || resolve(curBlock.result) !== resolve(ifS.out)) break;
        }

        stepCost += ifS.cost || 0;
        const nextCum = cumCost + stepCost;
        if (matchBoolTail) {
          const yr = getConstVal(ifS.yes.result);
          if (yr !== 0 && yr !== 1) break;
          // Ensure yes arm is pure meta/charges only
          let yesCost = 0;
          let pureYes = true;
          for (const ys of ifS.yes.steps) {
            if (!META_OPS.has(ys.op) && !isDeadInfallible(ys)) { pureYes = false; break; }
            yesCost += ys.cost || 0;
          }
          if (!pureYes) break;
          cases.push({ val: cVal, cumCost: nextCum + yesCost, boolResult: yr });
        } else {
          cases.push({ val: cVal, cumCost: nextCum, yes: ifS.yes, outSlot: ifS.out });
        }

        if (curBlock === block) {
          // Save outer ifS for continuation
          cases[cases.length - 1]._outerIf = ifS;
          cases[cases.length - 1]._outerEndIdx = k;
        }
        curBlock = ifS.no;
        idx = 0;
        cumCost = nextCum;
        defaultBlock = ifS.no;
        defaultCost = nextCum;
      }

      if (cases.length < opts.jumpTableMinCases) return null;
      // Deduplicate constants (first match wins!).
      const seen = new Set();
      const uniqueCases = [];
      let minC = Infinity, maxC = -Infinity;
      for (const c of cases) {
        if (seen.has(c.val)) continue;
        seen.add(c.val);
        uniqueCases.push(c);
        if (c.val < minC) minC = c.val;
        if (c.val > maxC) maxC = c.val;
      }
      const span = maxC - minC;
      if (uniqueCases.length < opts.jumpTableMinCases || span < 0 || span > opts.jumpTableMaxSpan) {
        return null;
      }
      if (!defaultBlock) return null;
      // Calculate exact default trailing cost if matchBoolTail and defaultBlock has only charges
      if (matchBoolTail && defaultBlock.boolResult === undefined) {
        const dc = getConstVal(defaultBlock.result);
        if (dc !== 0 && dc !== 1) return null;
        let dCost = 0;
        for (const ds of defaultBlock.steps) {
          if (!META_OPS.has(ds.op) && !isDeadInfallible(ds)) return null;
          dCost += ds.cost || 0;
        }
        defaultBlock = { steps: [], result: -999, boolResult: dc };
        defaultCost += dCost;
      }
      return {
        targetSlot,
        cases: uniqueCases,
        minC,
        maxC,
        span,
        defaultBlock,
        defaultCost,
        outerIf: cases[0]._outerIf,
        outerEndIdx: cases[0]._outerEndIdx,
      };
    }

    function emitSwitchDispatch(targetSlot, minC, span, defaultLbl, tableLbl) {
      const op = opOf(targetSlot);
      if (op.kind === 'reg' && minC !== 0 && rCode(op.reg) !== 5 && rCode(op.reg) !== 4) {
        // lea eax, [reg - minC] (single instruction, no extra mov!)
        leaRegRegImm('eax', op.reg, -minC);
      } else {
        loadEaxOp(op);
        if (minC !== 0) aluRegImm('sub', 'eax', minC);
      }
      aluRegImm('cmp', 'eax', span);
      jcc(CC.a, defaultLbl);
      ripLeaRcx(tableLbl);          // lea rcx, [rip + tbl]
      emit('48630481');             // movsxd rax, DWORD PTR [rcx + rax*4]
      emit('4801c1');               // add rcx, rax
      emit('ffe1');                 // jmp rcx
    }

    function emitJumpTableForValueChain(sw, isLoopBody) {
      const endLbl = Symbol('swEnd');
      const defaultLbl = Symbol('swDef');
      const tableLbl = Symbol('swTbl');
      let minFuel = sw.defaultCost;
      for (const c of sw.cases) if (c.cumCost < minFuel) minFuel = c.cumCost;
      emitFuel(minFuel, lblLimit);
      emitSwitchDispatch(sw.targetSlot, sw.minC, sw.span, defaultLbl, tableLbl);

      const valToLbl = new Map();
      const caseLbls = sw.cases.map(() => Symbol('swCase'));
      for (let i = 0; i < sw.cases.length; i++) valToLbl.set(sw.cases[i].val, caseLbls[i]);
      const targets = [];
      for (let j = 0; j <= sw.span; j++) {
        const v = sw.minC + j;
        targets.push(valToLbl.has(v) ? valToLbl.get(v) : defaultLbl);
      }
      addJumpTable(tableLbl, targets);

      for (let i = 0; i < sw.cases.length; i++) {
        const c = sw.cases[i];
        mark(caseLbls[i]);
        eaxSlot = -1;
        emitFuel(c.cumCost - minFuel, lblLimit);
        emitBlock(c.yes, isLoopBody);
        jmp(endLbl);
      }
      mark(defaultLbl);
      eaxSlot = -1;
      emitFuel(sw.defaultCost - minFuel, lblLimit);
      emitBlock(sw.defaultBlock, isLoopBody);
      mark(endLbl);
      eaxSlot = -1;
      emitStoreIfNeeded(sw.outerIf.out);
    }

    // ------------------------------------------------------------------------
    // Pass 4 helper: Short-circuit control-flow threading for boolean `if`s
    // ------------------------------------------------------------------------
    function emitBoolBranch(block, trueLbl, falseLbl, extraExitCost, fallthrough, isLoopBody) {
      // Optional: if this Bool block is a dense eq(x, c_i) chain (e.g. is_ws, is_escape_char),
      // emit a PIC jump table threading directly to trueLbl / falseLbl!
      if (opts.jumpTables) {
        const sw = extractEqChainFromBlock(block, 0, 0, true);
        if (sw) {
          const defaultLbl = Symbol('bswDef');
          const tableLbl = Symbol('bswTbl');
          let minFuel = sw.defaultCost + extraExitCost;
          for (const c of sw.cases) {
            const fc = c.cumCost + extraExitCost;
            if (fc < minFuel) minFuel = fc;
          }
          emitFuel(minFuel, lblLimit);
          // Group cases by (boolResult, fuelRem) to share stubs!
          const stubMap = new Map();
          const getStub = (isTrue, remFuel) => {
            if (remFuel === 0) return isTrue ? trueLbl : falseLbl;
            const key = (isTrue ? 'T:' : 'F:') + remFuel;
            if (!stubMap.has(key)) stubMap.set(key, { lbl: Symbol('bswStub'), isTrue, remFuel });
            return stubMap.get(key).lbl;
          };
          const defTarget = getStub(sw.defaultBlock.boolResult === 1, sw.defaultCost + extraExitCost - minFuel);
          emitSwitchDispatch(sw.targetSlot, sw.minC, sw.span, defTarget, tableLbl);
          const valToLbl = new Map();
          for (const c of sw.cases) {
            valToLbl.set(c.val, getStub(c.boolResult === 1, c.cumCost + extraExitCost - minFuel));
          }
          const targets = [];
          for (let j = 0; j <= sw.span; j++) {
            const v = sw.minC + j;
            targets.push(valToLbl.has(v) ? valToLbl.get(v) : defTarget);
          }
          addJumpTable(tableLbl, targets);
          for (const st of stubMap.values()) {
            mark(st.lbl);
            emitFuel(st.remFuel, lblLimit);
            jmp(st.isTrue ? trueLbl : falseLbl);
          }
          return;
        }
      }

      // Walk straight-line steps leading up to the final boolean result of `block`.
      const steps = block.steps;
      let runFlushed = false;
      let localPending = null;
      const flushFrom = i => {
        if (runFlushed) return;
        let sum = 0;
        for (let j = i; j < steps.length; j++) {
          const t = steps[j];
          sum += t.cost || 0;
          if (!isStepInfallible(t)) break;
        }
        emitFuel(sum, lblLimit);
        runFlushed = true;
      };

      const resSlot = block.result;
      const resConst = getConstVal(resSlot);
      if (steps.every(st => META_OPS.has(st.op) || isDeadInfallible(st)) && (resConst === 0 || resConst === 1)) {
        let sum = extraExitCost;
        for (const st of steps) sum += st.cost || 0;
        emitFuel(sum, lblLimit);
        if (resConst === 1) { if (fallthrough !== 'true') jmp(trueLbl); }
        else { if (fallthrough !== 'false') jmp(falseLbl); }
        return;
      }

      const emitJumpByCC = (tCC) => {
        if (fallthrough === 'true') jcc(INV_CC[tCC], falseLbl);
        else if (fallthrough === 'false') jcc(tCC, trueLbl);
        else { jcc(tCC, trueLbl); jmp(falseLbl); }
      };

      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        flushFrom(i);
        if (!isStepInfallible(s)) runFlushed = false;
        if (META_OPS.has(s.op) || isDeadInfallible(s)) continue;

        const r = resolve(s.out);
        const isLastResult = (resolve(resSlot) === r && findNextRealIdx(steps, i) === -1);
        if (isLastResult && (s.op === 'eq' || s.op === 'lt' || s.op === 'not')) {
          emitFuel(extraExitCost, lblLimit);
          if (s.op === 'not') {
            if (localPending && (localPending.op === 'eq' || localPending.op === 'lt')) {
              const f = localPending;
              localPending = null;
              const swapped = emitCmp(opOf(f.left), opOf(f.right));
              const innerTrue = f.op === 'eq' ? CC.e : (swapped ? CC.g : CC.l);
              emitJumpByCC(INV_CC[innerTrue]);
            } else {
              emitTestCond(opOf(s.left));
              emitJumpByCC(CC.e);
            }
          } else {
            const swapped = emitCmp(opOf(s.left), opOf(s.right));
            const tCC = s.op === 'eq' ? CC.e : (swapped ? CC.g : CC.l);
            emitJumpByCC(tCC);
          }
          return;
        }
        if (isLastResult && s.op === 'if' && isThreadableBoolIf(s)) {
          const altLbl = Symbol('tAlt');
          if (localPending && localPending.op === 'if') {
            const yesInner = Symbol('tYes');
            const cIf = localPending;
            localPending = null;
            emitBoolIfCond(cIf, yesInner, altLbl, isLoopBody);
            mark(yesInner);
          } else if (localPending) {
            const f = localPending;
            localPending = null;
            if (f.op === 'not') { emitTestCond(opOf(f.left)); jcc(CC.ne, altLbl); }
            else {
              const swapped = emitCmp(opOf(f.left), opOf(f.right));
              jcc(f.op === 'eq' ? CC.ne : (swapped ? CC.le : CC.ge), altLbl);
            }
          } else {
            emitTestCond(opOf(s.left));
            jcc(CC.e, altLbl);
          }
          eaxSlot = -1;
          emitBoolBranch(s.yes, trueLbl, falseLbl, extraExitCost, 'none', isLoopBody);
          mark(altLbl);
          eaxSlot = -1;
          emitBoolBranch(s.no, trueLbl, falseLbl, extraExitCost, fallthrough, isLoopBody);
          return;
        }
        if (s.op === 'eq' || s.op === 'lt' || s.op === 'not' || (s.op === 'if' && isThreadableBoolIf(s))) {
          const nextIdx = findNextRealIdx(steps, i);
          if (nextIdx !== -1 && resolve(steps[nextIdx].left) === r && uses.get(r) === 1) {
            if (steps[nextIdx].op === 'if' || (steps[nextIdx].op === 'not' && (s.op === 'eq' || s.op === 'lt'))) {
              localPending = s;
              continue;
            }
          }
        }
        emitSingleStep(s, null, isLoopBody);
      }

      emitFuel(extraExitCost, lblLimit);
      const c = getConstVal(resSlot);
      if (c === 1) { if (fallthrough !== 'true') jmp(trueLbl); }
      else if (c === 0) { if (fallthrough !== 'false') jmp(falseLbl); }
      else {
        emitTestCond(opOf(resSlot));
        emitJumpByCC(CC.ne);
      }
    }

    function emitBoolIfCond(condIf, trueLbl, falseLbl, isLoopBody) {
      const altLbl = Symbol('biAlt');
      const cf = fusedCondByIf.get(condIf);
      if (cf && cf.op === 'if') {
        const innerYes = Symbol('biYes');
        emitBoolIfCond(cf, innerYes, altLbl, isLoopBody);
        mark(innerYes);
      } else if (cf && fusedRemEq.has(cf)) {
        const rem = fusedRemEq.get(cf);
        loadEaxOp(opOf(rem.x));
        emit('2501000080');
        emit('83f801');
        jcc(CC.ne, altLbl);
      } else if (cf && cf.op === 'not') {
        emitTestCond(opOf(cf.left));
        jcc(CC.ne, altLbl);
      } else if (cf && (cf.op === 'eq' || cf.op === 'lt')) {
        const swapped = emitCmp(opOf(cf.left), opOf(cf.right));
        if (cf.op === 'eq') jcc(CC.ne, altLbl);
        else jcc(swapped ? CC.le : CC.ge, altLbl);
      } else {
        emitTestCond(opOf(condIf.left));
        jcc(CC.e, altLbl);
      }
      eaxSlot = -1;
      emitBoolBranch(condIf.yes, trueLbl, falseLbl, 0, 'none', isLoopBody);
      mark(altLbl);
      eaxSlot = -1;
      emitBoolBranch(condIf.no, trueLbl, falseLbl, 0, 'true', isLoopBody);
    }

    function emitSingleStep(s, pendingFusedRef, isLoopBody) {
      if (s.op === 'length') {
        emit('418b4504'); // exact assertReadOnlyR13 form
        emitStoreIfNeeded(s.out);
      } else if (s.op === 'byte') {
        const idxOp = opOf(s.right);
        loadEaxOp(idxOp);
        if (opts.lenAndBoundsOpt && s.inBounds) {
          // Provably 0 <= idx < len: skip BOTH checks!
        } else {
          if (!(opts.byteConstIdx && idxOp.kind === 'const' && idxOp.value >= 0) && !(opts.lenAndBoundsOpt && s.idxNonNeg)) {
            emit('85c0'); jcc(CC.s, lblBounds);
          }
          emit('413b4504'); jcc(CC.ge, lblBounds); // exact assertReadOnlyR13 form
        }
        emit('410fb6440508'); // exact assertReadOnlyR13 form
        emitStoreIfNeeded(s.out);
      } else if (s.op === 'rem_pow2') {
        loadEaxOp(opOf(s.x));
        emitRemPow2(s.k, s.xRange);
        emitStoreIfNeeded(s.out);
      } else if (s.op === 'not') {
        loadEaxOp(opOf(s.left));
        emit('83f001');
        emitStoreIfNeeded(s.out);
      } else if (s.op === 'eq' || s.op === 'lt') {
        if (pendingFusedRef && pendingFusedRef.val && pendingFusedRef.val.op === 'rem_pow2' && pendingFusedRef.val.k === 1 && s.op === 'eq') {
          loadEaxOp(opOf(pendingFusedRef.val.x));
          pendingFusedRef.val = null;
          emit('2501000080');
          emit('83f801');
          emit('0f94c00fb6c0');
        } else {
          const swapped = emitCmp(opOf(s.left), opOf(s.right));
          if (s.op === 'eq') emit('0f94c0');
          else emit(swapped ? '0f9fc0' : '0f9cc0');
          emit('0fb6c0');
        }
        emitStoreIfNeeded(s.out);
      } else if (s.op === 'div') {
        let a = opOf(s.left), b = opOf(s.right);
        if (opts.divMagic && b.kind === 'const' && b.value >= 1) {
          loadEaxOp(a);
          emitDivPosConst(b.value, s.lhsRange);
        } else {
          if (b.kind === 'eax') { movRegReg('ecx', 'eax'); b = { kind: 'reg', reg: 'ecx' }; }
          loadEaxOp(a);
          if (b.kind === 'const' && b.value !== 0 && b.value !== -1) {
            emit('b9'); word(b.value);
            emit('99f7f9');
          } else {
            if (b.kind !== 'reg' || b.reg !== 'ecx') loadEcxOp(b);
            const safe = Symbol('divSafe');
            emit('85c9'); jcc(CC.e, lblDivision);
            emit('83f9ff'); jcc(CC.ne, safe);
            emit('3d00000080'); jcc(CC.e, lblOverflow);
            mark(safe); emit('99f7f9');
          }
        }
        emitStoreIfNeeded(s.out);
      } else {
        // add / sub / mul
        let a = opOf(s.left), b = opOf(s.right);
        const infallible = (s.op === 'mul' && s.infallibleMul) || (opts.rangeOpt && s.noOverflow);
        if (opts.hotLoopRegs && infallible && s.op === 'add') {
          if (a.kind === 'reg' && b.kind === 'const') {
            leaRegRegImm('eax', a.reg, b.value);
            emitStoreIfNeeded(s.out);
            return;
          }
          if (b.kind === 'reg' && a.kind === 'const') {
            leaRegRegImm('eax', b.reg, a.value);
            emitStoreIfNeeded(s.out);
            return;
          }
          if (a.kind === 'reg' && b.kind === 'reg') {
            leaRegRegReg('eax', a.reg, b.reg);
            emitStoreIfNeeded(s.out);
            return;
          }
        }
        if ((s.op === 'add' || s.op === 'mul') && b.kind === 'eax' && a.kind !== 'eax') {
          const tmp = a; a = b; b = tmp;
        }
        if (b.kind === 'eax' && a.kind !== 'eax') {
          movRegReg('ecx', 'eax');
          loadEaxOp(a);
          aluRegReg(s.op, 'eax', 'ecx');
        } else {
          loadEaxOp(a);
          if (b.kind === 'const') aluRegImm(s.op, 'eax', b.value);
          else if (b.kind === 'reg') aluRegReg(s.op, 'eax', b.reg);
          else if (b.kind === 'mem') aluRegMem(s.op, 'eax', b.disp);
          else aluRegReg(s.op, 'eax', 'eax');
        }
        if (!infallible) jcc(CC.o, lblOverflow);
        emitStoreIfNeeded(s.out);
      }
    }

    function emitBlock(block, isLoopBody = false) {
      const steps = block.steps;
      const pendingFusedRef = { val: null };
      let runFlushed = false;

      function flushChargeFrom(i) {
        if (runFlushed) return;
        let sum = 0;
        for (let j = i; j < steps.length; j++) {
          const t = steps[j];
          sum += t.cost || 0;
          if (!isStepInfallible(t)) break;
        }
        emitFuel(sum, lblLimit);
        runFlushed = true;
      }

      for (let i = 0; i < steps.length; i++) {
        // Check for dense eq(x, c_i) value switch chain (Pass 6)
        if (opts.jumpTables && !runFlushed) {
          const sw = extractEqChainFromBlock(block, i, 0, false);
          if (sw) {
            emitJumpTableForValueChain(sw, isLoopBody);
            i = sw.outerEndIdx;
            runFlushed = false;
            pendingFusedRef.val = null;
            continue;
          }
        }

        const s = steps[i];
        flushChargeFrom(i);
        if (!isStepInfallible(s)) runFlushed = false;

        if (META_OPS.has(s.op) || isDeadInfallible(s)) continue;
        if (fusedSteps.has(s)) {
          pendingFusedRef.val = s;
          continue;
        }

        if (s.op === 'repeat') {
          const loop = Symbol('loop'), exit = Symbol('exit');
          const countOp = opOf(s.count);
          if (opts.repeatRegs) {
            loadRegOp('r15d', countOp);
            if (!(opts.lenAndBoundsOpt && s.noBadCount)) {
              emit('4181ff'); word(MAX_REPEAT); jcc(CC.a, lblBadCount);
            }
            loadRegOp('ebx', opOf(s.seed));
            emit('4531f6'); // xor r14d, r14d
            if (opts.alignLoop) alignCode(16);
            mark(loop);
            eaxSlot = -1;
            emit('4539fe'); // cmp r14d, r15d
            jcc(CC.ae, exit);
            if (s.inlinedCallee) {
              emitBlock(s.inlinedCallee.body, true);
              movRegReg('ebx', 'eax');
              emit('41ffc6'); // inc r14d
            } else {
              if (regArgsFrames.has(s.callee)) {
                movRegReg('esi', 'ebx');
                movRegReg('edx', 'r14d');
                call(s.callee);
                jcc(CC.b, lblFaultDone);
              } else {
                pushReg64('r14d');
                pushReg64('ebx');
                call(s.callee);
                jcc(CC.b, lblFaultDone);
                emit('4883c410');
              }
              movRegReg('ebx', 'eax');
              emit('41ffc6'); // inc r14d
            }
            jmp(loop);
            mark(exit);
            movRegReg('eax', 'ebx');
            emitStoreIfNeeded(s.out);
          } else {
            loadEcxOp(countOp);
            if (!(opts.lenAndBoundsOpt && s.noBadCount)) {
              emit('81f9'); word(MAX_REPEAT); jcc(CC.a, lblBadCount);
            }
            loadEaxOp(opOf(s.seed));
            emit('6a0050');
            if (opts.alignLoop) alignCode(16);
            mark(loop);
            eaxSlot = -1;
            loadEcxOp(opOf(s.count));
            emit('394c2408'); jcc(CC.ae, exit);
            if (regArgsFrames.has(s.callee)) {
              emit('8b3424');
              emit('8b542408');
            }
            call(s.callee); jcc(CC.b, lblFaultDone);
            emit('890424ff442408');
            jmp(loop);
            mark(exit);
            emit('584883c408');
            emitStoreIfNeeded(s.out);
          }
        } else if (s.op === 'call') {
          if (regArgsFrames.has(s.callee)) {
            const stackSlots = emitRegCallArgs(s.args);
            call(s.callee);
            jcc(CC.b, lblFaultDone);
            if (stackSlots) {
              const pop = 8 * stackSlots;
              if (pop <= 127) { emit('4883c4'); raw(pop); }
              else { emit('4881c4'); word(pop); }
            }
          } else {
            const n = s.args.length;
            if (n % 2) emit('6a00');
            for (let k = n - 1; k >= 0; k--) {
              const arg = opOf(s.args[k]);
              if (arg.kind === 'eax') emit('50');
              else if (arg.kind === 'reg') pushReg64(arg.reg);
              else if (arg.kind === 'const') {
                if (isImm8(arg.value)) { emit('6a'); raw(arg.value & 255); }
                else { emit('68'); word(arg.value); }
              } else { loadEaxOp(arg); eaxSlot = resolve(s.args[k]); emit('50'); }
            }
            call(s.callee);
            jcc(CC.b, lblFaultDone);
            if (n) {
              const pop = 8 * (n + (n % 2));
              if (pop <= 127) { emit('4883c4'); raw(pop); }
              else { emit('4881c4'); word(pop); }
            }
          }
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'if') {
          const alt = Symbol('alt'), end = Symbol('end');
          if (pendingFusedRef.val) {
            const f = pendingFusedRef.val;
            pendingFusedRef.val = null;
            if (threadedIfConds.get(s) === f) {
              const yesLbl = Symbol('tYes');
              emitBoolIfCond(f, yesLbl, alt, isLoopBody);
              mark(yesLbl);
            } else if (fusedRemEq.has(f)) {
              const rem = fusedRemEq.get(f);
              loadEaxOp(opOf(rem.x));
              emit('2501000080');
              emit('83f801');
              jcc(CC.ne, alt);
            } else if (f.op === 'not') {
              emitTestCond(opOf(f.left));
              jcc(CC.ne, alt);
            } else {
              const swapped = emitCmp(opOf(f.left), opOf(f.right));
              if (f.op === 'eq') jcc(CC.ne, alt);
              else jcc(swapped ? CC.le : CC.ge, alt);
            }
          } else {
            emitTestCond(opOf(s.left));
            jcc(CC.e, alt);
          }
          eaxSlot = -1;
          emitBlock(s.yes, isLoopBody);
          jmp(end);
          mark(alt);
          eaxSlot = -1;
          emitBlock(s.no, isLoopBody);
          mark(end);
          eaxSlot = -1;
          emitStoreIfNeeded(s.out);
        } else {
          emitSingleStep(s, pendingFusedRef, isLoopBody);
        }
      }
      loadEaxOp(opOf(block.result));
      eaxSlot = block.result < 0 ? -1 : resolve(block.result);
    }

    if (isInlinedEntry) {
      // Entry prologue already executed (push rbp; mov rbp, rsp; sub rsp, trampSize; saves; mov r13, rsi; cmp edi, MAX_FUEL)
      for (const pm of prologueMoves) {
        if (pm.dst) movRegReg(pm.dst, pm.src);
        else movMemReg(pm.disp, pm.src);
      }
      emitBlock(frame.body);
      emit('4898'); // cdqe
      return { fsize, usedCallee };
    }

    mark(id);
    if (fsize === 0) emit('554889e5');
    else { emit('554889e54881ec'); word(fsize); }
    for (const r of usedCallee) movQwordMemReg(saveOff[r], r);
    for (const pm of prologueMoves) {
      if (pm.dst) movRegReg(pm.dst, pm.src);
      else movMemReg(pm.disp, pm.src);
    }
    emitBlock(frame.body);
    for (let k = usedCallee.length - 1; k >= 0; k--) {
      movRegQwordMem(usedCallee[k], saveOff[usedCallee[k]]);
    }
    emit('f8c9c3'); // clc; leave; ret
    return { fsize, usedCallee };
  }

  // Clean stack-frame emitter for flat-struct SROA frames (returnArity > 1 or multi-field if/call/repeat).
  // Preserves exact fuel, read-only r13, 16-byte stack alignment, and interoperates with regArgsFrames callees.
  function encodeMultiFrame(id, frame) {
    function access(opcode, modrm8, slot) {
      if (!Number.isInteger(slot) || slot < 0 || slot >= limits.maxSlots) {
        throw Error('Bad module bytes slot: ' + slot);
      }
      const disp = -4 * (slot + 1);
      emit(opcode);
      if (disp >= -128) {
        raw(modrm8, disp & 255);
      } else {
        raw(modrm8 + 0x40);
        word(disp);
      }
    }
    const loadEax = slot => access('8b', 0x45, slot);
    const loadEcx = slot => access('8b', 0x4d, slot);
    const storeEax = slot => access('89', 0x45, slot);
    const popArgReg = i => {
      if (i === 0) emit('5e');
      else if (i === 1) emit('5a');
      else if (i === 2) emit('4158');
      else if (i === 3) emit('4159');
      else if (i === 4) emit('415a');
    };

    function mBlock({ steps, result, results }, storeOuts = null, numParams = 0) {
      for (const s of steps) {
        if (s.cost) {
          if (s.cost <= 127) { emit('83ef'); raw(s.cost); }
          else { emit('81ef'); word(s.cost); }
          jcc(CC.b, 'limit');
        }
        if (s.op === 'charge') continue;
        if (s.op === 'const') { emit('b8'); word(s.value); }
        else if (s.op === 'input') { emit('b800000000'); }
        else if (s.op === 'length') { emit('418b4504'); }
        else if (s.op === 'byte') {
          loadEax(s.right);
          emit('85c0'); jcc(CC.s, 'bounds');
          emit('413b4504'); jcc(CC.ge, 'bounds');
          emit('410fb6440508');
        } else if (s.op === 'param') {
          const disp = 16 + 8 * s.param;
          if (disp <= 127) { emit('8b45'); raw(disp); }
          else { emit('8b85'); word(disp); }
        } else if (s.op === 'repeat' && s.outs) {
          const loop = Symbol('mloop'), exit = Symbol('mexit');
          const k = s.outs.length;
          const bufBytes = Math.ceil((k * 4) / 16) * 16;
          const argsBytes = Math.ceil((k + 2) / 2) * 16;
          const total = bufBytes + argsBytes;
          loadEcx(s.count);
          emit('81f9'); word(MAX_REPEAT); jcc(CC.a, 'badCount');
          emit('4881ec'); word(total);
          emit('4c8d9c24'); word(argsBytes);
          emit('4c899c24'); word(8 * (k + 1));
          for (let j = 0; j < k; j++) {
            loadEax(s.seeds[j]);
            emit('48898424'); word(8 * j);
          }
          emit('48c78424'); word(8 * k); word(0);
          mark(loop);
          loadEcx(s.count);
          emit('398c24'); word(8 * k); jcc(CC.ae, exit);
          call(s.callee); jcc(CC.b, 'fault_done');
          for (let j = 0; j < k; j++) {
            emit('8b8424'); word(argsBytes + 4 * j);
            emit('898424'); word(8 * j);
          }
          emit('ff8424'); word(8 * k);
          jmp(loop);
          mark(exit);
          for (let j = 0; j < k; j++) {
            emit('8b8424'); word(8 * j);
            storeEax(s.outs[j]);
          }
          emit('4881c4'); word(total);
          continue;
        } else if (s.op === 'repeat') {
          const loop = Symbol('mloop'), exit = Symbol('mexit');
          loadEcx(s.count);
          emit('81f9'); word(MAX_REPEAT); jcc(CC.a, 'badCount');
          loadEax(s.seed);
          emit('6a0050');
          mark(loop);
          loadEcx(s.count);
          emit('394c2408'); jcc(CC.ae, exit);
          if (regArgsFrames.has(s.callee)) {
            emit('8b3424');   // mov esi, [rsp]
            emit('8b542408'); // mov edx, [rsp+8]
          }
          call(s.callee); jcc(CC.b, 'fault_done');
          emit('890424ff442408');
          jmp(loop);
          mark(exit);
          emit('584883c408');
        } else if (s.op === 'call' && s.outs) {
          const k = s.outs.length;
          const n = s.args.length;
          const bufBytes = Math.ceil((k * 4) / 16) * 16;
          emit('4883ec'); raw(bufBytes);
          emit('4989e3');
          const pad = (n + 1) % 2;
          if (pad) emit('6a00');
          emit('4153');
          for (let i = n - 1; i >= 0; i--) { loadEax(s.args[i]); emit('50'); }
          call(s.callee); jcc(CC.b, 'fault_done');
          const pop = 8 * (n + 1 + pad);
          if (pop <= 127) { emit('4883c4'); raw(pop); }
          else { emit('4881c4'); word(pop); }
          for (let j = 0; j < k; j++) {
            emit('8b4424'); raw(4 * j);
            storeEax(s.outs[j]);
          }
          emit('4883c4'); raw(bufBytes);
          continue;
        } else if (s.op === 'call') {
          const n = s.args.length;
          if (regArgsFrames.has(s.callee)) {
            const regCount = Math.min(n, ARG_REGS.length);
            const stackArgs = n - regCount;
            const pad = stackArgs % 2;
            if (pad) emit('6a00');
            for (let i = n - 1; i >= regCount; i--) { loadEax(s.args[i]); emit('50'); }
            for (let i = regCount - 1; i >= 0; i--) { loadEax(s.args[i]); emit('50'); }
            for (let i = 0; i < regCount; i++) popArgReg(i);
            call(s.callee); jcc(CC.b, 'fault_done');
            const pop = 8 * (stackArgs + pad);
            if (pop) {
              if (pop <= 127) { emit('4883c4'); raw(pop); }
              else { emit('4881c4'); word(pop); }
            }
          } else {
            if (n % 2) emit('6a00');
            for (let i = n - 1; i >= 0; i--) { loadEax(s.args[i]); emit('50'); }
            call(s.callee); jcc(CC.b, 'fault_done');
            if (n) {
              const pop = 8 * (n + (n % 2));
              if (pop <= 127) { emit('4883c4'); raw(pop); }
              else { emit('4881c4'); word(pop); }
            }
          }
        } else if (s.op === 'if' && s.outs) {
          const alt = Symbol('malt'), end = Symbol('mend');
          loadEax(s.left);
          emit('85c0'); jcc(CC.e, alt);
          mBlock(s.yes, s.outs); jmp(end);
          mark(alt); mBlock(s.no, s.outs); mark(end);
          continue;
        } else {
          loadEax(s.left);
          if (s.op === 'if') {
            const alt = Symbol('malt'), end = Symbol('mend');
            emit('85c0'); jcc(CC.e, alt);
            mBlock(s.yes); jmp(end);
            mark(alt); mBlock(s.no); mark(end);
          } else if (s.op === 'not') {
            emit('83f001');
          } else if (s.op !== 'copy') {
            loadEcx(s.right);
            if (s.op === 'div') {
              const safe = Symbol('msafe');
              emit('85c9'); jcc(CC.e, 'division');
              emit('83f9ff'); jcc(CC.ne, safe);
              emit('3d00000080'); jcc(CC.e, 'overflow');
              mark(safe); emit('99f7f9');
            } else if (s.op === 'lt' || s.op === 'eq') {
              emit('39c8');
              emit(s.op === 'lt' ? '0f9cc0' : '0f94c0');
              emit('0fb6c0');
            } else {
              emit({ add: '01c8', sub: '29c8', mul: '0fafc1' }[s.op]);
              jcc(CC.o, 'overflow');
            }
          }
        }
        storeEax(s.out);
      }
      if (storeOuts === null) {
        loadEax(result);
      } else if (Array.isArray(storeOuts)) {
        for (let j = 0; j < storeOuts.length; j++) {
          loadEax(results[j]);
          storeEax(storeOuts[j]);
        }
      } else if (storeOuts === 'sret') {
        const disp = 16 + 8 * numParams;
        if (disp <= 127) { emit('4c8b5d'); raw(disp); }
        else { emit('4c8b9d'); word(disp); }
        for (let j = 0; j < results.length; j++) {
          loadEax(results[j]);
          emit('418943'); raw(4 * j);
        }
      }
    }

    const fsize = frameSizeFor(frame.slots.length);
    const isMultiRet = (frame.returnArity || 1) > 1;
    mark(id);
    emit('554889e54881ec'); word(fsize);
    mBlock(frame.body, isMultiRet ? 'sret' : null, frame.params.length);
    emit('f8c9c3');
    return { fsize, usedCallee: [] };
  }

  // Determine extraCallee needed by non-entry frames AND entry frame.
  if (opts.inlineEntryFrame) {
    // Pass 1: encode non-entry reachable frames first so moduleUsedCallee reflects them.
    for (let id = 0; id < frames.length; id++) {
      if (id === entryId || !reachable.has(id)) continue;
      if (isMultiFrame[id]) encodeMultiFrame(id, frames[id]);
      else encodeFrame(id, frames[id], false);
    }
    const helperItems = asm.snapshot();

    // Check if entry frame itself uses repeatRegs (ebx, r14d, r15d) so we save them once!
    let entryHasRepeat = false;
    (function scanEntry(b) {
      for (const s of b.steps) {
        if (s.op === 'repeat') entryHasRepeat = true;
        else if (s.op === 'if') { scanEntry(s.yes); scanEntry(s.no); }
      }
    })(frames[entryId].body);
    if (opts.repeatRegs && entryHasRepeat) {
      moduleUsedCallee.add('ebx');
      moduleUsedCallee.add('r14d');
      moduleUsedCallee.add('r15d');
    }
    const extraCallee = opts.minimalTrampolineSaves
      ? CALLEE_REGS.filter(r => moduleUsedCallee.has(r))
      : [...CALLEE_REGS];

    // Encode inlined entry body into a temporary snapshot so we know exact entry fsize!
    const entryMeta = encodeFrame(entryId, frames[entryId], true, extraCallee);
    const entryItems = asm.snapshot();

    // Emit unified runelle_bytes prologue!
    const trampSize = Math.max(Math.ceil(((1 + extraCallee.length) * 8) / 16) * 16, entryMeta.fsize);
    if (trampSize <= 127) { emit('554889e54883ec'); raw(trampSize); }
    else { emit('554889e54881ec'); word(trampSize); }
    emit('4c896df8'); // mov QWORD PTR [rbp-0x8], r13  (exact assertReadOnlyR13 form!)
    const trampOff = {};
    for (let k = 0; k < extraCallee.length; k++) {
      const r = extraCallee[k];
      trampOff[r] = -8 * (k + 2);
      movQwordMemReg(trampOff[r], r);
    }
    emit('4989f5'); // mov r13, rsi  (exact assertReadOnlyR13 form!)
    emit('81ff'); word(MAX_FUEL); jcc(CC.a, 'entry_limit');

    asm.appendItems(entryItems);

    mark('outer_done');
    emit('89fa'); // mov edx, edi
    for (let k = extraCallee.length - 1; k >= 0; k--) {
      movRegQwordMem(extraCallee[k], trampOff[extraCallee[k]]);
    }
    emit('4c8b6df8'); // mov r13, QWORD PTR [rbp-0x8]  (exact assertReadOnlyR13 form!)
    emit('c9c3');     // leave; ret

    // Emit only referenced entry fault stubs (keeps entry compact & jb rel8!).
    const entryRefs = new Set();
    for (const it of entryItems) {
      if (it.k === 'jmp' || it.k === 'jcc') entryRefs.add(it.t);
    }
    if (entryRefs.has('entry_overflow')) { mark('entry_overflow'); emit('b800000080'); jmp('outer_done'); }
    if (entryRefs.has('entry_division')) { mark('entry_division'); emit('b801000080'); jmp('outer_done'); }
    if (entryRefs.has('entry_bounds'))   { mark('entry_bounds');   emit('b803000080'); jmp('outer_done'); }
    mark('entry_limit'); emit('31ff');
    if (entryRefs.has('entry_badCount')) mark('entry_badCount');
    emit('b802000080'); jmp('outer_done');

    // Only emit helper fault stubs + helper frames if there are non-entry reachable frames!
    if (helperItems.length > 0) {
      mark('overflow'); emit('b800000080'); jmp('fault_done');
      mark('division'); emit('b801000080'); jmp('fault_done');
      mark('bounds');   emit('b803000080'); jmp('fault_done');
      mark('limit');    emit('31ff');
      mark('badCount'); emit('b802000080');
      mark('fault_done'); emit('f9c9c3');
      asm.appendItems(helperItems);
    }
  } else {
    // v2-style trampoline (used for ablation of inlineEntryFrame: false)
    for (let id = 0; id < frames.length; id++) {
      if (!reachable.has(id)) continue;
      if (isMultiFrame[id]) encodeMultiFrame(id, frames[id]);
      else encodeFrame(id, frames[id], false);
    }
    const frameItems = asm.snapshot();
    const extraCallee = opts.minimalTrampolineSaves
      ? CALLEE_REGS.filter(r => moduleUsedCallee.has(r))
      : [...CALLEE_REGS];
    const trampSize = Math.ceil(((1 + extraCallee.length) * 8) / 16) * 16;
    if (trampSize <= 127) { emit('554889e54883ec'); raw(trampSize); }
    else { emit('554889e54881ec'); word(trampSize); }
    emit('4c896df8'); // mov [rbp-8], r13
    const trampOff = {};
    for (let k = 0; k < extraCallee.length; k++) {
      const r = extraCallee[k];
      trampOff[r] = -8 * (k + 2);
      movQwordMemReg(trampOff[r], r);
    }
    emit('4989f5'); // mov r13, rsi
    emit('81ff'); word(MAX_FUEL); jcc(CC.a, 'outer_limit');
    call(entryId);
    jcc(CC.b, 'outer_done');
    emit('4898'); jmp('outer_done');
    mark('outer_limit'); emit('31ff'); emit('b802000080');
    mark('outer_done');
    emit('89fa');
    for (let k = extraCallee.length - 1; k >= 0; k--) {
      movRegQwordMem(extraCallee[k], trampOff[extraCallee[k]]);
    }
    emit('4c8b6df8'); // mov r13, [rbp-8]
    emit('c9c3');

    mark('overflow'); emit('b800000080'); jmp('fault_done');
    mark('division'); emit('b801000080'); jmp('fault_done');
    mark('bounds');   emit('b803000080'); jmp('fault_done');
    mark('limit');    emit('31ff');
    mark('badCount'); emit('b802000080');
    mark('fault_done'); emit('f9c9c3');

    asm.appendItems(frameItems);
  }

  const { text, codeEnd } = asm.finalize();
  if (!text.length || text.length > maxText) throw Error('Invalid module bytes text size: ' + text.length);
  return { type: frames[entryId].type, text, codeEnd };
}

function compileLinuxModuleBytesOptV3(entry, libs, target, opts = {}) {
  if (target !== 'linux-x64' || (arguments.length !== 3 && arguments.length !== 4)) {
    throw Error('Unsupported module bytes target or options');
  }
  const profileOpt = opts.profile !== undefined ? { profile: opts.profile } : undefined;
  const limits = resolveLimits(profileOpt);
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;
  const plan = lowerModuleBytes(entry, libs, profileOpt);
  const { type, text, codeEnd } = encodeLinuxX64OptV3(plan.frames, opts);
  return { type, text, codeEnd, object: packElf(text, maxText), plan };
}

module.exports = { DEFAULT_OPTS, magicSigned32, encodeLinuxX64OptV3, compileLinuxModuleBytesOptV3 };
