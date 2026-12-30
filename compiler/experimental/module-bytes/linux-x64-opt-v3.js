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
  fuelHoist: true,              // 5. Bottom-up exact-fuel hoisting across infallible if trees (fallback if !fuelSink)
  jumpTables: true,             // 6. O(1) PIC relative jump tables in .text (zero relocations)
  jumpTableMinCases: 3,         //    Min eq(x, c_i) cases for jump table
  jumpTableMaxSpan: 8,          //    Max (maxC - minC) span for dense jump table (sweet spot: 6884B, 18.75us)
  shortBranches: true,          // 7. 2-pass optimistic rel8 short-branch relaxation + fallthrough jmp elim
  hotLoopRegs: true,            // 8. Unlock callerRegAlloc in call-free inlined-repeat frames + lea peepholes
  alignLoop: true,              // 9. 16-byte align repeat loop headers for DSB/fetch-window alignment

  // New v4 passes (each individually toggleable for ablation)
  multiSroaOpt: true,           // 10. Multi-output SROA inlining, regalloc, parallel-move, dead-output elim, trap_limit
  inlineSingleCallerRepeat: false, // 11. Experimental: inline single-caller repeat frame (off: 19.52us/3548B vs 19.64us/3568B)
  remDynOpt: true,              // 12. Dynamic sub(a, mul(div(a,b),b)) -> idiv edx + nonZero/notNegOne + neg const div + shl
  cse: true,                    // 13. Scoped pure SSA common subexpression elimination (fuel-preserving)
  fuelSink: true,               // 14. Exact deferred fuel sinking across infallible if trees (1 check per path)
  repeatCollapse: true,         // 15. General pure-functional fixed-point repeat loop O(1) fuel collapse
  loopOptV4: true,              // 16. Bottom-tested loops, countdown loop reg, caller-saved loop regs, direct tail writes
  jumpThread: true,             // 17. Assembler jump-to-jump threading + imm8 cmp (<128 -> <=127) + range check fusion
});

const META_OPS = new Set(['charge', 'const', 'param', 'input', 'copy']);
const BASE_INFALLIBLE = new Set(['charge', 'const', 'input', 'length', 'param', 'copy', 'not', 'eq', 'lt']);
const isImm8 = n => n >= -128 && n <= 127;

// Loop sentinel slot IDs inside inlined repeat bodies:
//   -101       = loop index i
//   -100       = accumulator field 0
//   -102, -103 = accumulator fields 1, 2, ... (never collides with -101 or -200/-201)
const LOOP_IDX_SLOT = -101;
const accSlotId = j => (j === 0 ? -100 : -(101 + j));
const isAccSlot = s => s === -100 || (s <= -102 && s > -190);
const accSlotIndex = s => (s === -100 ? 0 : -(s + 101));
const isLoopSentinel = s => s === LOOP_IDX_SLOT || isAccSlot(s);

const isMultiBlock = b => Array.isArray(b.results);
const getBlockResults = b => (b.results ? b.results : [b.result]);
const makeBlock = (steps, results, multi) => (multi ? { steps, results } : { steps, result: results[0] });
const getStepOuts = s => (s.outs ? s.outs : (s.out !== undefined ? [s.out] : []));
const getRepeatSeeds = s => (s.seeds ? s.seeds : [s.seed]);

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
      if (s.op === 'repeat') {
        hasRepeat = true;
        if (s.inlinedCallee) walk(s.inlinedCallee.body, d + 1);
      }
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

// Under multiSroaOpt, encodeFrame handles multi-output `if` and inlined multi-output `repeat`!
// Only frames that return multiple values directly OR contain un-inlined multi-output call/repeat
// still need the stack-based encodeMultiFrame fallback.
function frameNeedsMultiFallback(f, opts) {
  if (!opts.multiSroaOpt) return frameIsMulti(f);
  if ((f.returnArity || 1) > 1) return true;
  function walk(b) {
    for (const s of b.steps) {
      if (s.op === 'call' && s.outs) return true;
      if (s.op === 'repeat') {
        if (s.outs && (!s.inlinedCallee || !opts.repeatRegs || !opts.loopOptV4)) return true;
        if (s.inlinedCallee && walk(s.inlinedCallee.body)) return true;
      }
      if (s.op === 'if' && (walk(s.yes) || walk(s.no))) return true;
    }
    return false;
  }
  return walk(f.body);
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
              ...(s.inlinedCallee ? { inlinedCallee: { ...s.inlinedCallee, body: cb(s.inlinedCallee.body) } } : {}),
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
  if (f.debug) copy.debug = f.debug;
  return copy;
}

