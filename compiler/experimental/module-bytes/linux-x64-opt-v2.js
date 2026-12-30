'use strict';

// Opt-in verified v2 optimizing Linux x64 ELF64 emitter for the module-bytes profile.
// Preserves exact Runelle semantics: signed i32 overflow (2147483648), division by
// zero (2147483649), fuel limit (2147483650), bounds (2147483651), exact remaining
// fuel on every fault, deterministic output, fault ordering, and strict read-only
// r13 invariant verified by assertReadOnlyR13.
//
// Each optimization pass is independently toggleable via `opts` so passes can be
// ablated, measured honestly, and rejected individually if they regress.
const { MAX_FUEL, MAX_REPEAT } = require('../../../ir/schema');
const { LIMITS, lowerModuleBytes } = require('./plan');
const { packElf } = require('./linux-x64');

const DEFAULT_OPTS = Object.freeze({
  inline: true,                 // Exact fuel-preserving inlining of small/leaf pure callees
  inlineMaxReal: 64,            // Max real (non-meta) ops for callee inlining (sweet spot before bloat)
  inlineSingleCaller: true,     // Inline non-repeat callees with exactly 1 call site (zero dup)
  inlineRepeat: true,           // Inline repeat callee directly into the repeat loop body
  inlineDepthLimit: 6,          // Max transitive inline depth
  inlineMaxFrameSteps: 6144,    // Cap expanded steps per frame (stay safely under 64KB MAX_TEXT)
  divMagic: true,               // Exact signed truncating const-divisor strength reduction (no idiv)
  remPattern: true,             // Exact signed truncating sub(x, mul(div(x, 2^k), 2^k)) & eq(..., 1)
  constFold: true,              // Exact constant folding & identities (+0, -0, *1, *0, /1, dead if)
  rangeOpt: true,               // Sound 32-bit interval analysis (skip proven-safe jo & sign fixups)
  regArgs: true,                // Private register calling convention (esi, edx, r8d, r9d, r10d)
  callerRegAlloc: true,         // Zero-save caller-saved regs in call-free frames
  regAlloc: false,              // Callee-saved regAlloc (off by default: regressed in ablation)
  repeatRegs: true,             // Keep repeat count/index/accumulator in r15d/r14d/ebx
  fuelCoalesceConstDiv: true,   // Treat provably non-trapping const div (!=0,-1) & rem as infallible
  byteConstIdx: true,           // Skip negative check when byte index is a non-negative constant
  peepholeTestZero: true,       // Use `test r, r` instead of `cmp r, 0`
  deadFrameElim: true,          // Skip emitting frames unreachable from entry after inlining
  minimalTrampolineSaves: true, // Save/restore only used callee-saved regs (+ always r13)
  shortBranches: false,         // Experimental: rel8 short jumps (off unless measured win)
  framelessLeaf: false,         // Experimental: omit rbp frame setup on zero-spill leaves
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
const CALLER_POOL = ['esi', 'edx', 'r8d', 'r9d', 'r10d']; // safe in call-free frames (no idiv clobbering edx)

const isPow2 = n => n > 0 && (n & (n - 1)) === 0;
const ctz32 = n => {
  let k = 0;
  let v = n;
  while ((v & 1) === 0) { v >>>= 1; k++; }
  return k;
};

// Hacker's Delight (2nd ed.) Figure 10-1: exact signed 32-bit truncating magic
// multiplier for positive non-power-of-2 divisors d >= 3.
function magicSigned32(d) {
  const two31 = 1n << 31n;
  const ad = BigInt(d);
  const t = two31;
  const anc = t - 1n - (t % ad);
  let p = 31n;
  let q1 = two31 / anc;
  let r1 = two31 - q1 * anc;
  let q2 = two31 / ad;
  let r2 = two31 - q2 * ad;
  let delta;
  do {
    p += 1n;
    q1 *= 2n; r1 *= 2n;
    if (r1 >= anc) { q1 += 1n; r1 -= anc; }
    q2 *= 2n; r2 *= 2n;
    if (r2 >= ad) { q2 += 1n; r2 -= ad; }
    delta = ad - r2;
  } while (q1 < delta || (q1 === delta && r1 === 0n));
  const unsignedM = Number(q2 + 1n); // fits in uint32 (1..2^32-1)
  const s = Number(p - 32n);          // 0..31
  const fitsSigned32 = unsignedM <= 0x7fffffff;
  return { unsignedM, s, fitsSigned32 };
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

// ============================================================================
// Pass A: Exact fuel-preserving inlining (operates on plan frames DAG)
// ============================================================================
function inlineFrames(origFrames, opts) {
  if (!opts.inline && !opts.inlineRepeat) return origFrames.map(f => cloneFrame(f));

  const outFrames = [];
  const origStats = origFrames.map(f => countBlockStats(f.body));

  function cloneBlockWithMap(block, slotMap, newSlots) {
    const steps = [];
    for (const s of block.steps) {
      if (s.op === 'charge') {
        steps.push({ op: 'charge', cost: s.cost });
        continue;
      }
      if (s.op === 'param') {
        if (s.cost > 0) steps.push({ op: 'charge', cost: s.cost });
        slotMap.set(s.out, slotMap.get(s.out)); // already mapped by caller
        continue;
      }
      const ns = { op: s.op, cost: s.cost };
      if (s.op === 'const') ns.value = s.value;
      else if (s.op === 'input') { /* no inputs */ }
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

  function mapSlot(id, slotMap) {
    if (!slotMap.has(id)) throw Error('Inline slot map missing slot ' + id);
    return slotMap.get(id);
  }

  function buildParamMap(calleeFrame, argSlots) {
    const pm = new Map();
    function findParams(b) {
      for (const s of b.steps) {
        if (s.op === 'param') pm.set(s.out, argSlots[s.param]);
        else if (s.op === 'if') { findParams(s.yes); findParams(s.no); }
      }
    }
    findParams(calleeFrame.body);
    return pm;
  }

  // Count call sites per callee across original module DAG.
  const callSites = new Array(origFrames.length).fill(0);
  for (const f of origFrames) {
    (function countSites(b) {
      for (const s of b.steps) {
        if (s.op === 'call') callSites[s.callee]++;
        else if (s.op === 'repeat') callSites[s.callee] += 2; // never treat repeat callee as single-call
        else if (s.op === 'if') { countSites(s.yes); countSites(s.no); }
      }
    })(f.body);
  }

  function shouldInlineCall(calleeId, callerStepsCount, depth) {
    if (!opts.inline) return false;
    const cf = outFrames[calleeId];
    const st = countBlockStats(cf.body);
    if (st.hasRepeat) return false;
    // Always inline zero-real-op helpers (e.g. init_state returning const)
    if (st.real === 0) return true;
    // Single-caller inlining produces zero duplication and shrinks total .text via dead-frame elim.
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
          if (opts.inlineRepeat) {
            const cf = outFrames[s.callee];
            const st = countBlockStats(cf.body);
            if (!st.hasRepeat && st.total <= opts.inlineMaxFrameSteps) {
              // Special sentinel slots for repeat accumulator (-100) and loop index (-101).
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

function cloneFrame(f) {
  function cb(b) {
    return {
      steps: b.steps.map(s => s.op === 'if' ? { ...s, yes: cb(s.yes), no: cb(s.no) } : { ...s, ...(s.args ? { args: [...s.args] } : {}) }),
      result: b.result,
    };
  }
  return { params: [...f.params], type: f.type, slots: f.slots.map(x => ({ ...x })), body: cb(f.body) };
}

// ============================================================================
// Pass B: Exact constant folding & algebraic identities (fuel-preserving!)
// ============================================================================
function foldFrame(frame, opts) {
  if (!opts.constFold) return;
  const consts = new Map();   // slot -> int32
  const aliases = new Map();  // slot -> canonical slot
  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const getConst = s => {
    const r = resolve(s);
    return consts.has(r) ? consts.get(r) : null;
  };

  function foldBlock(block) {
    const out = [];
    for (const s of block.steps) {
      if (s.op === 'charge') {
        if (s.cost > 0) out.push(s);
        continue;
      }
      if (s.op === 'const') {
        consts.set(s.out, s.value | 0);
        out.push(s);
        continue;
      }
      if (s.op === 'copy') {
        aliases.set(s.out, resolve(s.left));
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
        const lc = getConst(s.left);
        const rc = getConst(s.right);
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
        // Safe exact identities (preserve fuel cost!).
        if (s.op === 'add' && rc === 0) {
          aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'add' && lc === 0) {
          aliases.set(s.out, resolve(s.right));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.right, out: s.out });
          continue;
        }
        if (s.op === 'sub' && rc === 0) {
          aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'mul' && rc === 1) {
          aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'mul' && lc === 1) {
          aliases.set(s.out, resolve(s.right));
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
          aliases.set(s.out, resolve(s.left));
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
          aliases.set(s.out, resolve(taken.result));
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
//   rem(x, d) = sub(x, mul(div(x, d), d))  for constant d = 2^k (1<=k<=30)
//   and eq(rem(x, 2), 1) -> ((x & 0x80000001) == 1)
// ============================================================================
function rewriteRemPatterns(frame, opts) {
  if (!opts.remPattern) return;
  const consts = new Map();
  const aliases = new Map();
  const defStep = new Map();
  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const getConst = s => {
    const r = resolve(s);
    return consts.has(r) ? consts.get(r) : null;
  };
  function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'const') consts.set(s.out, s.value | 0);
      else if (s.op === 'copy') aliases.set(s.out, resolve(s.left));
      else if (s.op === 'if') { collect(s.yes); collect(s.no); }
      else if (s.op === 'repeat' && s.inlinedCallee) collect(s.inlinedCallee.body);
      if (s.out !== undefined) defStep.set(s.out, s);
    }
  }
  collect(frame.body);

  // Also count canonical uses so we only fold single-use div/mul into rem (avoiding dead/dup work).
  const uses = new Map();
  const addUse = s => { const r = resolve(s); uses.set(r, (uses.get(r) || 0) + 1); };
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
  const remReplacements = new Map(); // sub step -> { op: 'rem_pow2', x, d, k, cost }
  const mulSafeSteps = new Set();    // mul(div(x, d), d) with |d| >= 2 (provably cannot overflow!)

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
      if (remReplacements.has(s)) {
        out.push(remReplacements.get(s));
        continue;
      }
      if (s.op === 'if') {
        out.push({ ...s, yes: apply(s.yes), no: apply(s.no) });
        continue;
      }
      if (s.op === 'repeat' && s.inlinedCallee) {
        out.push({ ...s, inlinedCallee: { ...s.inlinedCallee, body: apply(s.inlinedCallee.body) } });
        continue;
      }
      if (mulSafeSteps.has(s)) {
        out.push({ ...s, infallibleMul: true });
        continue;
      }
      out.push(s);
    }
    return { steps: out, result: b.result };
  }
  frame.body = apply(frame.body);
}

// ============================================================================
// Pass D: Sound 32-bit interval analysis (proves noOverflow & nonNeg ranges)
//   - const c: [c, c]
//   - length(): [0, 256] (validated at boundary by frame v1 check)
//   - byte(): [0, 255]
//   - eq, lt, not: [0, 1]
//   - if lt(x, 0): refines x >= 0 on the else arm; if lt(0, x) refines x >= 1 on yes arm
//   - add/sub/mul: marks s.noOverflow = true when interval fits strictly in int32
// ============================================================================
const I32_MIN = -2147483648;
const I32_MAX = 2147483647;
const TOP_RANGE = [I32_MIN, I32_MAX];
const clampRange = (lo, hi) => [Math.max(I32_MIN, lo), Math.min(I32_MAX, hi)];
const joinRange = (a, b) => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];

function analyzeRanges(frame, opts) {
  if (!opts.rangeOpt) return;
  const aliases = new Map();
  const defStep = new Map();
  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'copy') aliases.set(s.out, resolve(s.left));
      else if (s.op === 'if') { collect(s.yes); collect(s.no); }
      else if (s.op === 'repeat' && s.inlinedCallee) collect(s.inlinedCallee.body);
      if (s.out !== undefined) defStep.set(s.out, s);
    }
  }
  collect(frame.body);

  function getR(env, slot) {
    if (slot < 0) return env.get(slot) || TOP_RANGE;
    const r = resolve(slot);
    return env.get(r) || TOP_RANGE;
  }

  function walk(block, outerEnv) {
    const env = new Map(outerEnv);
    for (const s of block.steps) {
      if (s.op === 'charge') continue;
      if (s.op === 'const') env.set(s.out, [s.value | 0, s.value | 0]);
      else if (s.op === 'length') env.set(s.out, [0, 256]);
      else if (s.op === 'byte') env.set(s.out, [0, 255]);
      else if (s.op === 'eq' || s.op === 'lt' || s.op === 'not') env.set(s.out, [0, 1]);
      else if (s.op === 'copy') env.set(resolve(s.out), getR(env, s.left));
      else if (s.op === 'param' || s.op === 'input' || s.op === 'call') {
        env.set(s.out, TOP_RANGE);
      } else if (s.op === 'rem_pow2') {
        const xr = getR(env, s.x);
        const m = (1 << s.k) - 1;
        env.set(s.out, xr[0] >= 0 ? [0, Math.min(m, xr[1])] : [-m, m]);
      } else if (s.op === 'add') {
        const a = getR(env, s.left), b = getR(env, s.right);
        const lo = a[0] + b[0], hi = a[1] + b[1];
        if (lo >= I32_MIN && hi <= I32_MAX) {
          s.noOverflow = true;
          env.set(s.out, [lo, hi]);
        } else {
          env.set(s.out, TOP_RANGE);
        }
      } else if (s.op === 'sub') {
        const a = getR(env, s.left), b = getR(env, s.right);
        const lo = a[0] - b[1], hi = a[1] - b[0];
        if (lo >= I32_MIN && hi <= I32_MAX) {
          s.noOverflow = true;
          env.set(s.out, [lo, hi]);
        } else {
          env.set(s.out, TOP_RANGE);
        }
      } else if (s.op === 'mul') {
        const a = getR(env, s.left), b = getR(env, s.right);
        const p1 = a[0] * b[0], p2 = a[0] * b[1], p3 = a[1] * b[0], p4 = a[1] * b[1];
        const lo = Math.min(p1, p2, p3, p4), hi = Math.max(p1, p2, p3, p4);
        if (lo >= I32_MIN && hi <= I32_MAX) {
          s.noOverflow = true;
          env.set(s.out, [lo, hi]);
        } else if (s.infallibleMul) {
          env.set(s.out, clampRange(lo, hi));
        } else {
          env.set(s.out, TOP_RANGE);
        }
      } else if (s.op === 'div') {
        const a = getR(env, s.left), b = getR(env, s.right);
        s.lhsRange = a;
        if (b[0] === b[1] && b[0] > 0) {
          const d = b[0];
          env.set(s.out, [Math.trunc(a[0] / d), Math.trunc(a[1] / d)]);
        } else {
          env.set(s.out, TOP_RANGE);
        }
      } else if (s.op === 'if') {
        const yesEnv = new Map(env);
        const noEnv = new Map(env);
        const condDef = defStep.get(resolve(s.left));
        if (condDef && condDef.op === 'lt') {
          const lSlot = resolve(condDef.left);
          const rSlot = resolve(condDef.right);
          const lr = getR(env, lSlot);
          const rr = getR(env, rSlot);
          // On yes arm: l < r => l <= r.hi - 1, r >= l.lo + 1
          if (rr[1] < I32_MAX) yesEnv.set(lSlot, clampRange(lr[0], Math.min(lr[1], rr[1] - 1)));
          if (lr[0] > I32_MIN) yesEnv.set(rSlot, clampRange(Math.max(rr[0], lr[0] + 1), rr[1]));
          // On no arm: l >= r => l >= r.lo, r <= l.hi
          noEnv.set(lSlot, clampRange(Math.max(lr[0], rr[0]), lr[1]));
          noEnv.set(rSlot, clampRange(rr[0], Math.min(rr[1], lr[1])));
        }
        const yr = walk(s.yes, yesEnv);
        const nr = walk(s.no, noEnv);
        env.set(s.out, joinRange(yr, nr));
      } else if (s.op === 'repeat') {
        if (s.inlinedCallee) {
          const loopEnv = new Map(env);
          loopEnv.set(-101, [0, MAX_REPEAT - 1]); // loop index i is always in [0, MAX_REPEAT-1]
          walk(s.inlinedCallee.body, loopEnv);
        }
        env.set(s.out, TOP_RANGE);
      }
    }
    return getR(env, block.result);
  }
  walk(frame.body, new Map());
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
// x86-64 Encoder with configurable passes
// ============================================================================
function encodeLinuxX64OptV2(origFrames, userOpts = {}) {
  const opts = { ...DEFAULT_OPTS, ...userOpts };
  const frames = inlineFrames(origFrames, opts);
  for (const f of frames) {
    foldFrame(f, opts);
    rewriteRemPatterns(f, opts);
    analyzeRanges(f, opts);
  }
  const entryId = frames.length - 1;
  const reachable = opts.deadFrameElim ? findReachableFrames(frames, entryId, opts) : new Set(frames.map((_, i) => i));

  const bytes = [], fixups = [], labels = new Map();
  const emit = hex => bytes.push(...Buffer.from(hex, 'hex'));
  const word = n => bytes.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  const mark = name => labels.set(name, bytes.length);

  // Branch recording (supports optional shortBranches relaxation after encoding?
  // For simplicity and guaranteed correctness, record rel32 fixups unless shortBranches is enabled
  // with fixed known-short forward branches.)
  function branch(op, name) {
    emit(op);
    fixups.push([bytes.length, name]);
    word(0);
  }

  // Minimal REX prefix helper: w=1 for 64-bit, r/x/b are 0 or 1
  const emitRex = (w, r, x, b) => {
    const v = 0x40 | (w ? 8 : 0) | (r ? 4 : 0) | (x ? 2 : 0) | (b ? 1 : 0);
    if (v !== 0x40) bytes.push(v);
  };
  const rCode = name => REG[name] & 7;
  const rExt = name => REG[name] >> 3;

  function emitModrmDisp(modBase, regField, disp) {
    if (isImm8(disp)) {
      bytes.push(0x40 | (regField << 3) | 5, disp & 255);
    } else {
      bytes.push(0x80 | (regField << 3) | 5);
      word(disp);
    }
  }

  const movRegReg = (dst, src) => {
    if (dst === src) return;
    emitRex(0, rExt(src), 0, rExt(dst));
    bytes.push(0x89, 0xc0 | (rCode(src) << 3) | rCode(dst));
  };

  const movRegImm = (dst, imm) => {
    imm = imm | 0;
    if (imm === 0) {
      emitRex(0, rExt(dst), 0, rExt(dst));
      bytes.push(0x31, 0xc0 | (rCode(dst) << 3) | rCode(dst));
    } else {
      emitRex(0, 0, 0, rExt(dst));
      bytes.push(0xb8 + rCode(dst));
      word(imm);
    }
  };

  const movRegMem = (dst, disp) => {
    emitRex(0, rExt(dst), 0, 0);
    bytes.push(0x8b);
    emitModrmDisp(0, rCode(dst), disp);
  };

  const movMemReg = (disp, src) => {
    emitRex(0, rExt(src), 0, 0);
    bytes.push(0x89);
    emitModrmDisp(0, rCode(src), disp);
  };

  const movQwordMemReg = (disp, src) => {
    emitRex(1, rExt(src), 0, 0);
    bytes.push(0x89);
    emitModrmDisp(0, rCode(src), disp);
  };

  const movRegQwordMem = (dst, disp) => {
    emitRex(1, rExt(dst), 0, 0);
    bytes.push(0x8b);
    emitModrmDisp(0, rCode(dst), disp);
  };

  const pushReg64 = name => {
    if (rExt(name)) bytes.push(0x41);
    bytes.push(0x50 + rCode(name));
  };
  const popReg64 = name => {
    if (rExt(name)) bytes.push(0x41);
    bytes.push(0x58 + rCode(name));
  };

  const aluRegReg = (kind, dst, src) => {
    if (kind === 'imul' || kind === 'mul') {
      emitRex(0, rExt(dst), 0, rExt(src));
      bytes.push(0x0f, 0xaf, 0xc0 | (rCode(dst) << 3) | rCode(src));
      return;
    }
    if (kind === 'test') {
      emitRex(0, rExt(src), 0, rExt(dst));
      bytes.push(0x85, 0xc0 | (rCode(src) << 3) | rCode(dst));
      return;
    }
    const op = kind === 'add' ? 0x01 : kind === 'sub' ? 0x29 : kind === 'cmp' ? 0x39 : kind === 'and' ? 0x21 : 0x31;
    emitRex(0, rExt(src), 0, rExt(dst));
    bytes.push(op, 0xc0 | (rCode(src) << 3) | rCode(dst));
  };

  const aluRegMem = (kind, dst, disp) => {
    if (kind === 'imul' || kind === 'mul') {
      emitRex(0, rExt(dst), 0, 0);
      bytes.push(0x0f, 0xaf);
      emitModrmDisp(0, rCode(dst), disp);
      return;
    }
    const op = kind === 'add' ? 0x03 : kind === 'sub' ? 0x2b : 0x3b; // cmp
    emitRex(0, rExt(dst), 0, 0);
    bytes.push(op);
    emitModrmDisp(0, rCode(dst), disp);
  };

  const aluRegImm = (kind, dst, imm) => {
    imm = imm | 0;
    if (kind === 'imul' || kind === 'mul') {
      emitRex(0, rExt(dst), 0, rExt(dst));
      if (isImm8(imm)) { bytes.push(0x6b, 0xc0 | (rCode(dst) << 3) | rCode(dst), imm & 255); }
      else { bytes.push(0x69, 0xc0 | (rCode(dst) << 3) | rCode(dst)); word(imm); }
      return;
    }
    const ext = kind === 'add' ? 0 : kind === 'and' ? 4 : kind === 'sub' ? 5 : kind === 'xor' ? 6 : 7; // cmp=7
    if (isImm8(imm)) {
      emitRex(0, 0, 0, rExt(dst));
      bytes.push(0x83, 0xc0 | (ext << 3) | rCode(dst), imm & 255);
    } else if (dst === 'eax') {
      const op = kind === 'add' ? 0x05 : kind === 'and' ? 0x25 : kind === 'sub' ? 0x2d : kind === 'xor' ? 0x35 : 0x3d;
      bytes.push(op);
      word(imm);
    } else {
      emitRex(0, 0, 0, rExt(dst));
      bytes.push(0x81, 0xc0 | (ext << 3) | rCode(dst));
      word(imm);
    }
  };

  const aluMemImm = (disp, imm) => {
    imm = imm | 0;
    if (isImm8(imm)) {
      bytes.push(0x83);
      emitModrmDisp(0, 7, disp);
      bytes.push(imm & 255);
    } else {
      bytes.push(0x81);
      emitModrmDisp(0, 7, disp);
      word(imm);
    }
  };

  const emitShiftImm = (opExt, dst, k) => {
    // opExt: 4=shl, 5=shr, 7=sar
    emitRex(0, 0, 0, rExt(dst));
    if (k === 1) bytes.push(0xd1, 0xc0 | (opExt << 3) | rCode(dst));
    else bytes.push(0xc1, 0xc0 | (opExt << 3) | rCode(dst), k & 255);
  };

  // Emit exact signed truncating `eax = trunc(eax / d)` for positive constant d >= 2.
  // Clobbers: eax, ecx, and (if fitsSigned32 === false) r11. NEVER clobbers edx!
  function emitDivPosConst(d, lhsRange = null) {
    if (d === 1) return;
    const nonNeg = opts.rangeOpt && lhsRange && lhsRange[0] >= 0;
    if (isPow2(d)) {
      const k = ctz32(d);
      if (nonNeg) {
        emitShiftImm(5, 'eax', k); // shr eax, k (1 instruction!)
        return;
      }
      if (k === 1) {
        // mov ecx, eax; shr ecx, 31; add eax, ecx; sar eax, 1
        emit('89c1c1e91f01c8d1f8');
      } else {
        // lea ecx, [rax + (2^k - 1)]; test eax, eax; cmovs eax, ecx; sar eax, k
        const bias = d - 1;
        if (isImm8(bias)) { emit('8d48'); bytes.push(bias & 255); }
        else { emit('8d88'); word(bias); }
        emit('85c00f48c1c1f8');
        bytes.push(k);
      }
      return;
    }
    if (nonNeg && d === 10 && lhsRange[1] <= 1028) {
      // Exact for ALL integer x in [0, 1028]: (x * 205) >>> 11 === Math.trunc(x / 10)
      emit('69c0'); word(205); // imul eax, eax, 205
      emitShiftImm(5, 'eax', 11); // shr eax, 11
      return;
    }
    const { unsignedM, s, fitsSigned32 } = magicSigned32(d);
    if (nonNeg) {
      if (fitsSigned32) {
        // movsxd rax, eax; imul rax, rax, m; sar rax, 32+s  (no sign fixup!)
        emit('4863c04869c0'); word(unsignedM);
        emit('48c1f8'); bytes.push(32 + s);
      } else {
        emit('4863c041bb'); word(unsignedM);
        emit('490fafc348c1f8'); bytes.push(32 + s);
      }
      return;
    }
    if (fitsSigned32) {
      // mov ecx, eax; shr ecx, 31; movsxd rax, eax; imul rax, rax, m; sar rax, 32+s; add eax, ecx
      emit('89c1c1e91f4863c04869c0');
      word(unsignedM);
      emit('48c1f8');
      bytes.push(32 + s);
      emit('01c8');
    } else {
      // mov ecx, eax; shr ecx, 31; movsxd rax, eax; mov r11d, unsignedM; imul rax, r11; sar rax, 32+s; add eax, ecx
      emit('89c1c1e91f4863c041bb');
      word(unsignedM);
      emit('490fafc348c1f8');
      bytes.push(32 + s);
      emit('01c8');
    }
  }

  // Emit exact signed truncating `eax = eax - trunc(eax / 2^k) * 2^k` (clobbers ecx).
  function emitRemPow2(k) {
    const mask = (1 << k) - 1;
    // mov ecx, eax; sar ecx, 31; xor eax, ecx; sub eax, ecx; and eax, mask; xor eax, ecx; sub eax, ecx
    emit('89c1c1f91f31c829c8');
    aluRegImm('and', 'eax', mask);
    emit('31c829c8');
  }

  // Track which callee-saved registers are used by ANY emitted frame so the outer
  // trampoline saves/restores only what the module actually touches (+ always r13).
  const moduleUsedCallee = new Set();

  function encodeFrame(id, frame) {
    const isEntry = id === entryId;
    // 1. Collect pure definitions and copy aliases.
    const defs = new Map();
    const aliases = new Map();
    const resolve = slot => {
      let cur = slot;
      while (aliases.has(cur)) cur = aliases.get(cur);
      return cur;
    };

    function collectDefs(block) {
      for (const s of block.steps) {
        if (s.op === 'charge') continue;
        if (s.op === 'const') defs.set(s.out, { kind: 'const', value: s.value | 0 });
        else if (s.op === 'param') defs.set(s.out, { kind: 'param', param: s.param });
        else if (s.op === 'input') defs.set(s.out, { kind: 'input' });
        else if (s.op === 'copy') aliases.set(s.out, resolve(s.left));
        else if (s.op === 'if') { collectDefs(s.yes); collectDefs(s.no); }
        else if (s.op === 'repeat' && s.inlinedCallee) collectDefs(s.inlinedCallee.body);
      }
    }
    collectDefs(frame.body);

    const getConstVal = slot => {
      const r = resolve(slot);
      const d = defs.get(r);
      return d && d.kind === 'const' ? d.value : null;
    };

    const isStepInfallible = s => {
      if (BASE_INFALLIBLE.has(s.op)) return true;
      if (opts.rangeOpt && s.noOverflow) return true;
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

    // Detect if frame has calls, repeats, or real (non-const-pos) idiv.
    let frameHasCall = false, frameHasRepeat = false, frameHasRealIdiv = false;
    function scanFrameProps(block) {
      for (const s of block.steps) {
        if (s.op === 'call') frameHasCall = true;
        else if (s.op === 'repeat') {
          frameHasRepeat = true;
          if (!s.inlinedCallee) frameHasCall = true;
          else scanFrameProps(s.inlinedCallee.body);
        } else if (s.op === 'div') {
          const d = getConstVal(s.right);
          const handledByMagic = opts.divMagic && d !== null && d >= 1;
          if (!handledByMagic) frameHasRealIdiv = true;
        } else if (s.op === 'if') {
          scanFrameProps(s.yes);
          scanFrameProps(s.no);
        }
      }
    }
    scanFrameProps(frame.body);

    // 2. Count canonical uses of every non-pure slot (and track param uses).
    const uses = new Map();
    const paramUses = new Map();
    const addUse = slot => {
      if (slot < 0) return; // repeat sentinels (-100, -101)
      const r = resolve(slot);
      if (defs.has(r)) {
        const d = defs.get(r);
        if (d.kind === 'param') paramUses.set(d.param, (paramUses.get(d.param) || 0) + 1);
        return;
      }
      uses.set(r, (uses.get(r) || 0) + 1);
    };
    function countUses(block) {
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
    }
    countUses(frame.body);

    // 3. Identify fused compare/not/rem_pow2 -> if steps and single-use eax-forwarded steps.
    const fusedSteps = new Set();
    const fusedRemEq = new Map();
    const noSpill = new Set();
    function findNextReal(steps, idx) {
      for (let j = idx + 1; j < steps.length; j++) {
        if (META_OPS.has(steps[j].op)) continue;
        return steps[j];
      }
      return null;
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
        const next = findNextReal(steps, i);
        if (!next) {
          if (resolve(block.result) === r) noSpill.add(r);
          continue;
        }
        if (next.op === 'if' && resolve(next.left) === r) {
          if (s.op === 'eq' || s.op === 'lt' || s.op === 'not') fusedSteps.add(s);
          noSpill.add(r);
        } else if (next.op === 'eq' && s.op === 'rem_pow2' && s.k === 1 &&
          ((resolve(next.left) === r && getConstVal(next.right) === 1) ||
           (resolve(next.right) === r && getConstVal(next.left) === 1))) {
          // Only fuse into eq if eq itself is not overwritten by a subsequent if fusion;
          // or track both via nextFusedRem so both eq and eq->if work.
          const afterNext = findNextReal(steps, steps.indexOf(next));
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
        } else if (!opts.regArgs && next.op === 'call' && next.args.length > 0 && resolve(next.args[next.args.length - 1]) === r) {
          noSpill.add(r);
        } else if (next.op === 'call' && opts.regArgs && next.args.length === 1 && resolve(next.args[0]) === r) {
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

    // 4. Register allocation for parameters (when regArgs && frameHasCall) and hot non-spilled slots.
    const useRepeatRegs = opts.repeatRegs && frameHasRepeat;
    const availCallee = useRepeatRegs
      ? CALLEE_REGS.filter(r => r !== 'ebx' && r !== 'r14d' && r !== 'r15d') // leaves r12d
      : [...CALLEE_REGS];

    const slotReg = new Map();     // canonical slot -> register name
    const paramLoc = new Map();    // paramIndex -> { kind: 'reg', reg } | { kind: 'mem', disp }
    const usedCallee = [];         // callee-saved regs this frame must save/restore on normal return
    const markCalleeUsed = r => {
      if (CALLEE_REGS.includes(r)) {
        moduleUsedCallee.add(r);
        if (!usedCallee.includes(r)) usedCallee.push(r);
      }
    };
    const prologueMoves = [];      // [{ dst, src }] or [{ disp, src }] for params needing relocation

    // Determine param locations.
    let stackParamBase = 16; // first stack param offset (when regArgs off, all params on stack; when on, p5+ on stack)
    const calleeCursor = { i: 0 };
    const allocCallee = () => calleeCursor.i < availCallee.length ? availCallee[calleeCursor.i++] : null;
    const slotDisp = new Map();
    let spilled = 0;
    const allocSpill = () => {
      const disp = -4 * (spilled + 1);
      spilled++;
      return disp;
    };

    // Reserve callee-saved regs for repeat loop first so they're properly saved/restored.
    if (useRepeatRegs) {
      markCalleeUsed('ebx');
      markCalleeUsed('r14d');
      markCalleeUsed('r15d');
    }

    // Track whether a param is safe to leave in its incoming ARG_REG (no call/repeat clobbering it,
    // and not edx if real idiv).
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
        paramLoc.set(p, { kind: 'reg', reg: inReg }); // unused anyway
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

    // Rank remaining slots needing storage by use count (hot slots get registers first!).
    const needStorage = [];
    for (let s = 0; s < frame.slots.length; s++) {
      if (defs.has(s) || aliases.has(s) || noSpill.has(s) || !uses.has(s)) continue;
      needStorage.push({ slot: s, uses: uses.get(s) });
    }
    needStorage.sort((a, b) => b.uses - a.uses || a.slot - b.slot);

    // Extra caller-saved pool available ONLY if frame has NO calls and NO repeats.
    const freeCaller = (!frameHasCall && !frameHasRepeat && (opts.callerRegAlloc || opts.regAlloc))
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
        if (cr) {
          markCalleeUsed(cr);
          slotReg.set(item.slot, cr);
          continue;
        }
        if (callerCursor < freeCaller.length) {
          slotReg.set(item.slot, freeCaller[callerCursor++]);
          continue;
        }
      }
      slotDisp.set(item.slot, allocSpill());
    }

    // Frame layout: [rbp - 4*spilled .. rbp-4] for 32-bit spills, then 8-byte aligned slots for saved callee-saved regs.
    const spillBytes = spilled * 4;
    const saveBase = Math.ceil(spillBytes / 8) * 8;
    const saveOff = {};
    for (let k = 0; k < usedCallee.length; k++) {
      saveOff[usedCallee[k]] = -(saveBase + 8 * (k + 1));
    }
    const rawBytes = saveBase + usedCallee.length * 8;
    const fsize = rawBytes === 0 ? 0 : Math.ceil(rawBytes / 16) * 16;

    // Operand resolution
    let eaxSlot = -1;
    const opOf = slot => {
      if (slot === -100) return { kind: 'reg', reg: 'ebx' };   // repeat acc
      if (slot === -101) return { kind: 'reg', reg: 'r14d' };  // repeat idx
      const r = resolve(slot);
      if (defs.has(r)) {
        const d = defs.get(r);
        if (d.kind === 'const') return { kind: 'const', value: d.value };
        if (d.kind === 'input') return { kind: 'const', value: 0 };
        return paramLoc.get(d.param);
      }
      if (eaxSlot === r) return { kind: 'eax' };
      if (slotReg.has(r)) return { kind: 'reg', reg: slotReg.get(r) };
      if (!slotDisp.has(r)) throw Error('Internal opt-v2 error: unspilled slot ' + r + ' (eax=' + eaxSlot + ')');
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

    const emitFuel = (cost, faultLabel) => {
      if (!cost) return;
      if (cost <= 127) { emit('83ef'); bytes.push(cost); }
      else { emit('81ef'); word(cost); }
      branch('0f82', faultLabel);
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
      } else if (b.kind === 'reg') {
        aluRegReg('cmp', 'eax', b.reg);
      } else {
        aluRegMem('cmp', 'eax', b.disp);
      }
      return false;
    }

    const emitTestCond = op => {
      if (op.kind === 'eax') emit('85c0');
      else if (op.kind === 'reg') aluRegReg('test', op.reg, op.reg);
      else if (op.kind === 'mem') aluMemImm(op.disp, 0);
      else { loadEaxOp(op); emit('85c0'); }
    };

    const frameless = opts.framelessLeaf && fsize === 0 && !frameHasCall && !frameHasRepeat;
    const lblOverflow = frameless ? 'overflow_nf' : 'overflow';
    const lblDivision = frameless ? 'division_nf' : 'division';
    const lblBounds = frameless ? 'bounds_nf' : 'bounds';
    const lblLimit = frameless ? 'limit_nf' : 'limit';
    const lblBadCount = 'badCount';
    const lblFaultDone = frameless ? 'fault_done_nf' : 'fault_done';

    // Load call arguments into ARG_REGS safely even when sources overlap targets.
    function emitRegCallArgs(args) {
      const regCount = Math.min(args.length, ARG_REGS.length);
      const stackArgs = args.slice(ARG_REGS.length);
      // Push stack args (if any, >5 params) right-to-left with 16B alignment padding.
      const pad = stackArgs.length % 2;
      if (pad) emit('6a00');
      for (let k = stackArgs.length - 1; k >= 0; k--) {
        const a = opOf(stackArgs[k]);
        if (a.kind === 'eax') emit('50');
        else if (a.kind === 'reg') pushReg64(a.reg);
        else if (a.kind === 'const') {
          if (isImm8(a.value)) { emit('6a'); bytes.push(a.value & 255); }
          else { emit('68'); word(a.value); }
        } else {
          loadEaxOp(a);
          emit('50');
        }
      }
      if (regCount === 0) return stackArgs.length + pad;
      const ops = [];
      for (let k = 0; k < regCount; k++) ops.push(opOf(args[k]));
      if (regCount === 1) {
        loadRegOp(ARG_REGS[0], ops[0]);
        return stackArgs.length + pad;
      }
      // Check if any source register op at j > i is written by an earlier target ARG_REGS[i].
      let conflict = false;
      const written = new Set();
      for (let i = 0; i < regCount; i++) {
        const op = ops[i];
        if ((op.kind === 'reg' && written.has(op.reg)) || (op.kind === 'eax' && written.has('eax'))) {
          conflict = true;
          break;
        }
        written.add(ARG_REGS[i]);
      }
      if (!conflict) {
        for (let i = 0; i < regCount; i++) loadRegOp(ARG_REGS[i], ops[i]);
      } else {
        // Guaranteed cycle-free: push all needed register sources onto stack, then load targets.
        const saved = new Map(); // argIdx -> stackSlotIdx (from top)
        const pushes = [];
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
            // mov ARG_REGS[i], DWORD PTR [rsp + dispFromRsp]
            emitRex(0, rExt(ARG_REGS[i]), 0, 0);
            bytes.push(0x8b);
            if (dispFromRsp === 0) bytes.push(0x04 | (rCode(ARG_REGS[i]) << 3), 0x24);
            else bytes.push(0x44 | (rCode(ARG_REGS[i]) << 3), 0x24, dispFromRsp & 255);
          } else {
            loadRegOp(ARG_REGS[i], ops[i]);
          }
        }
        if (totalPushes > 0) { emit('4883c4'); bytes.push(totalPushes * 8); }
      }
      return stackArgs.length + pad;
    }

    function emitBlock({ steps, result }, isLoopBody = false) {
      let pendingFused = null;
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
        const s = steps[i];
        flushChargeFrom(i);
        if (!isStepInfallible(s)) runFlushed = false;

        if (META_OPS.has(s.op)) continue;
        if (fusedSteps.has(s)) {
          pendingFused = s;
          continue;
        }
        if (s.op === 'length') {
          emit('418b4504'); // exact assertReadOnlyR13 form
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'byte') {
          const idxOp = opOf(s.right);
          loadEaxOp(idxOp);
          if (!(opts.byteConstIdx && idxOp.kind === 'const' && idxOp.value >= 0)) {
            emit('85c0'); branch('0f88', lblBounds);
          }
          emit('413b4504'); branch('0f8d', lblBounds); // exact assertReadOnlyR13 form
          emit('410fb6440508');                        // exact assertReadOnlyR13 form
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'rem_pow2') {
          loadEaxOp(opOf(s.x));
          emitRemPow2(s.k);
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'repeat') {
          const loop = Symbol(), exit = Symbol();
          const countOp = opOf(s.count);
          if (opts.repeatRegs) {
            loadRegOp('r15d', countOp);
            emit('4181ff'); word(MAX_REPEAT); branch('0f87', lblBadCount);
            loadRegOp('ebx', opOf(s.seed));
            emit('4531f6'); // xor r14d, r14d (i = 0)
            mark(loop);
            eaxSlot = -1;
            emit('4539fe'); // cmp r14d, r15d
            branch('0f83', exit);
            if (s.inlinedCallee) {
              emitBlock(s.inlinedCallee.body, true);
              movRegReg('ebx', 'eax');
              emit('41ffc6'); // inc r14d
            } else {
              if (opts.regArgs) {
                movRegReg('esi', 'ebx');
                movRegReg('edx', 'r14d');
                branch('e8', s.callee);
                branch('0f82', lblFaultDone);
              } else {
                pushReg64('r14d');
                pushReg64('ebx');
                branch('e8', s.callee);
                branch('0f82', lblFaultDone);
                emit('4883c410');
              }
              movRegReg('ebx', 'eax');
              emit('41ffc6'); // inc r14d
            }
            branch('e9', loop);
            mark(exit);
            movRegReg('eax', 'ebx');
            emitStoreIfNeeded(s.out);
          } else {
            loadEcxOp(countOp);
            emit('81f9'); word(MAX_REPEAT); branch('0f87', lblBadCount);
            loadEaxOp(opOf(s.seed));
            emit('6a0050');
            mark(loop);
            eaxSlot = -1;
            loadEcxOp(opOf(s.count));
            emit('394c2408'); branch('0f83', exit);
            if (opts.regArgs) {
              emit('8b3424');   // mov esi, [rsp]
              emit('8b542408'); // mov edx, [rsp+8]
            }
            branch('e8', s.callee); branch('0f82', lblFaultDone);
            emit('890424ff442408');
            branch('e9', loop);
            mark(exit);
            emit('584883c408');
            emitStoreIfNeeded(s.out);
          }
        } else if (s.op === 'call') {
          if (opts.regArgs) {
            const stackSlots = emitRegCallArgs(s.args);
            branch('e8', s.callee);
            branch('0f82', lblFaultDone);
            if (stackSlots) { emit('4883c4'); bytes.push(8 * stackSlots); }
          } else {
            const n = s.args.length;
            if (n % 2) emit('6a00');
            for (let k = n - 1; k >= 0; k--) {
              const arg = opOf(s.args[k]);
              if (arg.kind === 'eax') emit('50');
              else if (arg.kind === 'reg') pushReg64(arg.reg);
              else if (arg.kind === 'const') {
                if (isImm8(arg.value)) { emit('6a'); bytes.push(arg.value & 255); }
                else { emit('68'); word(arg.value); }
              } else {
                loadEaxOp(arg);
                eaxSlot = resolve(s.args[k]);
                emit('50');
              }
            }
            branch('e8', s.callee);
            branch('0f82', lblFaultDone);
            if (n) { emit('4883c4'); bytes.push(8 * (n + (n % 2))); }
          }
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'if') {
          const alt = Symbol(), end = Symbol();
          if (pendingFused) {
            const f = pendingFused;
            pendingFused = null;
            if (fusedRemEq.has(f)) {
              const rem = fusedRemEq.get(f);
              loadEaxOp(opOf(rem.x));
              emit('2501000080'); // and eax, 0x80000001
              emit('83f801');     // cmp eax, 1
              branch('0f85', alt);
            } else if (f.op === 'not') {
              emitTestCond(opOf(f.left));
              branch('0f85', alt);
            } else {
              const swapped = emitCmp(opOf(f.left), opOf(f.right));
              if (f.op === 'eq') branch('0f85', alt);
              else branch(swapped ? '0f8e' : '0f8d', alt);
            }
          } else {
            emitTestCond(opOf(s.left));
            branch('0f84', alt);
          }
          eaxSlot = -1;
          emitBlock(s.yes, isLoopBody);
          branch('e9', end);
          mark(alt);
          eaxSlot = -1;
          emitBlock(s.no, isLoopBody);
          mark(end);
          eaxSlot = -1;
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'not') {
          loadEaxOp(opOf(s.left));
          emit('83f001');
          emitStoreIfNeeded(s.out);
        } else if (s.op === 'eq' || s.op === 'lt') {
          if (pendingFused && pendingFused.op === 'rem_pow2' && pendingFused.k === 1 && s.op === 'eq') {
            // Exact eq(rem(x, 2), 1) <=> ((x & 0x80000001) == 1)
            loadEaxOp(opOf(pendingFused.x));
            pendingFused = null;
            emit('2501000080'); // and eax, 0x80000001
            emit('83f801');     // cmp eax, 1
            emit('0f94c00fb6c0');
            emitStoreIfNeeded(s.out);
          } else {
            const swapped = emitCmp(opOf(s.left), opOf(s.right));
            if (s.op === 'eq') emit('0f94c0');
            else emit(swapped ? '0f9fc0' : '0f9cc0');
            emit('0fb6c0');
            emitStoreIfNeeded(s.out);
          }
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
              const safe = Symbol();
              emit('85c9'); branch('0f84', lblDivision);
              emit('83f9ff'); branch('0f85', safe);
              emit('3d00000080'); branch('0f84', lblOverflow);
              mark(safe); emit('99f7f9');
            }
          }
          emitStoreIfNeeded(s.out);
        } else {
          // Checked add, sub, mul (or provably infallible mul from rem pattern / rangeOpt).
          let a = opOf(s.left), b = opOf(s.right);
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
          if (!(s.op === 'mul' && s.infallibleMul) && !(opts.rangeOpt && s.noOverflow)) {
            branch('0f80', lblOverflow);
          }
          emitStoreIfNeeded(s.out);
        }
      }
      loadEaxOp(opOf(result));
      eaxSlot = result < 0 ? -1 : resolve(result);
    }

    mark(id);
    if (!frameless) {
      if (fsize === 0) emit('554889e5');
      else { emit('554889e54881ec'); word(fsize); }
    }
    for (const r of usedCallee) movQwordMemReg(saveOff[r], r);
    for (const pm of prologueMoves) {
      if (pm.dst) movRegReg(pm.dst, pm.src);
      else movMemReg(pm.disp, pm.src);
    }
    emitBlock(frame.body);
    for (let k = usedCallee.length - 1; k >= 0; k--) {
      const r = usedCallee[k];
      movRegQwordMem(r, saveOff[r]);
    }
    emit(frameless ? 'f8c3' : 'f8c9c3');
  }

  // Encode reachable frames first so we know exact moduleUsedCallee before emitting trampoline.
  for (let id = 0; id < frames.length; id++) {
    if (!reachable.has(id)) continue;
    encodeFrame(id, frames[id]);
  }
  const frameBytes = bytes.splice(0, bytes.length);
  const frameFixups = fixups.splice(0, fixups.length);
  const frameLabels = new Map(labels);
  labels.clear();

  // Outer SysV trampoline: always saves/restores r13 (exact assertReadOnlyR13 form),
  // plus only callee-saved regs (rbx, r12, r14, r15) actually used by emitted frames.
  const extraCallee = opts.minimalTrampolineSaves
    ? CALLEE_REGS.filter(r => moduleUsedCallee.has(r))
    : [...CALLEE_REGS];
  const trampSize = Math.ceil(((1 + extraCallee.length) * 8) / 16) * 16;
  emit('554889e54883ec'); bytes.push(trampSize); // push rbp; mov rbp, rsp; sub rsp, trampSize
  emit('4c896df8'); // mov [rbp-8], r13 (exact assertReadOnlyR13 form!)
  const trampOff = {};
  for (let k = 0; k < extraCallee.length; k++) {
    const r = extraCallee[k];
    trampOff[r] = -8 * (k + 2);
    movQwordMemReg(trampOff[r], r);
  }
  emit('4989f5'); // mov r13, rsi (exact assertReadOnlyR13 form!)
  emit('81ff'); word(MAX_FUEL); branch('0f87', 'outer_limit');
  branch('e8', entryId);
  branch('0f82', 'outer_done');
  emit('4898'); branch('e9', 'outer_done');
  mark('outer_limit'); emit('31ff'); emit('b802000080');
  mark('outer_done');
  emit('89fa'); // mov edx, edi
  for (let k = extraCallee.length - 1; k >= 0; k--) {
    const r = extraCallee[k];
    movRegQwordMem(r, trampOff[r]);
  }
  emit('4c8b6df8'); // mov r13, [rbp-8] (exact assertReadOnlyR13 form!)
  emit('c9c3');

  mark('overflow'); emit('b800000080'); branch('e9', 'fault_done');
  mark('division'); emit('b801000080'); branch('e9', 'fault_done');
  mark('bounds');   emit('b803000080'); branch('e9', 'fault_done');
  mark('limit');    emit('31ff');
  mark('badCount'); emit('b802000080');
  mark('fault_done'); emit('f9c9c3');

  if (opts.framelessLeaf) {
    mark('overflow_nf'); emit('b800000080'); branch('e9', 'fault_done_nf');
    mark('division_nf'); emit('b801000080'); branch('e9', 'fault_done_nf');
    mark('bounds_nf');   emit('b803000080'); branch('e9', 'fault_done_nf');
    mark('limit_nf');    emit('31ff'); emit('b802000080');
    mark('fault_done_nf'); emit('f9c3');
  }

  // Splice encoded frames after trampoline & fault stubs, shifting all offsets.
  const shift = bytes.length;
  for (const [lbl, off] of frameLabels) labels.set(lbl, off + shift);
  for (const [at, lbl] of frameFixups) fixups.push([at + shift, lbl]);
  bytes.push(...frameBytes);

  const text = Buffer.from(bytes);
  if (!text.length || text.length > 65536) throw Error('Invalid module bytes text size: ' + text.length);
  for (const [at, label] of fixups) {
    if (!labels.has(label)) throw Error('Missing module bytes label');
    text.writeInt32LE(labels.get(label) - at - 4, at);
  }
  return { type: frames[entryId].type, text };
}

function compileLinuxModuleBytesOptV2(entry, libs, target, opts = {}) {
  if (target !== 'linux-x64' || (arguments.length !== 3 && arguments.length !== 4)) {
    throw Error('Unsupported module bytes target or options');
  }
  const plan = lowerModuleBytes(entry, libs);
  const { type, text } = encodeLinuxX64OptV2(plan.frames, opts);
  return { type, text, object: packElf(text), plan };
}

module.exports = { DEFAULT_OPTS, magicSigned32, encodeLinuxX64OptV2, compileLinuxModuleBytesOptV2 };