// ============================================================================
// Pass A: Exact fuel-preserving inlining (operates on plan frames DAG)
// ============================================================================
function inlineFrames(origFrames, opts) {
  if (!opts.inline && !opts.inlineRepeat) return origFrames.map(f => cloneFrame(f));

  const outFrames = [];
  const origMulti = origFrames.map(frameIsMulti);
  const origStats = origFrames.map((f, i) =>
    (!opts.multiSroaOpt && origMulti[i])
      ? { total: 0, real: 0, hasRepeat: true, hasCall: true, maxBranch: 0 }
      : countBlockStats(f.body)
  );

  function mapSlot(id, slotMap) {
    if (id < 0) return id;
    if (!slotMap.has(id)) throw Error('Inline slot map missing slot ' + id);
    return slotMap.get(id);
  }

  function cloneBlockWithMap(block, slotMap, newSlots) {
    const steps = [];
    for (const s of block.steps) {
      if (s.op === 'charge') {
        steps.push(s.span ? { op: 'charge', cost: s.cost, span: s.span } : { op: 'charge', cost: s.cost });
        continue;
      }
      if (s.op === 'param') {
        if (s.cost > 0) steps.push(s.span ? { op: 'charge', cost: s.cost, span: s.span } : { op: 'charge', cost: s.cost });
        continue;
      }
      const ns = s.span ? { op: s.op, cost: s.cost, span: s.span } : { op: s.op, cost: s.cost };
      if (s.op === 'const') ns.value = s.value;
      else if (s.op === 'input' || s.op === 'trap_limit') { /* none */ }
      else if (s.op === 'length') ns.input = mapSlot(s.input, slotMap);
      else if (s.op === 'byte') { ns.input = mapSlot(s.input, slotMap); ns.right = mapSlot(s.right, slotMap); }
      else if (s.op === 'copy' || s.op === 'not') ns.left = mapSlot(s.left, slotMap);
      else if (s.op === 'call') { ns.callee = s.callee; ns.args = s.args.map(a => mapSlot(a, slotMap)); }
      else if (s.op === 'repeat') {
        ns.callee = s.callee;
        ns.count = mapSlot(s.count, slotMap);
        if (s.seeds) ns.seeds = s.seeds.map(a => mapSlot(a, slotMap));
        else ns.seed = mapSlot(s.seed, slotMap);
        if (s.inlinedCallee) {
          ns.inlinedCallee = {
            ...s.inlinedCallee,
            body: cloneBlockWithMap(s.inlinedCallee.body, new Map(slotMap), newSlots),
          };
        }
      } else if (s.op === 'if') {
        ns.left = mapSlot(s.left, slotMap);
        ns.yes = cloneBlockWithMap(s.yes, new Map(slotMap), newSlots);
        ns.no = cloneBlockWithMap(s.no, new Map(slotMap), newSlots);
      } else {
        ns.left = mapSlot(s.left, slotMap);
        ns.right = mapSlot(s.right, slotMap);
      }
      if (s.outs) {
        ns.outs = s.outs.map(oldOut => {
          const out = newSlots.length;
          newSlots.push({ id: out, type: 'Int' });
          slotMap.set(oldOut, out);
          return out;
        });
      } else if (s.out !== undefined) {
        const out = newSlots.length;
        newSlots.push({ id: out, type: 'Int' });
        slotMap.set(s.out, out);
        ns.out = out;
      }
      steps.push(ns);
    }
    if (block.results) {
      return { steps, results: block.results.map(r => mapSlot(r, slotMap)) };
    }
    return { steps, result: mapSlot(block.result, slotMap) };
  }

  function buildParamMap(calleeFrame, argSlots) {
    const pm = new Map();
    (function findParams(b) {
      for (const s of b.steps) {
        if (s.op === 'param') pm.set(s.out, argSlots[s.param]);
        else if (s.op === 'if') { findParams(s.yes); findParams(s.no); }
        else if (s.op === 'repeat' && s.inlinedCallee) findParams(s.inlinedCallee.body);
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

  function shouldInlineCall(calleeId, callerStepsCount, depth, callerHasRepeat, insideRepeat) {
    if (!opts.inline) return false;
    if (!opts.multiSroaOpt && origMulti[calleeId]) return false;
    const cf = outFrames[calleeId];
    const st = countBlockStats(cf.body);
    if (st.hasRepeat) {
      // Allow inlining a single-caller repeat function (like `at` into `decimalByte`) into a
      // repeat-free caller when compact, preventing nested repeats and code bloat.
      if (
        opts.multiSroaOpt && opts.inlineSingleCallerRepeat &&
        !callerHasRepeat && !insideRepeat &&
        callSites[calleeId] === 1 &&
        st.total <= 128 &&
        callerStepsCount + st.total <= opts.inlineMaxFrameSteps
      ) {
        return true;
      }
      return false;
    }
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
    if (!opts.multiSroaOpt && origMulti[id]) {
      outFrames.push(cloneFrame(orig));
      continue;
    }
    const newSlots = [];
    const budget = { steps: origStats[id].total, hasRepeat: origStats[id].hasRepeat };
    const localConsts = new Map();

    function expandBlock(block, outerMap, depth, insideRepeat) {
      const slotMap = new Map(outerMap);
      const steps = [];
      for (const s of block.steps) {
        if (s.op === 'charge') {
          steps.push(s.span ? { op: 'charge', cost: s.cost, span: s.span } : { op: 'charge', cost: s.cost });
          continue;
        }
        if (s.op === 'call' && shouldInlineCall(s.callee, budget.steps, depth, budget.hasRepeat, insideRepeat)) {
          const cf = outFrames[s.callee];
          const mappedArgs = s.args.map(a => mapSlot(a, slotMap));
          if (s.cost > 0) steps.push(s.span ? { op: 'charge', cost: s.cost, span: s.span } : { op: 'charge', cost: s.cost });
          const cMap = buildParamMap(cf, mappedArgs);
          const inlined = cloneBlockWithMap(cf.body, cMap, newSlots);
          const inlStats = countBlockStats(inlined);
          budget.steps += inlStats.total;
          if (inlStats.hasRepeat) budget.hasRepeat = true;
          steps.push(...inlined.steps);
          if (s.outs) {
            for (let j = 0; j < s.outs.length; j++) {
              const out = newSlots.length;
              newSlots.push({ id: out, type: orig.slots[s.outs[j]]?.type || 'Int' });
              slotMap.set(s.outs[j], out);
              steps.push({ op: 'copy', cost: 0, left: inlined.results[j], out });
            }
          } else {
            const out = newSlots.length;
            newSlots.push({ id: out, type: cf.type });
            slotMap.set(s.out, out);
            steps.push({ op: 'copy', cost: 0, left: inlined.result, out });
          }
          continue;
        }
        if (s.op === 'repeat') {
          const mappedCount = mapSlot(s.count, slotMap);
          // Fold provably-invalid constant repeat counts (e.g. trapLimit = repeat(-1, 0, trapStep))
          // into a zero-loop `trap_limit` op so trapLimit inlines cleanly with 0 calls!
          if (opts.multiSroaOpt && localConsts.has(mappedCount)) {
            const cv = localConsts.get(mappedCount);
            if (cv < 0 || cv > MAX_REPEAT) {
              const ns = s.span ? { op: 'trap_limit', cost: s.cost, span: s.span } : { op: 'trap_limit', cost: s.cost };
              if (s.outs) {
                ns.outs = s.outs.map(oldOut => {
                  const out = newSlots.length;
                  newSlots.push({ id: out, type: orig.slots[oldOut]?.type || 'Int' });
                  slotMap.set(oldOut, out);
                  return out;
                });
              } else {
                const out = newSlots.length;
                newSlots.push({ id: out, type: orig.slots[s.out]?.type || 'Int' });
                slotMap.set(s.out, out);
                ns.out = out;
              }
              steps.push(ns);
              continue;
            }
          }
          const ns = {
            op: 'repeat',
            cost: s.cost,
            callee: s.callee,
            count: mappedCount,
            ...(s.span ? { span: s.span } : {}),
          };
          const arity = s.outs ? s.outs.length : 1;
          if (s.seeds) ns.seeds = s.seeds.map(a => mapSlot(a, slotMap));
          else ns.seed = mapSlot(s.seed, slotMap);
          if (s.outs) {
            ns.outs = s.outs.map(oldOut => {
              const out = newSlots.length;
              newSlots.push({ id: out, type: orig.slots[oldOut]?.type || 'Int' });
              slotMap.set(oldOut, out);
              return out;
            });
          } else {
            const out = newSlots.length;
            newSlots.push({ id: out, type: orig.slots[s.out]?.type || 'Int' });
            slotMap.set(s.out, out);
            ns.out = out;
          }
          if (opts.inlineRepeat && (opts.multiSroaOpt || !origMulti[s.callee])) {
            const cf = outFrames[s.callee];
            const st = countBlockStats(cf.body);
            if (!st.hasRepeat && cf.params.length === arity + 1 && st.total <= opts.inlineMaxFrameSteps) {
              const paramSentinels = [];
              for (let j = 0; j < arity; j++) paramSentinels.push(accSlotId(j));
              paramSentinels.push(LOOP_IDX_SLOT);
              const cMap = buildParamMap(cf, paramSentinels);
              ns.inlinedCallee = {
                body: cloneBlockWithMap(cf.body, cMap, newSlots),
                calleeId: s.callee,
                arity,
              };
            }
          }
          steps.push(ns);
          continue;
        }
        const ns = s.span ? { op: s.op, cost: s.cost, span: s.span } : { op: s.op, cost: s.cost };
        if (s.op === 'param') ns.param = s.param;
        else if (s.op === 'const') ns.value = s.value;
        else if (s.op === 'input' || s.op === 'trap_limit') { /* none */ }
        else if (s.op === 'length') ns.input = mapSlot(s.input, slotMap);
        else if (s.op === 'byte') { ns.input = mapSlot(s.input, slotMap); ns.right = mapSlot(s.right, slotMap); }
        else if (s.op === 'copy' || s.op === 'not') ns.left = mapSlot(s.left, slotMap);
        else if (s.op === 'call') { ns.callee = s.callee; ns.args = s.args.map(a => mapSlot(a, slotMap)); }
        else if (s.op === 'if') {
          ns.left = mapSlot(s.left, slotMap);
          ns.yes = expandBlock(s.yes, slotMap, depth, insideRepeat);
          ns.no = expandBlock(s.no, slotMap, depth, insideRepeat);
        } else {
          ns.left = mapSlot(s.left, slotMap);
          ns.right = mapSlot(s.right, slotMap);
        }
        if (s.outs) {
          ns.outs = s.outs.map(oldOut => {
            const out = newSlots.length;
            newSlots.push({ id: out, type: orig.slots[oldOut]?.type || 'Int' });
            slotMap.set(oldOut, out);
            return out;
          });
        } else {
          const out = newSlots.length;
          newSlots.push({ id: out, type: orig.slots[s.out]?.type || 'Int' });
          slotMap.set(s.out, out);
          ns.out = out;
          if (s.op === 'const') localConsts.set(out, s.value | 0);
        }
        steps.push(ns);
      }
      if (block.results) {
        return { steps, results: block.results.map(r => mapSlot(r, slotMap)) };
      }
      return { steps, result: mapSlot(block.result, slotMap) };
    }

    const body = expandBlock(orig.body, new Map(), 0, false);
    const outF = { params: [...orig.params], type: orig.type, slots: newSlots, body };
    if (orig.returnArity) outF.returnArity = orig.returnArity;
    if (orig.debug) outF.debug = orig.debug;
    outFrames.push(outF);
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
    const r = resolve(s);
    if (r < 0) return null;
    return consts.has(r) ? consts.get(r) : null;
  };

  function foldBlock(block) {
    const out = [];
    for (const s of block.steps) {
      if (s.op === 'charge') { if (s.cost > 0) out.push(s); continue; }
      if (s.op === 'const') { consts.set(s.out, s.value | 0); out.push(s); continue; }
      if (s.op === 'copy') {
        if (s.left >= 0 || isLoopSentinel(s.left)) aliases.set(s.out, resolve(s.left));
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
          if (s.left >= 0 || isLoopSentinel(s.left)) aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'add' && lc === 0) {
          if (s.right >= 0 || isLoopSentinel(s.right)) aliases.set(s.out, resolve(s.right));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.right, out: s.out });
          continue;
        }
        if (s.op === 'sub' && rc === 0) {
          if (s.left >= 0 || isLoopSentinel(s.left)) aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'mul' && rc === 1) {
          if (s.left >= 0 || isLoopSentinel(s.left)) aliases.set(s.out, resolve(s.left));
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          out.push({ op: 'copy', cost: 0, left: s.left, out: s.out });
          continue;
        }
        if (s.op === 'mul' && lc === 1) {
          if (s.right >= 0 || isLoopSentinel(s.right)) aliases.set(s.out, resolve(s.right));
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
          if (s.left >= 0 || isLoopSentinel(s.left)) aliases.set(s.out, resolve(s.left));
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
          if (s.outs) {
            for (let j = 0; j < s.outs.length; j++) {
              const tr = taken.results[j];
              if (tr >= 0 || isLoopSentinel(tr)) aliases.set(s.outs[j], resolve(tr));
              out.push({ op: 'copy', cost: 0, left: tr, out: s.outs[j] });
            }
          } else {
            if (taken.result >= 0 || isLoopSentinel(taken.result)) aliases.set(s.out, resolve(taken.result));
            out.push({ op: 'copy', cost: 0, left: taken.result, out: s.out });
          }
          continue;
        }
        out.push({ ...s, yes: foldBlock(s.yes), no: foldBlock(s.no) });
        continue;
      }
      if (s.op === 'repeat') {
        const cc = getConst(s.count);
        if (opts.multiSroaOpt && cc !== null && (cc < 0 || cc > MAX_REPEAT)) {
          out.push({ op: 'trap_limit', cost: s.cost, ...(s.outs ? { outs: s.outs } : { out: s.out }) });
          continue;
        }
        if (cc === 0) {
          if (s.cost > 0) out.push({ op: 'charge', cost: s.cost });
          const seeds = getRepeatSeeds(s);
          const outs = getStepOuts(s);
          for (let j = 0; j < outs.length; j++) {
            if (seeds[j] >= 0 || isLoopSentinel(seeds[j])) aliases.set(outs[j], resolve(seeds[j]));
            out.push({ op: 'copy', cost: 0, left: seeds[j], out: outs[j] });
          }
          continue;
        }
        if (s.inlinedCallee) {
          out.push({ ...s, inlinedCallee: { ...s.inlinedCallee, body: foldBlock(s.inlinedCallee.body) } });
          continue;
        }
      }
      out.push(s);
    }
    return makeBlock(out, getBlockResults(block), isMultiBlock(block));
  }
  frame.body = foldBlock(frame.body);
}

// ============================================================================
// Pass C: Exact signed truncating remainder pattern recognition
//   1. sub(x, mul(div(x, 2^k), 2^k)) -> rem_pow2
//   2. mul(div(x, c), c) with |c| >= 2 -> infallibleMul
//   3. Dynamic sub(a, mul(div(a, b), b)) -> div(isRem: true) taking edx directly
// ============================================================================
function rewriteRemPatterns(frame, opts) {
  if (!opts.remPattern && !opts.remDynOpt) return;
  const consts = new Map();
  const aliases = new Map();
  const defStep = new Map();
  const defBlock = new Map();
  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const getConst = s => {
    const r = resolve(s);
    if (r < 0) return null;
    return consts.has(r) ? consts.get(r) : null;
  };
  function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'const') consts.set(s.out, s.value | 0);
      else if (s.op === 'copy' && (s.left >= 0 || isLoopSentinel(s.left))) aliases.set(s.out, resolve(s.left));
      else if (s.op === 'if') { collect(s.yes); collect(s.no); }
      else if (s.op === 'repeat' && s.inlinedCallee) collect(s.inlinedCallee.body);
      for (const o of getStepOuts(s)) { defStep.set(o, s); defBlock.set(o, b); }
    }
  }
  collect(frame.body);

  const uses = new Map();
  const addUse = s => { const r = resolve(s); if (r < 0) return; uses.set(r, (uses.get(r) || 0) + 1); };
  function count(b) {
    for (const s of b.steps) {
      if (META_OPS.has(s.op) || s.op === 'length' || s.op === 'trap_limit') continue;
      if (s.op === 'byte') addUse(s.right);
      else if (s.op === 'not') addUse(s.left);
      else if (s.op === 'repeat') {
        addUse(s.count); addUse(s.count);
        for (const sd of getRepeatSeeds(s)) addUse(sd);
        if (s.inlinedCallee) count(s.inlinedCallee.body);
      } else if (s.op === 'call') { for (const a of s.args) addUse(a); }
      else if (s.op === 'if') { addUse(s.left); count(s.yes); count(s.no); }
      else { addUse(s.left); addUse(s.right); }
    }
    for (const r of getBlockResults(b)) addUse(r);
  }
  count(frame.body);

  const deadSteps = new Set();
  const remReplacements = new Map();
  const mulSafeSteps = new Set();
  const dynRemDivSteps = new Set();

  function scan(b) {
    for (const s of b.steps) {
      if (s.op === 'if') { scan(s.yes); scan(s.no); continue; }
      if (s.op === 'repeat' && s.inlinedCallee) { scan(s.inlinedCallee.body); continue; }
      if (opts.remPattern && s.op === 'mul') {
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
            opts.remPattern &&
            dc !== null && isPow2(dc) && dc >= 2 && dc <= (1 << 30) &&
            ddef && ddef.op === 'div' && getConst(ddef.right) === dc &&
            resolve(ddef.left) === resolve(s.left) &&
            uses.get(resolve(mdef.out)) === 1 &&
            uses.get(resolve(ddef.out)) === 1
          ) {
            deadSteps.add(ddef);
            deadSteps.add(mdef);
            remReplacements.set(s, { op: 'rem_pow2', x: resolve(s.left), d: dc, k: ctz32(dc), cost: s.cost, out: s.out });
            continue;
          }
          // Dynamic remainder fusion: sub(a, mul(div(a, b), b)) where b is not a positive const
          // (positive const b is faster via divMagic + imul + sub than 40-cycle hardware idiv).
          if (
            opts.remDynOpt &&
            ddef && ddef.op === 'div' &&
            defBlock.get(ddef.out) === b && defBlock.get(mdef.out) === b &&
            resolve(ddef.left) === resolve(s.left) &&
            resolve(ddef.right) === resolve(mdef.right) &&
            uses.get(resolve(mdef.out)) === 1 &&
            uses.get(resolve(ddef.out)) === 1
          ) {
            const bConst = getConst(ddef.right);
            if (bConst === null || bConst === 0 || bConst === -1) {
              dynRemDivSteps.add(ddef);
              deadSteps.add(mdef);
              remReplacements.set(s, { op: 'copy', cost: s.cost, left: ddef.out, out: s.out });
            }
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
      if (dynRemDivSteps.has(s)) { out.push({ ...s, isRem: true }); continue; }
      if (s.op === 'if') { out.push({ ...s, yes: apply(s.yes), no: apply(s.no) }); continue; }
      if (s.op === 'repeat' && s.inlinedCallee) {
        out.push({ ...s, inlinedCallee: { ...s.inlinedCallee, body: apply(s.inlinedCallee.body) } });
        continue;
      }
      if (mulSafeSteps.has(s)) { out.push({ ...s, infallibleMul: true }); continue; }
      out.push(s);
    }
    return makeBlock(out, getBlockResults(b), isMultiBlock(b));
  }
  frame.body = apply(frame.body);
}

// ============================================================================
// Pass C2: Scoped Pure SSA Common Subexpression Elimination (fuel-preserving!)
// Eliminates redundant dominating pure evaluations (e.g. mid in sqrtStep,
// div(acc, 1000) & byte(input(), i) in csv) while keeping exact s.cost charges.
// Never CSEs cheap flag-fused booleans (eq/lt/not).
// ============================================================================
function cseFrame(frame, opts) {
  if (!opts.cse) return;
  const consts = new Map();
  const aliases = new Map();
  const paramOf = new Map();
  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const keyOf = s => {
    const r = resolve(s);
    if (r >= 0 && consts.has(r)) return 'c:' + consts.get(r);
    if (r >= 0 && paramOf.has(r)) return 'p:' + paramOf.get(r);
    return 's:' + r;
  };

  function walk(block, outerExprs) {
    const exprs = new Map(outerExprs);
    const out = [];
    for (const s of block.steps) {
      if (s.op === 'const') {
        consts.set(s.out, s.value | 0);
        out.push(s);
        continue;
      }
      if (s.op === 'param') {
        paramOf.set(s.out, s.param);
        out.push(s);
        continue;
      }
      if (s.op === 'copy') {
        if (s.left >= 0 || isLoopSentinel(s.left)) aliases.set(s.out, resolve(s.left));
        out.push(s);
        continue;
      }
      if (s.op === 'if') {
        out.push({ ...s, yes: walk(s.yes, exprs), no: walk(s.no, exprs) });
        continue;
      }
      if (s.op === 'repeat') {
        if (s.inlinedCallee) {
          // Fresh expr map inside repeat body so loop-local CSE never extends live ranges outside.
          out.push({ ...s, inlinedCallee: { ...s.inlinedCallee, body: walk(s.inlinedCallee.body, new Map()) } });
        } else {
          out.push(s);
        }
        continue;
      }
      if (s.op === 'call') {
        // Avoid spilling trivial add/sub values across a call site.
        for (const [k] of exprs) {
          if (k.startsWith('add:') || k.startsWith('sub:')) exprs.delete(k);
        }
        out.push(s);
        continue;
      }
      let key = null;
      if (s.op === 'byte') {
        key = 'byte:' + keyOf(s.right);
      } else if (s.op === 'length') {
        key = 'len';
      } else if (s.op === 'add' || s.op === 'mul') {
        const ka = keyOf(s.left), kb = keyOf(s.right);
        key = s.op + ':' + (ka <= kb ? ka + ',' + kb : kb + ',' + ka);
      } else if (s.op === 'sub') {
        key = 'sub:' + keyOf(s.left) + ',' + keyOf(s.right);
      } else if (s.op === 'div') {
        key = (s.isRem ? 'rem_dyn:' : 'div:') + keyOf(s.left) + ',' + keyOf(s.right);
      } else if (s.op === 'rem_pow2') {
        key = 'rem2:' + keyOf(s.x) + ',' + s.k;
      }
      if (key !== null) {
        if (exprs.has(key)) {
          const prev = exprs.get(key);
          aliases.set(s.out, prev);
          out.push({ op: 'copy', cost: s.cost, left: prev, out: s.out });
          continue;
        }
        exprs.set(key, s.out);
      }
      out.push(s);
    }
    return makeBlock(out, getBlockResults(block), isMultiBlock(block));
  }
  frame.body = walk(frame.body, new Map());
}

// ============================================================================
// Pass D + Pass 2 + Pass 3: Sound 32-bit interval analysis, symbolic len &
// repeat(length(input)) in-bounds proof, nonZero/notNegOne divisor proofs,
// diverges-aware range joins, and range-driven constant-if folding.
// ============================================================================
const I32_MIN = -2147483648;
const I32_MAX = 2147483647;
const TOP_RANGE = [I32_MIN, I32_MAX];
const LEN_SYM = -200;        // canonical symbolic key for length(input)
const LOOP_LEN_BOUND = -201; // boolean flag in env: loop index -101 is proven < length(input)
const NON_ZERO_SYM = -202;   // Set of canonical slots proven != 0
const NOT_NEG1_SYM = -203;   // Set of canonical slots proven != -1
const clampRange = (lo, hi) => [Math.max(I32_MIN, lo), Math.min(I32_MAX, hi)];
const joinRange = (a, b) => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];

function analyzeRangesAndFold(frame, opts) {
  if (!opts.rangeOpt && !opts.lenAndBoundsOpt && !opts.constIfFold) return;
  const aliases = new Map();
  const defStep = new Map();
  const lenOrigin = new Set();
  const loopIdxOrigin = new Set([LOOP_IDX_SLOT]);

  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const paramSym = p => -(300 + p);
  function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'copy' && (s.left >= 0 || isLoopSentinel(s.left))) {
        const r = resolve(s.left);
        aliases.set(s.out, r);
        if (r === LOOP_IDX_SLOT) loopIdxOrigin.add(s.out);
      } else if (s.op === 'param') {
        aliases.set(s.out, paramSym(s.param));
      } else if (s.op === 'length') {
        lenOrigin.add(s.out);
      } else if (s.op === 'if') {
        collect(s.yes);
        collect(s.no);
      } else if (s.op === 'repeat' && s.inlinedCallee) {
        collect(s.inlinedCallee.body);
      }
      for (const o of getStepOuts(s)) defStep.set(o, s);
    }
  }
  collect(frame.body);

  const isLenSlot = s => s >= 0 && lenOrigin.has(resolve(s));
  const isLoopIdxSlot = s => resolve(s) === LOOP_IDX_SLOT || (s >= 0 && loopIdxOrigin.has(resolve(s)));

  function cloneEnv(env) {
    const ne = new Map(env);
    ne.set(NON_ZERO_SYM, new Set(env.get(NON_ZERO_SYM)));
    ne.set(NOT_NEG1_SYM, new Set(env.get(NOT_NEG1_SYM)));
    return ne;
  }

  function getR(env, slot) {
    const r = resolve(slot);
    if (r < 0) return env.get(r) || TOP_RANGE;
    if (opts.lenAndBoundsOpt && lenOrigin.has(r)) return env.get(LEN_SYM) || [0, 256];
    return env.get(r) || TOP_RANGE;
  }

  function setR(env, slot, range) {
    const r = resolve(slot);
    env.set(r, range);
    if (r >= 0 && opts.lenAndBoundsOpt && lenOrigin.has(r)) {
      const cur = env.get(LEN_SYM) || [0, 256];
      env.set(LEN_SYM, clampRange(Math.max(cur[0], range[0]), Math.min(cur[1], range[1])));
    }
  }

  function refineCond(env, condSlot, truth) {
    const rc = resolve(condSlot);
    if (rc < 0) return;
    const condDef = defStep.get(rc);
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
        if (rr[1] < I32_MAX) setR(env, lSlot, clampRange(lr[0], Math.min(lr[1], rr[1] - 1)));
        if (lr[0] > I32_MIN) setR(env, rSlot, clampRange(Math.max(rr[0], lr[0] + 1), rr[1]));
      } else {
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
        if (rr[0] === rr[1]) {
          const c = rr[0];
          if (c === 0) env.get(NON_ZERO_SYM).add(lSlot);
          if (c === -1) env.get(NOT_NEG1_SYM).add(lSlot);
          if (lr[0] === c && lr[0] < lr[1]) setR(env, lSlot, [c + 1, lr[1]]);
          else if (lr[1] === c && lr[0] < lr[1]) setR(env, lSlot, [lr[0], c - 1]);
        }
        if (lr[0] === lr[1]) {
          const c = lr[0];
          if (c === 0) env.get(NON_ZERO_SYM).add(rSlot);
          if (c === -1) env.get(NOT_NEG1_SYM).add(rSlot);
          if (rr[0] === c && rr[0] < rr[1]) setR(env, rSlot, [c + 1, rr[1]]);
          else if (rr[1] === c && rr[0] < rr[1]) setR(env, rSlot, [rr[0], c - 1]);
        }
      }
    }
  }

  function proveCondConst(env, condSlot) {
    const r = resolve(condSlot);
    if (r < 0) return null;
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
    const env = cloneEnv(outerEnv);
    const outSteps = [];
    let diverges = false;
    for (const s of block.steps) {
      if (s.op === 'charge') { outSteps.push(s); continue; }
      if (s.op === 'trap_limit') {
        diverges = true;
        outSteps.push(s);
        continue;
      }
      if (s.op === 'const') {
        env.set(s.out, [s.value | 0, s.value | 0]);
        outSteps.push(s);
        continue;
      }
      if (s.op === 'length') {
        env.set(s.out, opts.lenAndBoundsOpt ? (env.get(LEN_SYM) || [0, 256]) : [0, 256]);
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
        const lr = getR(env, s.left);
        if (isLoopSentinel(resolve(s.left))) {
          env.set(s.out, lr);
        } else {
          env.set(resolve(s.out), lr);
        }
        outSteps.push(s);
        continue;
      }
      if (s.op === 'param') {
        outSteps.push(s);
        continue;
      }
      if (s.op === 'input' || s.op === 'call') {
        for (const o of getStepOuts(s)) env.set(o, TOP_RANGE);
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
        const rb = resolve(s.right);
        s.lhsRange = a;
        if (opts.remDynOpt) {
          if (b[0] === 0 && b[1] === 0) {
            diverges = true;
          } else {
            if (b[0] > 0 || b[1] < 0 || env.get(NON_ZERO_SYM).has(rb)) s.noDivZero = true;
            if (b[0] > -1 || b[1] < -1 || env.get(NOT_NEG1_SYM).has(rb) || a[0] > I32_MIN) s.noDivOverflow = true;
            if (s.noDivZero && s.noDivOverflow) s.infallibleDiv = true;
          }
        }
        if (s.isRem) {
          env.set(s.out, [I32_MIN + 1, I32_MAX]);
        } else if (b[0] === b[1] && b[0] > 0) {
          const d = b[0];
          env.set(s.out, [Math.trunc(a[0] / d), Math.trunc(a[1] / d)]);
        } else if (b[0] === b[1] && b[0] <= -2) {
          const d = b[0];
          env.set(s.out, [Math.trunc(a[1] / d), Math.trunc(a[0] / d)]);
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
            if (taken.diverges) diverges = true;
            const outs = getStepOuts(s);
            for (let j = 0; j < outs.length; j++) {
              const tr = taken.results[j];
              outSteps.push({ op: 'copy', cost: 0, left: tr, out: outs[j] });
              if (tr >= 0 || isLoopSentinel(tr)) aliases.set(outs[j], resolve(tr));
              env.set(outs[j], taken.ranges[j]);
            }
            continue;
          }
        }
        const yesEnv = cloneEnv(env);
        const noEnv = cloneEnv(env);
        if (opts.rangeOpt || opts.lenAndBoundsOpt) {
          refineCond(yesEnv, s.left, true);
          refineCond(noEnv, s.left, false);
        }
        const yRes = walk(s.yes, yesEnv);
        const nRes = walk(s.no, noEnv);
        const outs = getStepOuts(s);
        if (yRes.diverges && nRes.diverges) {
          diverges = true;
          for (const o of outs) env.set(o, TOP_RANGE);
        } else if (yRes.diverges) {
          for (let j = 0; j < outs.length; j++) env.set(outs[j], nRes.ranges[j]);
        } else if (nRes.diverges) {
          for (let j = 0; j < outs.length; j++) env.set(outs[j], yRes.ranges[j]);
        } else {
          for (let j = 0; j < outs.length; j++) env.set(outs[j], joinRange(yRes.ranges[j], nRes.ranges[j]));
        }
        const multi = !!s.outs;
        const yBlk = makeBlock(yRes.steps, yRes.results, multi);
        const nBlk = makeBlock(nRes.steps, nRes.results, multi);
        if (yRes.knownAccConsts) yBlk.knownAccConsts = yRes.knownAccConsts;
        if (nRes.knownAccConsts) nBlk.knownAccConsts = nRes.knownAccConsts;
        outSteps.push({ ...s, yes: yBlk, no: nBlk });
        continue;
      }
      if (s.op === 'repeat') {
        const countR = getR(env, s.count);
        if (opts.lenAndBoundsOpt && countR[0] >= 0 && countR[1] <= MAX_REPEAT) {
          s.noBadCount = true;
        }
        if (s.inlinedCallee) {
          const loopEnv = cloneEnv(env);
          const idxHi = countR[1] > 0 ? Math.min(MAX_REPEAT - 1, countR[1] - 1) : 0;
          loopEnv.set(LOOP_IDX_SLOT, [0, idxHi]);
          if (opts.lenAndBoundsOpt && isLenSlot(s.count)) {
            loopEnv.set(LOOP_LEN_BOUND, true);
          }
          const bodyRes = walk(s.inlinedCallee.body, loopEnv);
          const bMulti = isMultiBlock(s.inlinedCallee.body);
          const bBlk = makeBlock(bodyRes.steps, bodyRes.results, bMulti);
          if (bodyRes.knownAccConsts) bBlk.knownAccConsts = bodyRes.knownAccConsts;
          outSteps.push({
            ...s,
            inlinedCallee: { ...s.inlinedCallee, body: bBlk },
          });
        } else {
          outSteps.push(s);
        }
        for (const o of getStepOuts(s)) env.set(o, TOP_RANGE);
        continue;
      }
      outSteps.push(s);
    }
    const results = getBlockResults(block);
    // Record singleton known values of accumulator(s) at block end (e.g. state==0 on utf8 ASCII leaf!)
    let knownAccConsts = null;
    if (opts.loopOptV4) {
      for (const [k, v] of env) {
        if (isAccSlot(k) && v[0] === v[1]) {
          if (!knownAccConsts) knownAccConsts = new Map();
          knownAccConsts.set(k, v[0]);
        }
      }
    }
    return {
      steps: outSteps,
      results,
      ranges: results.map(r => getR(env, r)),
      diverges,
      knownAccConsts,
    };
  }

  const initEnv = new Map();
  initEnv.set(NON_ZERO_SYM, new Set());
  initEnv.set(NOT_NEG1_SYM, new Set());
  if (opts.lenAndBoundsOpt) initEnv.set(LEN_SYM, [0, 256]);
  const res = walk(frame.body, initEnv);
  frame.body = makeBlock(res.steps, res.results, isMultiBlock(frame.body));
}

// ============================================================================
// Pass 5a: Exact Deferred Fuel Sinking across infallible `if` trees
// Pushes infallible fuel down past branch tests to leaves / first fallible op,
// factoring shared exit fuel across convergent branches AND equal-cost pure
// leaf pairs so EVERY path executes 1 check while keeping code dense!
// ============================================================================
function sinkFuelInFrame(frame, opts) {
  if (!opts.fuelSink) return;
  const consts = new Map();
  const aliases = new Map();
  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const getConstVal = s => {
    const r = resolve(s);
    if (r < 0) return null;
    return consts.has(r) ? consts.get(r) : null;
  };
  (function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'const') consts.set(s.out, s.value | 0);
      else if (s.op === 'copy' && (s.left >= 0 || isLoopSentinel(s.left))) aliases.set(s.out, resolve(s.left));
      else if (s.op === 'if') { collect(s.yes); collect(s.no); }
      else if (s.op === 'repeat' && s.inlinedCallee) collect(s.inlinedCallee.body);
    }
  })(frame.body);

  const isInfallible = s => {
    if (BASE_INFALLIBLE.has(s.op)) return true;
    if (opts.rangeOpt && s.noOverflow) return true;
    if (opts.lenAndBoundsOpt && s.op === 'byte' && s.inBounds) return true;
    if (opts.remDynOpt && s.op === 'div' && s.infallibleDiv) return true;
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

  // Returns { rem: number|null (null = unconditionally diverges), pure: boolean (no fallible op or flush occurred) }.
  function sinkBlock(block, inherited, isRoot) {
    let pending = inherited;
    let pure = true;
    const steps = block.steps;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s.cost) {
        pending += s.cost;
        s.cost = 0;
      }
      if (s.op === 'if') {
        const yRes = sinkBlock(s.yes, pending, false);
        const nRes = sinkBlock(s.no, pending, false);
        pending = 0;
        if (yRes.rem === null && nRes.rem === null) {
          return { rem: null, pure: false };
        }
        if (yRes.rem === null) {
          pending = nRes.rem;
          pure = false;
        } else if (nRes.rem === null) {
          pending = yRes.rem;
          pure = false;
        } else {
          const hasMoreAfter = steps.slice(i + 1).some(t => !META_OPS.has(t.op) || (t.cost || 0) > 0);
          if (hasMoreAfter) {
            const common = Math.min(yRes.rem, nRes.rem);
            if (yRes.rem > common) { s.yes.steps.push({ op: 'charge', cost: yRes.rem - common }); pure = false; }
            if (nRes.rem > common) { s.no.steps.push({ op: 'charge', cost: nRes.rem - common }); pure = false; }
            pure = pure && yRes.pure && nRes.pure;
            pending = common;
          } else if (yRes.pure && nRes.pure && yRes.rem > 0 && yRes.rem === nRes.rem) {
            // Equal-cost completely pure leaf `if`: charge ONCE right before `if`!
            // Executes 1 check AND emits 1 check (no duplicate sub+jb across arms!).
            s.cost = yRes.rem;
            pending = 0;
            pure = false;
          } else {
            if (yRes.rem > 0) s.yes.steps.push({ op: 'charge', cost: yRes.rem });
            if (nRes.rem > 0) s.no.steps.push({ op: 'charge', cost: nRes.rem });
            pending = 0;
            pure = false;
          }
        }
        continue;
      }
      if (s.op === 'repeat') {
        if (pending > 0) { s.cost = pending; pending = 0; }
        pure = false;
        if (s.inlinedCallee) {
          const rRes = sinkBlock(s.inlinedCallee.body, 0, true);
          if (rRes.rem !== null && rRes.rem > 0) {
            s.inlinedCallee.body.steps.push({ op: 'charge', cost: rRes.rem });
          }
        }
        continue;
      }
      if (s.op === 'trap_limit' || (s.op === 'div' && getConstVal(s.right) === 0)) {
        if (pending > 0) { s.cost = pending; pending = 0; }
        return { rem: null, pure: false };
      }
      if (!isInfallible(s)) {
        if (pending > 0) { s.cost = pending; pending = 0; }
        pure = false;
      }
    }
    if (isRoot && pending > 0) {
      steps.push({ op: 'charge', cost: pending });
      pending = 0;
      pure = false;
    }
    return { rem: pending, pure };
  }

  sinkBlock(frame.body, 0, true);
}

// ============================================================================
// Pass 5b: Bottom-up exact-fuel hoisting across infallible `if` trees
// (used when opts.fuelSink is disabled for ablation)
// ============================================================================
function hoistFuelInFrame(frame, opts) {
  if (!opts.fuelHoist || opts.fuelSink) return;
  const consts = new Map();
  const aliases = new Map();
  const resolve = s => {
    let cur = s;
    while (aliases.has(cur)) cur = aliases.get(cur);
    return cur;
  };
  const getConstVal = s => {
    const r = resolve(s);
    if (r < 0) return null;
    return consts.has(r) ? consts.get(r) : null;
  };
  (function collect(b) {
    for (const s of b.steps) {
      if (s.op === 'const') consts.set(s.out, s.value | 0);
      else if (s.op === 'copy' && (s.left >= 0 || isLoopSentinel(s.left))) aliases.set(s.out, resolve(s.left));
      else if (s.op === 'if') { collect(s.yes); collect(s.no); }
      else if (s.op === 'repeat' && s.inlinedCallee) collect(s.inlinedCallee.body);
    }
  })(frame.body);

  const isInfallible = s => {
    if (BASE_INFALLIBLE.has(s.op)) return true;
    if (opts.rangeOpt && s.noOverflow) return true;
    if (opts.lenAndBoundsOpt && s.op === 'byte' && s.inBounds) return true;
    if (opts.remDynOpt && s.op === 'div' && s.infallibleDiv) return true;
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

function findReachableFrames(frames, entryId, opts, isMultiFrame = null) {
  const seen = new Set();
  const stack = [entryId];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const forceCallRepeat = isMultiFrame && isMultiFrame[id];
    (function walk(b) {
      for (const s of b.steps) {
        if (s.op === 'call') stack.push(s.callee);
        else if (s.op === 'repeat') {
          if (forceCallRepeat || !s.inlinedCallee || !opts.repeatRegs) stack.push(s.callee);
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
  const debugEvent = ev => { flush(); items.push({ k: 'dbg', ev }); };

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

    // Pass 17a: Jump-to-jump threading (jmp T1 -> T1: jmp T2 becomes jmp T2; same for jcc & tbl4).
    if (opts.jumpThread) {
      const lblIdx = new Map();
      for (let i = 0; i < items.length; i++) {
        if (items[i].k === 'lbl') lblIdx.set(items[i].n, i);
      }
      const forwardOf = new Map();
      for (const [lbl, idx] of lblIdx) {
        let j = idx + 1;
        while (j < items.length && (items[j].k === 'lbl' || items[j].k === 'dbg')) j++;
        if (j < items.length && items[j].k === 'jmp') {
          forwardOf.set(lbl, items[j].t);
        }
      }
      const threadTarget = t => {
        let cur = t;
        const seen = new Set();
        while (forwardOf.has(cur) && !seen.has(cur)) {
          seen.add(cur);
          cur = forwardOf.get(cur);
        }
        return cur;
      };
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.k === 'jmp' || it.k === 'jcc' || it.k === 'tbl4') {
          it.t = threadTarget(it.t);
        }
      }
    }

    // Fallthrough jump elimination: jmp T followed only by labels containing T.
    const active = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.k === 'jmp') {
        let fallsThrough = false;
        for (let j = i + 1; j < items.length; j++) {
          if (items[j].k === 'dbg') continue;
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
        else if (it.k === 'dbg') { /* zero-byte debug marker */ }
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
    const debugEvents = [];
    for (let i = 0; i < active.length; i++) {
      const it = active[i];
      if (it.k === 'lbl') continue;
      if (it.k === 'dbg') { debugEvents.push({ off: it._off, ...it.ev }); continue; }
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
    return { text: Buffer.from(out), codeEnd: labelOff.get(codeEndLbl), debugEvents };
  }

  const tableCount = () => tables.length;
  const truncateTables = n => { tables.length = n; };

  return { raw, emit, word, mark, jmp, jcc, call, ripLeaRcx, alignCode, debugEvent, addJumpTable, tableCount, truncateTables, snapshot, appendItems, finalize };
}

// ============================================================================
// Main encoder
// ============================================================================
function encodeLinuxX64OptV3(origFrames, userOpts = {}, debugCollector = null) {
  const profileOpt = userOpts.profile !== undefined ? { profile: userOpts.profile } : undefined;
  const limits = resolveLimits(profileOpt);
  const maxText = limits === EXTENDED_LIMITS ? MAX_TEXT_EXTENDED : MAX_TEXT;
  const optCopy = { ...userOpts };
  delete optCopy.profile;
  const opts = { ...DEFAULT_OPTS, ...optCopy };
  const frames = inlineFrames(origFrames, opts);
  const isMultiFrame = frames.map(f => frameNeedsMultiFallback(f, opts));
  for (let i = 0; i < frames.length; i++) {
    if (isMultiFrame[i]) continue;
    foldFrame(frames[i], opts);
    rewriteRemPatterns(frames[i], opts);
    cseFrame(frames[i], opts);
    analyzeRangesAndFold(frames[i], opts);
    sinkFuelInFrame(frames[i], opts);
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
    ? findReachableFrames(frames, entryId, opts, isMultiFrame)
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
  const movMemImm = (disp, imm) => {
    raw(0xc7);
    emitModrmDisp(0, disp);
    word(imm | 0);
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
  const incReg = dst => {
    emitRex(0, 0, 0, rExt(dst));
    raw(0xff, 0xc0 | rCode(dst));
  };
  const decReg = dst => {
    emitRex(0, 0, 0, rExt(dst));
    raw(0xff, 0xc8 | rCode(dst));
  };
  const imulRegRegImm = (dst, src, imm) => {
    imm = imm | 0;
    emitRex(0, rExt(dst), 0, rExt(src));
    if (isImm8(imm)) raw(0x6b, 0xc0 | (rCode(dst) << 3) | rCode(src), imm & 255);
    else { raw(0x69, 0xc0 | (rCode(dst) << 3) | rCode(src)); word(imm); }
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
      imulRegRegImm(dst, dst, imm);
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

  function emitDivNegConst(d, lhsRange = null) {
    // d <= -2: never divides by 0 or overflows INT_MIN / -1.
    if (d === I32_MIN) {
      // x / -2147483648 == (x == -2147483648) ? 1 : 0
      emit('3d000000800f94c00fb6c0');
      return;
    }
    emitDivPosConst(-d, lhsRange);
    emit('f7d8'); // neg eax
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

  // Analyze & encode a scalar-returning frame (including frames with multi-output `if`s
  // and inlined multi-output `repeat` loops under multiSroaOpt).
  function encodeFrame(id, frame, isInlinedEntry = false, entryExtraCallee = []) {
    const defs = new Map();
    const aliases = new Map();
    const resolve = slot => {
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
        else if (s.op === 'copy' && (s.left >= 0 || isLoopSentinel(s.left))) aliases.set(s.out, resolve(s.left));
        else if (s.op === 'if') { collectDefs(s.yes); collectDefs(s.no); }
        else if (s.op === 'repeat' && s.inlinedCallee) collectDefs(s.inlinedCallee.body);
      }
    })(frame.body);

    const getConstVal = slot => {
      const r = resolve(slot);
      if (r < 0) return null;
      const d = defs.get(r);
      return d && d.kind === 'const' ? d.value : null;
    };

    const isStepInfallible = s => {
      if (BASE_INFALLIBLE.has(s.op)) return true;
      if (opts.rangeOpt && s.noOverflow) return true;
      if (opts.lenAndBoundsOpt && s.op === 'byte' && s.inBounds) return true;
      if (opts.remDynOpt && s.op === 'div' && s.infallibleDiv) return true;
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

    // Strictly mirrors the non-idiv fast paths in emitSingleStep so edx liveness is always exact.
    const divAvoidsIdiv = (s, d) => {
      if (d === null) return false;
      if (opts.remDynOpt && (d === 0 || d === -1)) return true;
      if (opts.divMagic && !s.isRem && (d >= 1 || (opts.remDynOpt && d <= -2))) return true;
      return false;
    };

    let frameHasCall = false, frameHasRepeat = false, frameHasRealIdiv = false;
    const repeatUsesLoopIdx = new Map(); // repeatStep -> boolean
    (function scanFrameProps(block) {
      for (const s of block.steps) {
        if (s.op === 'call') frameHasCall = true;
        else if (s.op === 'repeat') {
          frameHasRepeat = true;
          if (!s.inlinedCallee) frameHasCall = true;
          else scanFrameProps(s.inlinedCallee.body);
        } else if (s.op === 'div') {
          const d = getConstVal(s.right);
          if (!divAvoidsIdiv(s, d)) frameHasRealIdiv = true;
        } else if (s.op === 'if') {
          scanFrameProps(s.yes);
          scanFrameProps(s.no);
        }
      }
    })(frame.body);

    // Count canonical uses of every non-pure slot, track loop-index usage per repeat,
    // and track which params are live inside or after any repeat loop.
    const uses = new Map();
    const paramUses = new Map();
    const paramsLiveInOrAfterRepeat = new Set();
    let activeRepeatScan = null;
    let sawRepeatDuringScan = false;

    const addUse = slot => {
      const r = resolve(slot);
      if (r === LOOP_IDX_SLOT) {
        if (activeRepeatScan) repeatUsesLoopIdx.set(activeRepeatScan, true);
        return;
      }
      if (r < 0) return;
      if (defs.has(r)) {
        const d = defs.get(r);
        if (d.kind === 'param') {
          paramUses.set(d.param, (paramUses.get(d.param) || 0) + 1);
          if (sawRepeatDuringScan || activeRepeatScan) paramsLiveInOrAfterRepeat.add(d.param);
        }
        return;
      }
      uses.set(r, (uses.get(r) || 0) + 1);
    };
    (function countUses(block) {
      for (const s of block.steps) {
        if (META_OPS.has(s.op) || s.op === 'length' || s.op === 'trap_limit') continue;
        if (s.op === 'byte') addUse(s.right);
        else if (s.op === 'not') addUse(s.left);
        else if (s.op === 'rem_pow2') addUse(s.x);
        else if (s.op === 'repeat') {
          addUse(s.count);
          if (!opts.repeatRegs) addUse(s.count);
          for (const sd of getRepeatSeeds(s)) addUse(sd);
          if (s.inlinedCallee) {
            const prevRep = activeRepeatScan;
            activeRepeatScan = s;
            repeatUsesLoopIdx.set(s, false);
            countUses(s.inlinedCallee.body);
            activeRepeatScan = prevRep;
          }
          sawRepeatDuringScan = true;
        } else if (s.op === 'call') { for (const a of s.args) addUse(a); }
        else if (s.op === 'if') {
          addUse(s.left);
          const before = sawRepeatDuringScan;
          countUses(s.yes);
          const afterYes = sawRepeatDuringScan;
          sawRepeatDuringScan = before;
          countUses(s.no);
          sawRepeatDuringScan = afterYes || sawRepeatDuringScan;
        } else { addUse(s.left); addUse(s.right); }
      }
      for (const r of getBlockResults(block)) addUse(r);
    })(frame.body);

    const stepDefMap = new Map();
    (function indexDefs(b) {
      for (const s of b.steps) {
        for (const o of getStepOuts(s)) stepDefMap.set(o, s);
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
      if (!opts.shortCircuitIf || s.op !== 'if' || s.outs) return false;
      if (!isBlockCompletelyInfallible(s.yes) || !isBlockCompletelyInfallible(s.no)) return false;
      const yr = getConstVal(s.yes.result);
      const nr = getConstVal(s.no.result);
      const yDef = resolve(s.yes.result) >= 0 ? findStepDef(s.yes, resolve(s.yes.result)) : null;
      const nDef = resolve(s.no.result) >= 0 ? findStepDef(s.no, resolve(s.no.result)) : null;
      const okVal = (c, d) =>
        c === 0 || c === 1 ||
        (d && (d.op === 'eq' || d.op === 'lt' || d.op === 'not' || d.op === 'if'));
      return okVal(yr, yDef) && okVal(nr, nDef);
    }

    function isDeadInfallible(s) {
      if (META_OPS.has(s.op) || s.op === 'if' || s.op === 'repeat' || s.op === 'call' || s.op === 'trap_limit') return false;
      const outs = getStepOuts(s);
      if (outs.length === 0) return false;
      for (const o of outs) {
        if ((uses.get(resolve(o)) || 0) !== 0) return false;
      }
      return isStepInfallible(s);
    }

    // Identify fused compare/not/rem_pow2/cond-if -> if steps, tail-forwarded multi-output ifs,
    // and single-use eax-forwarded steps.
    const fusedSteps = new Set();
    const fusedRemEq = new Map();
    const fusedCondByIf = new Map();   // if-step -> fused producer step (eq/lt/not/rem_eq/if)
    const noSpill = new Set();
    const threadedIfConds = new Map(); // if-step -> cond-if-step
    const tailForwardedIfs = new Set();

    function findNextRealIdx(steps, idx) {
      for (let j = idx + 1; j < steps.length; j++) {
        if (META_OPS.has(steps[j].op)) continue;
        if (isDeadInfallible(steps[j])) continue;
        return j;
      }
      return -1;
    }

    function hasTrailingCost(steps, idx) {
      for (let j = idx + 1; j < steps.length; j++) {
        if (steps[j].cost) return true;
      }
      return false;
    }

    function blockResultsMatchStepOuts(block, s) {
      const br = getBlockResults(block);
      const so = getStepOuts(s);
      if (br.length !== so.length) return false;
      for (let j = 0; j < br.length; j++) {
        if (resolve(br[j]) !== resolve(so[j])) return false;
      }
      return true;
    }

    function markTailForwarded(block) {
      const steps = block.steps;
      for (let i = steps.length - 1; i >= 0; i--) {
        const s = steps[i];
        if (META_OPS.has(s.op) || isDeadInfallible(s)) {
          if (s.cost) break;
          continue;
        }
        if (s.op === 'if' && blockResultsMatchStepOuts(block, s)) {
          const outs = getStepOuts(s);
          if (outs.every(o => (uses.get(resolve(o)) || 0) <= 1)) {
            tailForwardedIfs.add(s);
            for (const o of outs) noSpill.add(resolve(o));
            markTailForwarded(s.yes);
            markTailForwarded(s.no);
          }
        }
        break;
      }
    }

    function markLocalOpts(block) {
      const steps = block.steps;
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        if (s.op === 'if') { markLocalOpts(s.yes); markLocalOpts(s.no); }
        if (s.op === 'repeat' && s.inlinedCallee) {
          if (opts.multiSroaOpt || opts.loopOptV4) markTailForwarded(s.inlinedCallee.body);
          markLocalOpts(s.inlinedCallee.body);
        }
        if (META_OPS.has(s.op) || s.op === 'trap_limit') continue;
        if (s.op === 'repeat' && !opts.loopOptV4) continue;

        let r;
        if (s.outs) {
          // Multi-output inlined repeat with exactly 1 live output forwards that output in eax!
          if (!(s.op === 'repeat' && s.inlinedCallee && opts.loopOptV4)) continue;
          const liveOuts = s.outs.map(o => resolve(o)).filter(o => (uses.get(o) || 0) > 0);
          if (liveOuts.length !== 1) continue;
          r = liveOuts[0];
        } else {
          r = resolve(s.out);
        }
        if (uses.get(r) !== 1) continue;
        const nextIdx = findNextRealIdx(steps, i);
        if (nextIdx === -1) {
          const br = getBlockResults(block);
          if (br.filter(x => resolve(x) === r).length === 1) noSpill.add(r);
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
        } else if (next.op === 'repeat' && opts.loopOptV4 && next.inlinedCallee) {
          const seeds = getRepeatSeeds(next);
          const countMatch = resolve(next.count) === r;
          const seedMatches = seeds.filter(sd => resolve(sd) === r).length;
          if (countMatch && seedMatches === 0) {
            noSpill.add(r);
          } else if (!countMatch && seedMatches === 1) {
            const cc = getConstVal(next.count);
            const skipCountEax = (cc !== null && cc >= 1 && cc <= MAX_REPEAT) || (opts.lenAndBoundsOpt && next.noBadCount);
            if (skipCountEax) noSpill.add(r);
          }
        } else if (next.op === 'add' || next.op === 'sub' || next.op === 'mul' || next.op === 'div' || next.op === 'eq' || next.op === 'lt') {
          const leftR = resolve(next.left);
          const rightR = resolve(next.right);
          if (leftR === r && rightR !== r) noSpill.add(r);
          else if (rightR === r && leftR !== r && (next.op === 'add' || next.op === 'mul' || next.op === 'eq' || (next.op === 'sub' && getConstVal(next.left) === 0))) noSpill.add(r);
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
        } else if (s.op === 'if' && !s.outs) {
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

    // Determine exact repeat loop register requirements across all repeats in this frame.
    let maxRepeatArity = 0;
    let anyRepeatUsesIdx = false;
    let anyNonInlinedRepeat = false;
    let anyLoopBodyHasCall = false;
    let anyLoopBodyHasRealIdiv = false;
    function scanLoopBodyProps(b) {
      for (const s of b.steps) {
        if (s.op === 'call') anyLoopBodyHasCall = true;
        else if (s.op === 'repeat') {
          if (!s.inlinedCallee) anyLoopBodyHasCall = true;
          else scanLoopBodyProps(s.inlinedCallee.body);
        } else if (s.op === 'div') {
          const d = getConstVal(s.right);
          if (!divAvoidsIdiv(s, d)) anyLoopBodyHasRealIdiv = true;
        } else if (s.op === 'if') {
          scanLoopBodyProps(s.yes);
          scanLoopBodyProps(s.no);
        }
      }
    }
    (function scanRepeats(b) {
      for (const s of b.steps) {
        if (s.op === 'repeat') {
          const arity = s.outs ? s.outs.length : 1;
          if (arity > maxRepeatArity) maxRepeatArity = arity;
          if (!s.inlinedCallee) { anyNonInlinedRepeat = true; anyRepeatUsesIdx = true; anyLoopBodyHasCall = true; }
          else {
            if (repeatUsesLoopIdx.get(s)) anyRepeatUsesIdx = true;
            scanLoopBodyProps(s.inlinedCallee.body);
          }
        } else if (s.op === 'if') { scanRepeats(s.yes); scanRepeats(s.no); }
      }
    })(frame.body);

    // Build paramLoc first so we know which ARG_REGS are live across repeats.
    const stackParamBase = 16;
    const loopReservedRegs = new Set();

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
      } else {
        const disp = allocSpill();
        prologueMoves.push({ disp, src: inReg });
        paramLoc.set(p, { kind: 'mem', disp });
      }
    }

    // Allocate loop registers (acc[0..maxRepeatArity-1], plus idx & count or single cnt)!
    // Whenever all repeat bodies are call-free (even if outer frame has calls before/after!),
    // use caller-saved regs FIRST (eliminates callee-saved saves in decimalByte, dispatch, utf8, csv, gcd, pow, isqrt, decimalWidth!).
    const loopAccLocs = [];
    let loopIdxLoc = null;
    let loopCountLoc = null;
    const liveParamRegsAcrossRepeat = new Set();
    for (const p of paramsLiveInOrAfterRepeat) {
      const loc = paramLoc.get(p);
      if (loc && loc.kind === 'reg') liveParamRegsAcrossRepeat.add(loc.reg);
    }

    if (useRepeatRegs) {
      if (opts.loopOptV4 && !anyNonInlinedRepeat) {
        const loopPool = [];
        if (!anyLoopBodyHasCall) {
          for (const r of ['r8d', 'r9d', 'r10d', 'esi', 'edx']) {
            if (anyLoopBodyHasRealIdiv && r === 'edx') continue;
            if (liveParamRegsAcrossRepeat.has(r)) continue;
            loopPool.push(r);
          }
        }
        for (const r of ['ebx', 'r12d', 'r14d', 'r15d']) loopPool.push(r);
        let lcur = 0;
        const allocLoopLoc = () => {
          if (lcur < loopPool.length) {
            const r = loopPool[lcur++];
            loopReservedRegs.add(r);
            markCalleeUsed(r);
            return { kind: 'reg', reg: r };
          }
          return { kind: 'mem', disp: allocSpill() };
        };
        for (let j = 0; j < maxRepeatArity; j++) loopAccLocs.push(allocLoopLoc());
        if (anyRepeatUsesIdx) {
          loopIdxLoc = allocLoopLoc();
          loopCountLoc = allocLoopLoc();
        } else {
          // Countdown mode only needs ONE control register!
          loopCountLoc = allocLoopLoc();
        }
      } else {
        // Classic v3 repeat register assignment (ebx, r14d, r15d + r12d if arity > 1)
        markCalleeUsed('ebx');
        markCalleeUsed('r14d');
        markCalleeUsed('r15d');
        loopReservedRegs.add('ebx');
        loopReservedRegs.add('r14d');
        loopReservedRegs.add('r15d');
        loopAccLocs.push({ kind: 'reg', reg: 'ebx' });
        for (let j = 1; j < maxRepeatArity; j++) {
          if (j === 1) {
            markCalleeUsed('r12d');
            loopReservedRegs.add('r12d');
            loopAccLocs.push({ kind: 'reg', reg: 'r12d' });
          } else {
            loopAccLocs.push({ kind: 'mem', disp: allocSpill() });
          }
        }
        loopIdxLoc = { kind: 'reg', reg: 'r14d' };
        loopCountLoc = { kind: 'reg', reg: 'r15d' };
      }
    }

    const availCallee = CALLEE_REGS.filter(r => !loopReservedRegs.has(r));
    const calleeCursor = { i: 0 };
    const allocCallee = () => calleeCursor.i < availCallee.length ? availCallee[calleeCursor.i++] : null;

    // Rank remaining slots needing storage by use count.
    const needStorage = [];
    for (let s = 0; s < frame.slots.length; s++) {
      if (defs.has(s) || aliases.has(s) || noSpill.has(s) || !uses.has(s)) continue;
      needStorage.push({ slot: s, uses: uses.get(s) });
    }
    needStorage.sort((a, b) => b.uses - a.uses || a.slot - b.slot);

    const allowCallerPool = opts.hotLoopRegs
      ? (!frameHasCall && (opts.callerRegAlloc || opts.regAlloc))
      : (!frameHasCall && !frameHasRepeat && (opts.callerRegAlloc || opts.regAlloc));

    const freeCaller = allowCallerPool
      ? CALLER_POOL.filter(r => {
          if (frameHasRealIdiv && r === 'edx') return false;
          if (loopReservedRegs.has(r)) return false;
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
      const r = resolve(slot);
      if (r === LOOP_IDX_SLOT) return loopIdxLoc;
      if (isAccSlot(r)) return loopAccLocs[accSlotIndex(r)];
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

    const locOfOutSlot = slot => {
      const r = resolve(slot);
      if ((uses.get(r) || 0) === 0) return null; // dead output!
      if (slotReg.has(r)) return { kind: 'reg', reg: slotReg.get(r) };
      if (slotDisp.has(r)) return { kind: 'mem', disp: slotDisp.get(r) };
      return null;
    };

    const loadRegOp = (dst, op) => {
      if (op.kind === 'eax') movRegReg(dst, 'eax');
      else if (op.kind === 'reg') movRegReg(dst, op.reg);
      else if (op.kind === 'const') movRegImm(dst, op.value);
      else movRegMem(dst, op.disp);
    };
    const loadEaxOp = op => loadRegOp('eax', op);
    const loadEcxOp = op => loadRegOp('ecx', op);

    const storeLocFromReg = (loc, srcReg) => {
      if (loc.kind === 'reg') movRegReg(loc.reg, srcReg);
      else movMemReg(loc.disp, srcReg);
    };

    const sameLoc = (a, b) => {
      if (!a || !b) return false;
      if (a.kind === 'reg' && b.kind === 'reg') return a.reg === b.reg;
      if (a.kind === 'mem' && b.kind === 'mem') return a.disp === b.disp;
      return false;
    };

    // Cycle-safe parallel move: dstLocs[i] <- srcOps[i] simultaneously.
    // Skips null destinations (dead outputs) and no-op self moves.
    // Never clobbers a live `eax` source during Phase A (uses `ecx` as scratch for mem<-mem).
    function emitParallelMove(dstLocs, srcOps) {
      const pending = [];
      for (let i = 0; i < dstLocs.length; i++) {
        const dst = dstLocs[i];
        if (!dst) continue;
        let src = srcOps[i];
        if (src.kind === 'eax') src = { kind: 'reg', reg: 'eax' };
        if (sameLoc(dst, src)) continue;
        pending.push({ dst, src });
      }
      const emitOne = (dst, src, tmpReg) => {
        if (dst.kind === 'reg') {
          if (src.kind === 'reg') movRegReg(dst.reg, src.reg);
          else if (src.kind === 'const') movRegImm(dst.reg, src.value);
          else movRegMem(dst.reg, src.disp);
        } else {
          if (src.kind === 'reg') movMemReg(dst.disp, src.reg);
          else if (src.kind === 'const') movMemImm(dst.disp, src.value);
          else { movRegMem(tmpReg, src.disp); movMemReg(dst.disp, tmpReg); }
        }
      };
      // Phase A: emit all moves whose dst is not read by any remaining move.
      let progress = true;
      while (progress && pending.length > 0) {
        progress = false;
        for (let i = 0; i < pending.length; i++) {
          const d = pending[i].dst;
          let blocked = false;
          for (let j = 0; j < pending.length; j++) {
            if (j !== i && sameLoc(d, pending[j].src)) { blocked = true; break; }
          }
          if (!blocked) {
            emitOne(d, pending[i].src, 'ecx');
            pending.splice(i, 1);
            progress = true;
            break;
          }
        }
      }
      // Phase B: remaining moves are disjoint cycles (eax is guaranteed dead here).
      while (pending.length > 0) {
        const head = pending[0];
        // Save head.dst into ecx (head.dst is read by some cycle member!)
        const savedLoc = head.dst;
        if (savedLoc.kind === 'reg') movRegReg('ecx', savedLoc.reg);
        else movRegMem('ecx', savedLoc.disp);
        // Replace all reads of savedLoc with ecx
        for (const m of pending) {
          if (sameLoc(m.src, savedLoc)) m.src = { kind: 'reg', reg: 'ecx' };
        }
        // Now savedLoc is unblocked -> drain the broken cycle!
        let innerProgress = true;
        while (innerProgress && pending.length > 0) {
          innerProgress = false;
          for (let i = 0; i < pending.length; i++) {
            const d = pending[i].dst;
            let blocked = false;
            for (let j = 0; j < pending.length; j++) {
              if (j !== i && sameLoc(d, pending[j].src)) { blocked = true; break; }
            }
            if (!blocked) {
              emitOne(d, pending[i].src, 'eax');
              pending.splice(i, 1);
              innerProgress = true;
              break;
            }
          }
        }
      }
      eaxSlot = -1;
    }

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

    // Emit compare for `lt(a, b)` returning the x86 condition code for `a < b` being TRUE.
    // Under jumpThread, tightens `x < 128` -> `x <= 127` (3-byte imm8 vs 6-byte imm32) and
    // `-129 < x` -> `x >= -128` (exact for all int32_t!).
    function emitLtTrueCC(a, b) {
      if (opts.jumpThread) {
        if (b.kind === 'const' && b.value === 128 && a.kind !== 'const') {
          emitCmp(a, { kind: 'const', value: 127 });
          return CC.le;
        }
        if (a.kind === 'const' && a.value === -129 && b.kind !== 'const') {
          emitCmp(b, { kind: 'const', value: -128 });
          return CC.ge;
        }
      }
      const swapped = emitCmp(a, b);
      return swapped ? CC.g : CC.l;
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

    const canonEqKey = slot => {
      const r = resolve(slot);
      const d = defs.get(r);
      return d && d.kind === 'param' ? -(300 + d.param) : r;
    };

    // ------------------------------------------------------------------------
    // Pass 6 helper: Extract dense eq(x, c_i) switch chains (exact cumCost!)
    // ------------------------------------------------------------------------
    function extractEqChainFromBlock(block, startIdx, baseCost, matchBoolTail = false) {
      let targetSlot = -1;
      let targetKey = null;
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
        const lr = resolve(eqS.left), rr = resolve(eqS.right);
        if (lc === null && rc !== null && (lr >= 0 || isAccSlot(lr))) { xSlot = lr; cVal = rc; }
        else if (rc === null && lc !== null && (rr >= 0 || isAccSlot(rr))) { xSlot = rr; cVal = lc; }
        else break;
        const xKey = canonEqKey(xSlot);
        if (targetKey === null) { targetKey = xKey; targetSlot = xSlot; }
        else if (targetKey !== xKey) break;

        stepCost += eqS.cost || 0;
        const eqOut = resolve(eqS.out);
        if (uses.get(eqOut) !== 1) break;

        let k = j + 1;
        while (k < steps.length && (META_OPS.has(steps[k].op) || isDeadInfallible(steps[k]))) {
          stepCost += steps[k].cost || 0;
          k++;
        }
        if (matchBoolTail && k === steps.length && resolve(curBlock.result) === eqOut) {
          cases.push({ val: cVal, cumCost: cumCost + stepCost, boolResult: 1 });
          defaultBlock = { steps: [], result: -999, boolResult: 0 };
          defaultCost = cumCost + stepCost;
          break;
        }
        if (k >= steps.length) break;
        const ifS = steps[k];
        if (ifS.op !== 'if' || ifS.outs || resolve(ifS.left) !== eqOut) break;
        if (curBlock === block) {
          // Outer switch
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

    function emitJumpTableForValueChain(sw, isLoopBody, targetDests = null, tailLatchLbl = null) {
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
        emitBlock(c.yes, isLoopBody, targetDests, tailLatchLbl);
        if (!tailLatchLbl) jmp(endLbl);
      }
      mark(defaultLbl);
      eaxSlot = -1;
      emitFuel(sw.defaultCost - minFuel, lblLimit);
      emitBlock(sw.defaultBlock, isLoopBody, targetDests, tailLatchLbl);
      if (!tailLatchLbl) {
        mark(endLbl);
        eaxSlot = -1;
        if (!targetDests) emitStoreIfNeeded(sw.outerIf.out);
      }
    }

    // ------------------------------------------------------------------------
    // Pass 4 helper: Short-circuit control-flow threading for boolean `if`s
    // ------------------------------------------------------------------------
    function emitBoolBranch(block, trueLbl, falseLbl, extraExitCost, fallthrough, isLoopBody) {
      if (opts.jumpTables) {
        const sw = extractEqChainFromBlock(block, 0, 0, true);
        if (sw) {
          const tableLbl = Symbol('bswTbl');
          let minFuel = sw.defaultCost + extraExitCost;
          for (const c of sw.cases) {
            const fc = c.cumCost + extraExitCost;
            if (fc < minFuel) minFuel = fc;
          }
          emitFuel(minFuel, lblLimit);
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
              const innerTrue = f.op === 'eq'
                ? (emitCmp(opOf(f.left), opOf(f.right)), CC.e)
                : emitLtTrueCC(opOf(f.left), opOf(f.right));
              emitJumpByCC(INV_CC[innerTrue]);
            } else {
              emitTestCond(opOf(s.left));
              emitJumpByCC(CC.e);
            }
          } else {
            const tCC = s.op === 'eq'
              ? (emitCmp(opOf(s.left), opOf(s.right)), CC.e)
              : emitLtTrueCC(opOf(s.left), opOf(s.right));
            emitJumpByCC(tCC);
          }
          return;
        }
        if (isLastResult && s.op === 'if' && isThreadableBoolIf(s)) {
          let trailingCost = 0;
          for (let j = i + 1; j < steps.length; j++) trailingCost += steps[j].cost || 0;
          const totalExit = extraExitCost + trailingCost;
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
            else if (f.op === 'eq') { emitCmp(opOf(f.left), opOf(f.right)); jcc(CC.ne, altLbl); }
            else { const tCC = emitLtTrueCC(opOf(f.left), opOf(f.right)); jcc(INV_CC[tCC], altLbl); }
          } else {
            emitTestCond(opOf(s.left));
            jcc(CC.e, altLbl);
          }
          eaxSlot = -1;
          emitBoolBranch(s.yes, trueLbl, falseLbl, totalExit, 'none', isLoopBody);
          mark(altLbl);
          eaxSlot = -1;
          emitBoolBranch(s.no, trueLbl, falseLbl, totalExit, fallthrough, isLoopBody);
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
        if (cf.op === 'eq') { emitCmp(opOf(cf.left), opOf(cf.right)); jcc(CC.ne, altLbl); }
        else { const tCC = emitLtTrueCC(opOf(cf.left), opOf(cf.right)); jcc(INV_CC[tCC], altLbl); }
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

    // ------------------------------------------------------------------------
    // Pass 15 helper: Detect pure functional Fixed-Point Repeat Collapse
    // Checks if a top-level `if` of an inlined repeat body has an infallible,
    // loop-index-independent branch arm returning the exact unchanged accumulator(s).
    // ------------------------------------------------------------------------
    function analyzeFixedPointCollapse(repeatStep) {
      if (!opts.repeatCollapse || !repeatStep.inlinedCallee) return null;
      const body = repeatStep.inlinedCallee.body;
      const arity = repeatStep.inlinedCallee.arity || 1;
      const accSlots = [];
      for (let j = 0; j < arity; j++) accSlots.push(accSlotId(j));

      const depMemo = new Map();
      function dependsOnIdx(slot) {
        const r = resolve(slot);
        if (r === LOOP_IDX_SLOT) return true;
        if (r < 0) return false;
        if (depMemo.has(r)) return depMemo.get(r);
        depMemo.set(r, false);
        const def = stepDefMap.get(r);
        if (!def) return false;
        let dep = false;
        if (def.op === 'call' || def.op === 'repeat' || def.op === 'if') dep = true;
        else if (def.op === 'byte') dep = dependsOnIdx(def.right);
        else if (def.op === 'not' || def.op === 'copy') dep = dependsOnIdx(def.left);
        else if (def.op === 'rem_pow2') dep = dependsOnIdx(def.x);
        else if (def.left !== undefined) dep = dependsOnIdx(def.left) || (def.right !== undefined && dependsOnIdx(def.right));
        depMemo.set(r, dep);
        return dep;
      }

      const steps = body.steps;
      let prefixCost = 0;
      let ifIdx = -1;
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        prefixCost += s.cost || 0;
        if (s.op === 'if') { ifIdx = i; break; }
        if (!isStepInfallible(s)) return null;
        if (s.op === 'byte' && dependsOnIdx(s.right)) return null;
        if ((s.op === 'not' || s.op === 'copy') && dependsOnIdx(s.left)) return null;
        if (s.op === 'rem_pow2' && dependsOnIdx(s.x)) return null;
        if (s.left !== undefined && (dependsOnIdx(s.left) || (s.right !== undefined && dependsOnIdx(s.right)))) return null;
      }
      if (ifIdx === -1) return null;
      const ifS = steps[ifIdx];
      if (findNextRealIdx(steps, ifIdx) !== -1 || hasTrailingCost(steps, ifIdx)) return null;
      if (!blockResultsMatchStepOuts(body, ifS)) return null;
      if (dependsOnIdx(ifS.left)) return null;

      function checkIdentityArm(arm) {
        let armCost = 0;
        for (const st of arm.steps) {
          if (st.op === 'if' || st.op === 'call' || st.op === 'repeat' || !isStepInfallible(st)) return null;
          armCost += st.cost || 0;
        }
        const res = getBlockResults(arm);
        if (res.length !== arity) return null;
        for (let j = 0; j < arity; j++) {
          if (resolve(res[j]) !== accSlots[j]) return null;
        }
        return armCost;
      }

      const yesCost = checkIdentityArm(ifS.yes);
      if (yesCost !== null) {
        const K = prefixCost + yesCost;
        if (K > 0 && K * MAX_REPEAT <= I32_MAX) {
          return { ifIdx, ifS, collapseArm: 'yes', prefixCost, armCost: yesCost, K };
        }
      }
      const noCost = checkIdentityArm(ifS.no);
      if (noCost !== null) {
        const K = prefixCost + noCost;
        if (K > 0 && K * MAX_REPEAT <= I32_MAX) {
          return { ifIdx, ifS, collapseArm: 'no', prefixCost, armCost: noCost, K };
        }
      }
      return null;
    }

    // Helper: detect single-branch range-check pattern:
    //   if lt(x, loConst) { A } else { if lt(hiConst, x) { B } else { C } }
    // where x is in a register, loConst <= hiConst, and s.no has 0 cost before inner if.
    function matchRangeCheckIf(s, condStep) {
      if (!opts.jumpThread || !condStep || condStep.op !== 'lt') return null;
      const rc1 = getConstVal(condStep.right);
      if (rc1 === null) return null;
      const xSlot = resolve(condStep.left);
      if (xSlot < 0 && !isAccSlot(xSlot) && xSlot !== LOOP_IDX_SLOT) return null;
      const xOp = opOf(xSlot);
      if (xOp.kind !== 'reg') return null;

      const noSteps = s.no.steps;
      let innerIfIdx = -1;
      for (let j = 0; j < noSteps.length; j++) {
        const ns = noSteps[j];
        if (ns.cost) return null;
        if (META_OPS.has(ns.op) || isDeadInfallible(ns)) continue;
        if (fusedSteps.has(ns)) continue;
        if (ns.op === 'if') { innerIfIdx = j; break; }
        return null;
      }
      if (innerIfIdx === -1) return null;
      const innerIf = noSteps[innerIfIdx];
      if (findNextRealIdx(noSteps, innerIfIdx) !== -1 || hasTrailingCost(noSteps, innerIfIdx)) return null;
      if (!blockResultsMatchStepOuts(s.no, innerIf)) return null;
      const innerCond = fusedCondByIf.get(innerIf);
      if (!innerCond || innerCond.op !== 'lt') return null;
      const lc2 = getConstVal(innerCond.left);
      if (lc2 === null || canonEqKey(innerCond.right) !== canonEqKey(xSlot)) return null;
      const span = lc2 - rc1;
      if (span < 0 || span > I32_MAX) return null;
      return { xOp, lo: rc1, hi: lc2, span, lowArm: s.yes, highArm: innerIf.yes, inRangeArm: innerIf.no };
    }

    function emitSingleStep(s, pendingFusedRef, isLoopBody) {
      if (s.op === 'trap_limit') {
        jmp(lblBadCount);
        eaxSlot = -1;
      } else if (s.op === 'length') {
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
        } else if (s.op === 'eq') {
          emitCmp(opOf(s.left), opOf(s.right));
          emit('0f94c00fb6c0');
        } else {
          const tCC = emitLtTrueCC(opOf(s.left), opOf(s.right));
          raw(0x0f, 0x90 + tCC, 0xc0); // setcc al
          emit('0fb6c0');
        }
        emitStoreIfNeeded(s.out);
      } else if (s.op === 'div') {
        let a = opOf(s.left), b = opOf(s.right);
        if (opts.divMagic && !s.isRem && b.kind === 'const' && b.value >= 1) {
          loadEaxOp(a);
          emitDivPosConst(b.value, s.lhsRange);
        } else if (opts.divMagic && opts.remDynOpt && !s.isRem && b.kind === 'const' && b.value <= -2) {
          loadEaxOp(a);
          emitDivNegConst(b.value, s.lhsRange);
        } else if (opts.remDynOpt && b.kind === 'const' && b.value === 0) {
          jmp(lblDivision);
          eaxSlot = -1;
          return;
        } else if (opts.remDynOpt && b.kind === 'const' && b.value === -1) {
          if (s.isRem) {
            if (!s.noDivOverflow) {
              loadEaxOp(a);
              emit('3d00000080'); jcc(CC.e, lblOverflow);
            }
            emit('31c0'); // xor eax, eax (exact remainder for any a != INT_MIN, never clobbers edx!)
          } else {
            loadEaxOp(a);
            if (!s.noDivOverflow) { emit('3d00000080'); jcc(CC.e, lblOverflow); }
            emit('f7d8'); // neg eax
          }
        } else {
          if (b.kind === 'eax') { movRegReg('ecx', 'eax'); b = { kind: 'reg', reg: 'ecx' }; }
          loadEaxOp(a);
          if (b.kind === 'const' && b.value !== 0 && b.value !== -1) {
            emit('b9'); word(b.value);
            emit('99f7f9');
            if (s.isRem) movRegReg('eax', 'edx');
          } else {
            if (b.kind !== 'reg' || b.reg !== 'ecx') loadEcxOp(b);
            if (!(opts.remDynOpt && s.noDivZero)) {
              emit('85c9'); jcc(CC.e, lblDivision);
            }
            if (!(opts.remDynOpt && s.noDivOverflow)) {
              const safe = Symbol('divSafe');
              emit('83f9ff'); jcc(CC.ne, safe);
              emit('3d00000080'); jcc(CC.e, lblOverflow);
              mark(safe);
            }
            emit('99f7f9');
            if (s.isRem) movRegReg('eax', 'edx');
          }
        }
        emitStoreIfNeeded(s.out);
      } else {
        // add / sub / mul
        let a = opOf(s.left), b = opOf(s.right);
        const infallible = (s.op === 'mul' && s.infallibleMul) || (opts.rangeOpt && s.noOverflow);
        if (s.op === 'sub' && a.kind === 'const' && a.value === 0) {
          loadEaxOp(b);
          emit('f7d8'); // neg eax (sets OF=1 iff b == INT_MIN, exact match for 0 - b!)
          if (!infallible) jcc(CC.o, lblOverflow);
          emitStoreIfNeeded(s.out);
          return;
        }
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
        if (opts.hotLoopRegs && infallible && s.op === 'sub' && a.kind === 'reg' && b.kind === 'const' && b.value !== I32_MIN) {
          leaRegRegImm('eax', a.reg, -b.value);
          emitStoreIfNeeded(s.out);
          return;
        }
        if (opts.remDynOpt && infallible && s.op === 'mul') {
          if (b.kind === 'const' && isPow2(b.value) && b.value >= 2) {
            loadEaxOp(a);
            emitShiftImm(4, 'eax', ctz32(b.value)); // shl eax, k
            emitStoreIfNeeded(s.out);
            return;
          }
          if (a.kind === 'const' && isPow2(a.value) && a.value >= 2) {
            loadEaxOp(b);
            emitShiftImm(4, 'eax', ctz32(a.value)); // shl eax, k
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

    function emitCondBranchFalse(s, pendingFusedRef, falseLbl, isLoopBody) {
      if (pendingFusedRef.val) {
        const f = pendingFusedRef.val;
        pendingFusedRef.val = null;
        if (threadedIfConds.get(s) === f) {
          const yesLbl = Symbol('tYes');
          emitBoolIfCond(f, yesLbl, falseLbl, isLoopBody);
          mark(yesLbl);
        } else if (fusedRemEq.has(f)) {
          const rem = fusedRemEq.get(f);
          loadEaxOp(opOf(rem.x));
          emit('2501000080');
          emit('83f801');
          jcc(CC.ne, falseLbl);
        } else if (f.op === 'not') {
          emitTestCond(opOf(f.left));
          jcc(CC.ne, falseLbl);
        } else if (f.op === 'eq') {
          emitCmp(opOf(f.left), opOf(f.right));
          jcc(CC.ne, falseLbl);
        } else {
          const tCC = emitLtTrueCC(opOf(f.left), opOf(f.right));
          jcc(INV_CC[tCC], falseLbl);
        }
      } else {
        emitTestCond(opOf(s.left));
        jcc(CC.e, falseLbl);
      }
    }

    function emitCondBranchTrue(s, pendingFusedRef, trueLbl, isLoopBody) {
      if (pendingFusedRef.val) {
        const f = pendingFusedRef.val;
        pendingFusedRef.val = null;
        if (threadedIfConds.get(s) === f) {
          const noLbl = Symbol('tNo');
          emitBoolIfCond(f, trueLbl, noLbl, isLoopBody);
          mark(noLbl);
        } else if (fusedRemEq.has(f)) {
          const rem = fusedRemEq.get(f);
          loadEaxOp(opOf(rem.x));
          emit('2501000080');
          emit('83f801');
          jcc(CC.e, trueLbl);
        } else if (f.op === 'not') {
          emitTestCond(opOf(f.left));
          jcc(CC.e, trueLbl);
        } else if (f.op === 'eq') {
          emitCmp(opOf(f.left), opOf(f.right));
          jcc(CC.e, trueLbl);
        } else {
          const tCC = emitLtTrueCC(opOf(f.left), opOf(f.right));
          jcc(tCC, trueLbl);
        }
      } else {
        emitTestCond(opOf(s.left));
        jcc(CC.ne, trueLbl);
      }
    }

    function emitBlock(block, isLoopBody = false, targetDests = null, tailLatchLbl = null) {
      const steps = block.steps;
      const pendingFusedRef = { val: null };
      let runFlushed = false;
      let diverged = false;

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
            if (debugCollector && sw.outerIf?.span) asm.debugEvent({ kind: 'step', span: sw.outerIf.span });
            const isTailSw = targetDests !== null && findNextRealIdx(steps, sw.outerEndIdx) === -1 && !hasTrailingCost(steps, sw.outerEndIdx) && blockResultsMatchStepOuts(block, sw.outerIf);
            emitJumpTableForValueChain(sw, isLoopBody, isTailSw ? targetDests : null, isTailSw ? tailLatchLbl : null);
            if (isTailSw) return;
            i = sw.outerEndIdx;
            runFlushed = false;
            pendingFusedRef.val = null;
            continue;
          }
        }

        const s = steps[i];
        if (debugCollector && s.span) asm.debugEvent({ kind: 'step', span: s.span });
        flushChargeFrom(i);
        if (!isStepInfallible(s)) runFlushed = false;

        if (META_OPS.has(s.op) || isDeadInfallible(s)) continue;
        if (fusedSteps.has(s)) {
          pendingFusedRef.val = s;
          continue;
        }

        if (s.op === 'repeat') {
          const loop = Symbol('loop'), exit = Symbol('exit');
          const arity = s.outs ? s.outs.length : 1;
          const seeds = getRepeatSeeds(s);
          const countOp = opOf(s.count);
          const countConst = getConstVal(s.count);

          if (opts.repeatRegs && s.inlinedCallee && opts.loopOptV4) {
            const usesIdx = repeatUsesLoopIdx.get(s);
            const accLocs = loopAccLocs.slice(0, arity);
            const latch = Symbol('latch');

            // 1. Validate count <= MAX_REPEAT (unless proven safe) BEFORE overwriting any acc regs!
            const constPosCount = countConst !== null && countConst >= 1 && countConst <= MAX_REPEAT;
            if (!constPosCount) {
              if (!(opts.lenAndBoundsOpt && s.noBadCount)) {
                loadEaxOp(countOp);
                emit('3d'); word(MAX_REPEAT); jcc(CC.a, lblBadCount);
                // Re-read count from eax if it wasn't const/reg, or directly initialize via parallel move:
                const initDests = [...accLocs, loopCountLoc];
                const initSrcs = [...seeds.map(sd => opOf(sd)), { kind: 'eax' }];
                if (usesIdx) { initDests.push(loopIdxLoc); initSrcs.push({ kind: 'const', value: 0 }); }
                emitParallelMove(initDests, initSrcs);
              } else {
                const initDests = [...accLocs, loopCountLoc];
                const initSrcs = [...seeds.map(sd => opOf(sd)), countOp];
                if (usesIdx) { initDests.push(loopIdxLoc); initSrcs.push({ kind: 'const', value: 0 }); }
                emitParallelMove(initDests, initSrcs);
              }
              // Bottom-tested entry guard: if count == 0, skip loop!
              if (loopCountLoc.kind === 'reg') aluRegReg('test', loopCountLoc.reg, loopCountLoc.reg);
              else aluMemImm(loopCountLoc.disp, 0);
              jcc(CC.e, exit);
            } else {
              // Count is a compile-time positive constant C in [1, MAX_REPEAT]!
              const initDests = [...accLocs, loopCountLoc];
              const initSrcs = [...seeds.map(sd => opOf(sd)), { kind: 'const', value: countConst }];
              if (usesIdx) { initDests.push(loopIdxLoc); initSrcs.push({ kind: 'const', value: 0 }); }
              emitParallelMove(initDests, initSrcs);
            }

            const fp = analyzeFixedPointCollapse(s);
            const fpStub = fp ? Symbol('fpCollapse') : null;

            if (opts.alignLoop) alignCode(16);
            mark(loop);
            eaxSlot = -1;

            if (fp) {
              // Emit prefix steps up to fp.ifIdx, branch directly to cold fpStub on the fixed-point arm,
              // and fall straight through into the active arm!
              const bodySteps = s.inlinedCallee.body.steps;
              const fpPending = { val: null };
              let fpFlushed = false;
              const fpFlushFrom = idx => {
                if (fpFlushed) return;
                let sum = 0;
                for (let j = idx; j <= fp.ifIdx; j++) {
                  const t = bodySteps[j];
                  sum += t.cost || 0;
                  if (!isStepInfallible(t)) break;
                }
                emitFuel(sum, lblLimit);
                fpFlushed = true;
              };
              for (let j = 0; j < fp.ifIdx; j++) {
                const bs = bodySteps[j];
                if (debugCollector && bs.span) asm.debugEvent({ kind: 'step', span: bs.span });
                fpFlushFrom(j);
                if (META_OPS.has(bs.op) || isDeadInfallible(bs)) continue;
                if (fusedSteps.has(bs)) { fpPending.val = bs; continue; }
                emitSingleStep(bs, fpPending, true);
              }
              if (debugCollector && fp.ifS?.span) asm.debugEvent({ kind: 'step', span: fp.ifS.span });
              fpFlushFrom(fp.ifIdx);
              if (fp.collapseArm === 'yes') {
                emitCondBranchTrue(fp.ifS, fpPending, fpStub, true);
                eaxSlot = -1;
                emitBlock(fp.ifS.no, true, accLocs, latch);
              } else {
                emitCondBranchFalse(fp.ifS, fpPending, fpStub, true);
                eaxSlot = -1;
                emitBlock(fp.ifS.yes, true, accLocs, latch);
              }
            } else {
              emitBlock(s.inlinedCallee.body, true, accLocs, latch);
            }

            mark(latch);
            eaxSlot = -1;
            if (usesIdx) {
              if (loopIdxLoc.kind === 'reg') incReg(loopIdxLoc.reg);
              else { loadRegOp('eax', loopIdxLoc); incReg('eax'); storeLocFromReg(loopIdxLoc, 'eax'); }
              emitCmp(loopIdxLoc, loopCountLoc);
              jcc(CC.b, loop);
            } else {
              if (loopCountLoc.kind === 'reg') decReg(loopCountLoc.reg);
              else { loadRegOp('eax', loopCountLoc); decReg('eax'); storeLocFromReg(loopCountLoc, 'eax'); }
              jcc(CC.ne, loop);
            }

            if (fp) {
              jmp(exit);
              mark(fpStub);
              eaxSlot = -1;
              // Compute remaining iterations (including current iteration):
              //   countdown mode: rem = loopCountLoc
              //   countup mode:   rem = loopCountLoc - loopIdxLoc
              if (usesIdx) {
                loadEaxOp(loopCountLoc);
                if (loopIdxLoc.kind === 'reg') aluRegReg('sub', 'eax', loopIdxLoc.reg);
                else aluRegMem('sub', 'eax', loopIdxLoc.disp);
              } else {
                loadEaxOp(loopCountLoc);
              }
              if (fp.prefixCost === 0) {
                // Exact fuel for all remaining iterations: rem * K
                if (fp.K !== 1) imulRegRegImm('eax', 'eax', fp.K);
              } else {
                // Current iteration already paid prefixCost: (rem - 1) * K + armCost
                decReg('eax');
                if (fp.K !== 1) imulRegRegImm('eax', 'eax', fp.K);
                if (fp.armCost !== 0) aluRegImm('add', 'eax', fp.armCost);
              }
              // sub edi, eax; jb lblLimit
              emit('29c7');
              jcc(CC.b, lblLimit);
            }

            mark(exit);
            eaxSlot = -1;
            if (s.outs) {
              const liveOuts = s.outs.map((o, idx) => ({ o, r: resolve(o), idx })).filter(x => (uses.get(x.r) || 0) > 0);
              if (liveOuts.length === 1) {
                loadEaxOp(accLocs[liveOuts[0].idx]);
                emitStoreIfNeeded(liveOuts[0].o);
              } else {
                const outDests = s.outs.map(locOfOutSlot);
                emitParallelMove(outDests, accLocs);
              }
            } else {
              loadEaxOp(accLocs[0]);
              emitStoreIfNeeded(s.out);
            }
          } else if (opts.repeatRegs) {
            // Classic v3 top-tested repeatRegs path (used for non-inlined repeat or !loopOptV4)
            loadRegOp(loopCountLoc.reg, countOp);
            if (!(opts.lenAndBoundsOpt && s.noBadCount)) {
              aluRegImm('cmp', loopCountLoc.reg, MAX_REPEAT); jcc(CC.a, lblBadCount);
            }
            loadRegOp(loopAccLocs[0].reg, opOf(s.seed));
            movRegImm(loopIdxLoc.reg, 0);
            if (opts.alignLoop) alignCode(16);
            mark(loop);
            eaxSlot = -1;
            aluRegReg('cmp', loopIdxLoc.reg, loopCountLoc.reg);
            jcc(CC.ae, exit);
            if (s.inlinedCallee) {
              emitBlock(s.inlinedCallee.body, true);
              movRegReg(loopAccLocs[0].reg, 'eax');
              incReg(loopIdxLoc.reg);
            } else {
              if (regArgsFrames.has(s.callee)) {
                movRegReg('esi', loopAccLocs[0].reg);
                movRegReg('edx', loopIdxLoc.reg);
                call(s.callee);
                jcc(CC.b, lblFaultDone);
              } else {
                pushReg64(loopIdxLoc.reg);
                pushReg64(loopAccLocs[0].reg);
                call(s.callee);
                jcc(CC.b, lblFaultDone);
                emit('4883c410');
              }
              movRegReg(loopAccLocs[0].reg, 'eax');
              incReg(loopIdxLoc.reg);
            }
            jmp(loop);
            mark(exit);
            movRegReg('eax', loopAccLocs[0].reg);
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
          const isTailForward = targetDests !== null && tailForwardedIfs.has(s) &&
            findNextRealIdx(steps, i) === -1 && !hasTrailingCost(steps, i) &&
            blockResultsMatchStepOuts(block, s);
          const armDests = isTailForward ? targetDests : (s.outs ? s.outs.map(locOfOutSlot) : null);
          const armLatch = isTailForward ? tailLatchLbl : null;

          // Single-branch range-check fast path: if (x < lo) A else if (hi < x) B else C
          const rng = matchRangeCheckIf(s, pendingFusedRef.val);
          if (rng) {
            pendingFusedRef.val = null;
            const oobLbl = Symbol('rngOob'), hiLbl = Symbol('rngHi'), end = Symbol('rngEnd');
            if (rng.lo === 0) {
              aluRegImm('cmp', rng.xOp.reg, rng.span);
            } else {
              leaRegRegImm('ecx', rng.xOp.reg, -rng.lo);
              aluRegImm('cmp', 'ecx', rng.span);
            }
            jcc(CC.a, oobLbl);
            eaxSlot = -1;
            emitBlock(rng.inRangeArm, isLoopBody, armDests, armLatch);
            if (!armLatch) jmp(end);
            mark(oobLbl);
            eaxSlot = -1;
            const lowCC = emitLtTrueCC(rng.xOp, { kind: 'const', value: rng.lo });
            jcc(INV_CC[lowCC], hiLbl);
            emitBlock(rng.lowArm, isLoopBody, armDests, armLatch);
            if (!armLatch) jmp(end);
            mark(hiLbl);
            eaxSlot = -1;
            emitBlock(rng.highArm, isLoopBody, armDests, armLatch);
            if (isTailForward) return;
            mark(end);
            eaxSlot = -1;
            if (!s.outs) emitStoreIfNeeded(s.out);
            continue;
          }

          const alt = Symbol('alt'), end = Symbol('end');
          emitCondBranchFalse(s, pendingFusedRef, alt, isLoopBody);
          eaxSlot = -1;
          emitBlock(s.yes, isLoopBody, armDests, armLatch);
          if (!armLatch) jmp(end);
          mark(alt);
          eaxSlot = -1;
          emitBlock(s.no, isLoopBody, armDests, armLatch);
          if (isTailForward) return;
          mark(end);
          eaxSlot = -1;
          if (!s.outs) emitStoreIfNeeded(s.out);
        } else {
          if (s.op === 'trap_limit' || (opts.remDynOpt && s.op === 'div' && getConstVal(s.right) === 0)) {
            diverged = true;
          }
          emitSingleStep(s, pendingFusedRef, isLoopBody);
          if (diverged) break;
        }
      }

      if (diverged) return;
      if (targetDests !== null) {
        const res = getBlockResults(block);
        const srcOps = res.map(r => opOf(r));
        // Skip writing constant C into accLocs[j] when range analysis already proved accLocs[j] == C!
        const effDests = (tailLatchLbl !== null && block.knownAccConsts)
          ? targetDests.map((dst, j) => {
              const known = block.knownAccConsts.get(accSlotId(j));
              if (known !== undefined && srcOps[j].kind === 'const' && srcOps[j].value === known) return null;
              return dst;
            })
          : targetDests;
        emitParallelMove(effDests, srcOps);
        if (tailLatchLbl !== null) jmp(tailLatchLbl);
      } else {
        loadEaxOp(opOf(block.result));
        eaxSlot = resolve(block.result) < 0 ? -1 : resolve(block.result);
      }
    }

    if (isInlinedEntry) {
      for (const pm of prologueMoves) {
        if (pm.dst) movRegReg(pm.dst, pm.src);
        else movMemReg(pm.disp, pm.src);
      }
      emitBlock(frame.body);
      emit('4898'); // cdqe
      return { fsize, usedCallee };
    }

    if (debugCollector) asm.debugEvent({ kind: 'frameStart', id });
    mark(id);
    if (fsize === 0) emit('554889e5');
    else if (fsize <= 127) { emit('554889e54883ec'); raw(fsize); }
    else { emit('554889e54881ec'); word(fsize); }
    for (const r of usedCallee) movQwordMemReg(saveOff[r], r);
    for (const pm of prologueMoves) {
      if (pm.dst) movRegReg(pm.dst, pm.src);
      else movMemReg(pm.disp, pm.src);
    }
    if (debugCollector) {
      const paramLocations = [];
      for (let p = 0; p < frame.params.length; p++) {
        const loc = paramLoc.get(p);
        if (!loc) paramLocations.push(null);
        else if (loc.kind === 'reg') paramLocations.push({ kind: 'reg', reg: loc.reg });
        else if (loc.kind === 'mem') paramLocations.push({ kind: 'fbreg', offset: loc.disp });
        else paramLocations.push(null);
      }
      asm.debugEvent({ kind: 'framePrologueEnd', id, paramLocations });
    }
    emitBlock(frame.body);
    for (let k = usedCallee.length - 1; k >= 0; k--) {
      movRegQwordMem(usedCallee[k], saveOff[usedCallee[k]]);
    }
    emit('f8c9c3'); // clc; leave; ret
    if (debugCollector) asm.debugEvent({ kind: 'frameEnd', id });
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
        if (debugCollector && s.span) asm.debugEvent({ kind: 'step', span: s.span });
        if (s.cost) {
          if (s.cost <= 127) { emit('83ef'); raw(s.cost); }
          else { emit('81ef'); word(s.cost); }
          jcc(CC.b, 'limit');
        }
        if (s.op === 'charge') continue;
        if (s.op === 'trap_limit') { jmp('badCount'); continue; }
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
    if (debugCollector) asm.debugEvent({ kind: 'frameStart', id });
    mark(id);
    emit('554889e54881ec'); word(fsize);
    if (debugCollector) asm.debugEvent({ kind: 'framePrologueEnd', id, paramLocations: null });
    mBlock(frame.body, isMultiRet ? 'sret' : null, frame.params.length);
    emit('f8c9c3');
    if (debugCollector) asm.debugEvent({ kind: 'frameEnd', id });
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

    // Encode inlined entry body to discover its exact callee-saved register needs (if any).
    let extraCallee = opts.minimalTrampolineSaves
      ? CALLEE_REGS.filter(r => moduleUsedCallee.has(r))
      : [...CALLEE_REGS];
    const savedTables = asm.tableCount();
    let entryMeta = encodeFrame(entryId, frames[entryId], true, extraCallee);
    let entryItems = asm.snapshot();
    const finalExtraCallee = opts.minimalTrampolineSaves
      ? CALLEE_REGS.filter(r => moduleUsedCallee.has(r))
      : [...CALLEE_REGS];
    if (finalExtraCallee.length !== extraCallee.length) {
      asm.truncateTables(savedTables);
      extraCallee = finalExtraCallee;
      entryMeta = encodeFrame(entryId, frames[entryId], true, extraCallee);
      entryItems = asm.snapshot();
    }

    // Emit unified runelle_bytes prologue!
    if (debugCollector) asm.debugEvent({ kind: 'trampStart' });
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
    if (debugCollector) asm.debugEvent({ kind: 'trampPrologueEnd', inlinedEntry: true });
    emit('81ff'); word(MAX_FUEL); jcc(CC.a, 'entry_limit');

    asm.appendItems(entryItems);

    mark('outer_done');
    emit('89fa'); // mov edx, edi
    for (let k = extraCallee.length - 1; k >= 0; k--) {
      movRegQwordMem(extraCallee[k], trampOff[extraCallee[k]]);
    }
    emit('4c8b6df8'); // mov r13, QWORD PTR [rbp-0x8]  (exact assertReadOnlyR13 form!)
    emit('c9c3');     // leave; ret
    if (debugCollector) asm.debugEvent({ kind: 'trampEnd' });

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
    if (debugCollector) asm.debugEvent({ kind: 'trampStart' });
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
    if (debugCollector) asm.debugEvent({ kind: 'trampPrologueEnd', inlinedEntry: false });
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
    if (debugCollector) asm.debugEvent({ kind: 'trampEnd' });

    mark('overflow'); emit('b800000080'); jmp('fault_done');
    mark('division'); emit('b801000080'); jmp('fault_done');
    mark('bounds');   emit('b803000080'); jmp('fault_done');
    mark('limit');    emit('31ff');
    mark('badCount'); emit('b802000080');
    mark('fault_done'); emit('f9c9c3');

    asm.appendItems(frameItems);
  }

  const { text, codeEnd, debugEvents } = asm.finalize();
  if (!text.length || text.length > maxText) throw Error('Invalid module bytes text size: ' + text.length);
  if (debugCollector) {
    for (const ev of debugEvents) {
      if (ev.kind === 'trampStart') debugCollector.startTrampoline(ev.off);
      else if (ev.kind === 'trampPrologueEnd') debugCollector.trampolinePrologueEnd(ev.off, ev.inlinedEntry);
      else if (ev.kind === 'trampEnd') debugCollector.endTrampoline(ev.off);
      else if (ev.kind === 'frameStart') debugCollector.startFrame(ev.id, ev.off);
      else if (ev.kind === 'framePrologueEnd') debugCollector.framePrologueEnd(ev.id, ev.off, ev.paramLocations);
      else if (ev.kind === 'frameEnd') debugCollector.endFrame(ev.id, ev.off);
      else if (ev.kind === 'step') debugCollector.recordStep(ev.off, ev.span);
    }
  }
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
