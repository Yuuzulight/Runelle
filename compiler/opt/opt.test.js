'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run: runPure } = require('../../runelle/pure');
const {
  lowerFromPure,
  evalIR,
  foldConstants,
  eliminateDeadCode,
  eliminateCommonSubexpressions,
  optimize,
} = require('./index');

function runCapture(fn) {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    return { ok: false, code: err.detail?.code ?? err.message };
  }
}

function assertSemanticEquivalence(source, { input, sources = [] } = {}) {
  const pureRes = runCapture(() => runPure(source, input, sources));
  const ir = lowerFromPure(source, sources);
  const unoptRes = runCapture(() => evalIR(ir, { snapshot: input }).value);
  const { ir: optIr, stats } = optimize(ir);
  const optRes = runCapture(() => evalIR(optIr, { snapshot: input }).value);

  assert.deepEqual(unoptRes, pureRes, 'unoptimized IR must match pure interpreter');
  assert.deepEqual(optRes, unoptRes, 'optimized IR must match unoptimized IR');
  return { unoptRes, optRes, optIr, stats };
}

test('constant folding evaluates arithmetic while preserving checked overflow and division traps', () => {
  // Normal constant folding
  const okSrc = 'program return add(mul(6, 7), sub(10, 10))';
  const okIr = lowerFromPure(okSrc);
  const folded = foldConstants(okIr);
  assert.equal(folded.ir.root.kind, 'const');
  assert.equal(folded.ir.root.value, 42);
  assertSemanticEquivalence(okSrc);

  // Checked i32 overflow preserved (2147483647 + 1)
  const ovfSrc = 'program return add(2147483647, 1)';
  const ovfFolded = foldConstants(lowerFromPure(ovfSrc));
  assert.equal(ovfFolded.ir.root.kind, 'trap');
  assert.equal(ovfFolded.ir.root.code, 'Overflow');
  const ovfCheck = assertSemanticEquivalence(ovfSrc);
  assert.deepEqual(ovfCheck.optRes, { ok: false, code: 'Overflow' });

  // Checked INT32_MIN / -1 overflow preserved
  const divOvfSrc = 'program return div(-2147483648, -1)';
  const divOvfCheck = assertSemanticEquivalence(divOvfSrc);
  assert.deepEqual(divOvfCheck.optRes, { ok: false, code: 'Overflow' });

  // Division by zero preserved
  const divZeroSrc = 'program return div(10, 0)';
  const divZeroCheck = assertSemanticEquivalence(divZeroSrc);
  assert.deepEqual(divZeroCheck.optRes, { ok: false, code: 'Division' });

  // Trapping expression multiplied by 0 MUST still trap (not folded to 0)
  const trapMulZero = 'program return mul(div(1, 0), 0)';
  const trapMulCheck = assertSemanticEquivalence(trapMulZero);
  assert.deepEqual(trapMulCheck.optRes, { ok: false, code: 'Division' });
});

test('dead code elimination prunes untaken branches, unreachable functions, and preserves live traps', () => {
  // Dead branch contains overflow trap -> eliminated safely because branch is untaken!
  const deadTrapSrc = `
    program
    fn unused(x: Int) -> Int { return add(x, 1) }
    fn dead_helper(a: Int) -> Int { return unused(a) }
    return if false { add(2147483647, 1) } else { 99 }
  `;
  const { optIr, stats, optRes } = assertSemanticEquivalence(deadTrapSrc);
  assert.deepEqual(optRes, { ok: true, value: 99 });
  assert.equal(optIr.root.kind, 'const');
  assert.equal(optIr.functions.size, 0);
  assert.equal(stats.eliminatedBranches >= 1, true);
  assert.equal(stats.eliminatedFunctions, 2);

  // Taken branch contains overflow trap -> MUST still trap!
  const liveTrapSrc = 'program return if true { add(2147483647, 1) } else { 99 }';
  const liveRes = assertSemanticEquivalence(liveTrapSrc);
  assert.deepEqual(liveRes.optRes, { ok: false, code: 'Overflow' });

  // Dead repeat(0, seed, fn) eliminated
  const zeroRepeatSrc = `
    program
    fn bump(acc: Int, i: Int) -> Int { return add(acc, i) }
    return repeat(0, 77, bump)
  `;
  const zeroRes = assertSemanticEquivalence(zeroRepeatSrc);
  assert.deepEqual(zeroRes.optRes, { ok: true, value: 77 });
  assert.equal(zeroRes.optIr.functions.size, 0);

  // Dead pure let eliminated, dead trapping let preserved
  const pureLet = {
    functions: new Map(),
    root: {
      kind: 'let',
      type: 'Int',
      name: 'unused',
      value: { kind: 'const', type: 'Int', value: 5 },
      body: { kind: 'const', type: 'Int', value: 12 },
    },
  };
  const dcePure = eliminateDeadCode(pureLet);
  assert.equal(dcePure.ir.root.kind, 'const');
  assert.equal(dcePure.ir.root.value, 12);

  const trappingLet = {
    functions: new Map(),
    root: {
      kind: 'let',
      type: 'Int',
      name: 'mustRun',
      value: {
        kind: 'div',
        type: 'Int',
        args: [
          { kind: 'const', type: 'Int', value: 1 },
          { kind: 'const', type: 'Int', value: 0 },
        ],
      },
      body: { kind: 'const', type: 'Int', value: 12 },
    },
  };
  const dceTrap = eliminateDeadCode(trappingLet);
  assert.equal(dceTrap.ir.root.kind, 'let');
  assert.deepEqual(runCapture(() => evalIR(dceTrap.ir).value), { ok: false, code: 'Division' });
});

test('common subexpression elimination deduplicates repeated computations while preserving trap order', () => {
  const src = `
    program
    fn square_sum(x: Int, y: Int) -> Int {
      return mul(add(x, y), add(x, y))
    }
    return square_sum(3, 4)
  `;
  const ir = lowerFromPure(src);
  const cse = eliminateCommonSubexpressions(ir);
  assert.equal(cse.stats.cseEliminations >= 1, true);
  assert.equal(cse.ir.functions.get(0).body.kind, 'let');

  // Verify fewer evaluation steps after CSE AND identical result.
  const unopt = evalIR(ir);
  const opt = evalIR(cse.ir);
  assert.equal(opt.value, 49);
  assert.equal(unopt.value, 49);
  assert.equal(opt.steps <= unopt.steps, true);

  // Trap-order preservation: Division in arg0 MUST happen before Overflow in repeated arg1!
  const trapOrderSrc = `
    program
    fn f(a: Int, b: Int) -> Int {
      return add(div(1, a), mul(add(b, 1), add(b, 1)))
    }
    return f(0, 2147483647)
  `;
  const trapCheck = assertSemanticEquivalence(trapOrderSrc);
  assert.deepEqual(trapCheck.optRes, { ok: false, code: 'Division' });

  // Dominance across if-condition: expression in condition reused in both branches.
  const ifDomSrc = `
    program
    fn clamp_plus(x: Int) -> Int {
      return if lt(add(x, 1), 10) { add(add(x, 1), 5) } else { add(add(x, 1), 2) }
    }
    return add(clamp_plus(3), clamp_plus(20))
  `;
  const domIr = lowerFromPure(ifDomSrc);
  const domCse = eliminateCommonSubexpressions(domIr);
  assert.equal(domCse.stats.cseEliminations >= 2, true);
  assertSemanticEquivalence(ifDomSrc);
});

test('semantic equivalence holds across repository Runelle programs and edge-case corpus', () => {
  const rootDir = path.join(__dirname, '..', '..');
  const programs = [
    { file: 'sum.runelle' },
    { file: 'span.runelle' },
    { file: 'token.runelle' },
    { file: 'records.runelle' },
    { file: 'contract.runelle' },
    { file: 'scan.runelle', input: Buffer.from('12345+6') },
  ];
  for (const entry of programs) {
    const src = fs.readFileSync(path.join(rootDir, entry.file), 'utf8');
    assertSemanticEquivalence(src, { input: entry.input });
  }

  // Edge-case arithmetic & branching equivalence matrix (including overflows & division traps)
  const edgeValues = [-2147483648, -1, 0, 1, 2, 2147483647];
  for (const a of edgeValues) {
    for (const b of edgeValues) {
      const exprs = [
        `add(${a}, ${b})`,
        `sub(${a}, ${b})`,
        `mul(${a}, ${b})`,
        `div(${a}, ${b})`,
        `if lt(${a}, ${b}) { add(${a}, 1) } else { sub(${b}, 1) }`,
      ];
      for (const e of exprs) {
        const src = `program return ${e}`;
        assertSemanticEquivalence(src);
      }
    }
  }
});

test('regression P1-1: CSE never reuses outer shadowed let binding', () => {
  // let x = p + 1 in let x = x + 1 in x + 1
  const addNode = (a, b) => ({ kind: 'add', type: 'Int', args: [a, b] });
  const c1 = () => ({ kind: 'const', type: 'Int', value: 1 });
  const varX = () => ({ kind: 'var', type: 'Int', name: 'x' });
  const param0 = { kind: 'param', type: 'Int', index: 0 };

  const ir = {
    functions: new Map(),
    root: {
      kind: 'let',
      type: 'Int',
      name: 'x',
      value: addNode(param0, c1()),
      body: {
        kind: 'let',
        type: 'Int',
        name: 'x',
        value: addNode(varX(), c1()),
        body: addNode(varX(), c1()),
      },
    },
    hasInput: false,
    hasStrings: false,
  };

  const { ir: optIr } = optimize(ir);
  // At p = 2147483645: x1 = 2147483646, x2 = 2147483647, x2 + 1 => Overflow (not 2147483647).
  assert.deepEqual(runCapture(() => evalIR(ir, { inputs: [2147483645] }).value), { ok: false, code: 'Overflow' });
  assert.deepEqual(runCapture(() => evalIR(optIr, { inputs: [2147483645] }).value), { ok: false, code: 'Overflow' });
  // Normal input p = 10 => 13 (not 12).
  assert.equal(evalIR(ir, { inputs: [10] }).value, 13);
  assert.equal(evalIR(optIr, { inputs: [10] }).value, 13);
});

test('regression P1-2: CSE preserves fuel (Limit vs Overflow) and collection Storage traps', () => {
  // 1800 repeats of add(length(input()), length(input())) + INT_MAX must preserve Overflow (not Limit).
  const fuelSrc = `
    program input Bytes
    fn step(acc: Int, i: Int) -> Int {
      return add(length(input()), length(input()))
    }
    return add(repeat(1800, 0, step), 2147483647)
  `;
  const fuelCheck = assertSemanticEquivalence(fuelSrc, { input: Buffer.from('a') });
  assert.deepEqual(fuelCheck.optRes, { ok: false, code: 'Overflow' });

  // Two identical 64-push collections exceed COLLECTION_SLOTS (4096) => must preserve Storage (not 128).
  const storageSrc = `
    program
    collection Bag(Int, 64)
    fn add_one(b: Bag, i: Int) -> Bag { return b.push(i) }
    fn fill(x: Int) -> Bag { return repeat(64, Bag(), add_one) }
    return add(fill(0).size(), fill(0).size())
  `;
  const storageCheck = assertSemanticEquivalence(storageSrc);
  assert.deepEqual(storageCheck.optRes, { ok: false, code: 'Storage' });
});

test('regression R2-P1-1: CSE avoids conditional-first/byte-read hoisting and uses hygienic temp names', () => {
  // 1a. Conditional-first occurrence must not be hoisted or over-charge fuel by CSE.
  const condFirstSrc = `
    program
    fn f(c: Bool, x: Int) -> Int {
      return add(if c { add(x, 1) } else { add(x, 1) }, add(x, 1))
    }
    return add(f(true, 10), f(false, 20))
  `;
  const cfIr = lowerFromPure(condFirstSrc);
  const cfCse = eliminateCommonSubexpressions(cfIr);
  assert.equal(cfCse.stats.cseEliminations, 0);
  assert.equal(evalIR(cfCse.ir).value, evalIR(cfIr).value);
  assert.equal(evalIR(cfCse.ir).fuelUsed, evalIR(cfIr).fuelUsed);

  const condMixedSrc = `
    program
    fn g(c: Bool, x: Int) -> Int {
      return add(if c { add(x, 1) } else { add(x, 2) }, add(x, 1))
    }
    return add(g(true, 10), g(false, 20))
  `;
  const cmIr = lowerFromPure(condMixedSrc);
  const { ir: cmOpt } = optimize(cmIr);
  assert.equal(evalIR(cmOpt).value, evalIR(cmIr).value);
  assert.equal(evalIR(cmOpt).fuelUsed, evalIR(cmIr).fuelUsed);

  // 1b. Byte/bounds reads must not be hoisted and change Limit into Bounds at tight fuel.
  const byteSrc = `
    program input Bytes
    return add(byte(input(), 0), byte(input(), 0))
  `;
  const byteIr = lowerFromPure(byteSrc);
  const { ir: byteOpt } = optimize(byteIr);
  for (let fuel = 0; fuel <= 10; fuel++) {
    const unopt = runCapture(() => evalIR(byteIr, { snapshot: new Uint8Array(0), maxFuel: fuel }).value);
    const opt = runCapture(() => evalIR(byteOpt, { snapshot: new Uint8Array(0), maxFuel: fuel }).value);
    assert.deepEqual(opt, unopt, 'fuel=' + fuel + ' must preserve Limit vs Bounds');
  }

  // 1c. Hygienic temp names must never capture an existing user binding named __cse_0.
  const p0 = { kind: 'param', type: 'Int', index: 0 };
  const addP1 = () => ({ kind: 'add', type: 'Int', args: [p0, { kind: 'const', type: 'Int', value: 1 }] });
  const hygienicIr = {
    functions: new Map(),
    root: {
      kind: 'let',
      type: 'Int',
      name: '__cse_0',
      value: { kind: 'const', type: 'Int', value: 100 },
      body: {
        kind: 'add',
        type: 'Int',
        args: [
          { kind: 'var', type: 'Int', name: '__cse_0' },
          { kind: 'mul', type: 'Int', args: [addP1(), addP1()] },
        ],
      },
    },
    hasInput: false,
    hasStrings: false,
  };
  const cseOnly = eliminateCommonSubexpressions(hygienicIr);
  assert.equal(cseOnly.stats.cseEliminations >= 1, true);
  // 100 + (4 + 1) * (4 + 1) = 125; capturing __cse_0 would wrongly yield 5 + 25 = 30.
  assert.equal(evalIR(hygienicIr, { inputs: [4] }).value, 125);
  assert.equal(evalIR(cseOnly.ir, { inputs: [4] }).value, 125);
});

test('regression R3-P1-1: nested CSE never inflates fuel and never hoists past a trapping sibling', () => {
  // 1a. Nested repeated expression add(mul(add(x, 1), y), mul(add(x, 1), y)) must never turn 8 into Limit.
  const nestedSrc = `
    program
    fn f(x: Int, y: Int) -> Int {
      return add(mul(add(x, 1), y), mul(add(x, 1), y))
    }
    return f(1, 2)
  `;
  const nestedIr = lowerFromPure(nestedSrc);
  const { ir: nestedOpt } = optimize(nestedIr);
  assert.equal(evalIR(nestedIr).value, 8);
  assert.equal(evalIR(nestedOpt).value, 8);
  assert.equal(evalIR(nestedOpt).fuelUsed <= evalIR(nestedIr).fuelUsed, true);
  for (let fuel = 0; fuel <= 20; fuel++) {
    const unopt = runCapture(() => evalIR(nestedIr, { maxFuel: fuel }).value);
    const opt = runCapture(() => evalIR(nestedOpt, { maxFuel: fuel }).value);
    assert.deepEqual(opt, unopt, 'nested fuel=' + fuel + ' must match unoptimized');
  }

  // 1b. Non-trapping repeated lt(x, y) after trapping div(x, y) must never turn Division into Limit.
  const trapSiblingSrc = `
    program
    fn g(a: Int, b: Bool, c: Bool) -> Int { return a }
    fn f(x: Int, y: Int) -> Int {
      return g(div(x, y), lt(x, y), lt(x, y))
    }
    return f(1, 0)
  `;
  const trapIr = lowerFromPure(trapSiblingSrc);
  const { ir: trapOpt } = optimize(trapIr);
  for (let fuel = 0; fuel <= 20; fuel++) {
    const unopt = runCapture(() => evalIR(trapIr, { maxFuel: fuel }).value);
    const opt = runCapture(() => evalIR(trapOpt, { maxFuel: fuel }).value);
    assert.deepEqual(opt, unopt, 'trap sibling fuel=' + fuel + ' must preserve Division vs Limit');
  }
});

test('regression RC-P1: identity folding and DCE preserve exact fuel/step charges and Limit traps', () => {
  // Exact audit probe: add(x, 0) in 4000-iteration repeat must raise Limit identically before and after optimize().
  const identityProbes = [
    'program fn f(x:Int,i:Int)->Int{return add(x,0)} return repeat(4000,7,f)',
    'program fn f(x:Int,i:Int)->Int{return add(0,x)} return repeat(4000,7,f)',
    'program fn f(x:Int,i:Int)->Int{return sub(x,0)} return repeat(4000,7,f)',
    'program fn f(x:Int,i:Int)->Int{return mul(x,1)} return repeat(4000,7,f)',
    'program fn f(x:Int,i:Int)->Int{return mul(1,x)} return repeat(4000,7,f)',
    'program fn f(x:Int,i:Int)->Int{return div(x,1)} return repeat(4000,7,f)',
    'program fn f(x:Int,i:Int)->Int{return mul(x,0)} return repeat(4000,7,f)',
  ];
  for (const src of identityProbes) {
    const check = assertSemanticEquivalence(src);
    assert.deepEqual(check.optRes, { ok: false, code: 'Limit' }, 'must preserve Limit for: ' + src);
  }

  // Exact fuelUsed parity across tight fuel budgets for identity folding, constant folding, and DCE.
  const exactFuelPrograms = [
    'program fn f(x:Int,i:Int)->Int{return add(x,0)} return repeat(10,7,f)',
    'program fn f(x:Int,i:Int)->Int{return sub(mul(x,1),0)} return repeat(10,7,f)',
    'program return add(mul(6,7), sub(10,10))',
    'program return if true { add(20, 22) } else { 0 }',
    'program fn f(x:Int)->Int{return add(div(1, x), 0)} return f(0)',
  ];
  for (const src of exactFuelPrograms) {
    const ir = lowerFromPure(src);
    const { ir: optIr } = optimize(ir);
    const unoptFull = runCapture(() => evalIR(ir));
    const optFull = runCapture(() => evalIR(optIr));
    assert.equal(optFull.ok, unoptFull.ok, src);
    if (unoptFull.ok) {
      assert.equal(optFull.value.value, unoptFull.value.value, src);
      assert.equal(optFull.value.fuelUsed, unoptFull.value.fuelUsed, 'fuelUsed mismatch for: ' + src);
    } else {
      assert.equal(optFull.code, unoptFull.code, src);
    }
    for (let fuel = 0; fuel <= 40; fuel++) {
      const unopt = runCapture(() => evalIR(ir, { maxFuel: fuel }).value);
      const opt = runCapture(() => evalIR(optIr, { maxFuel: fuel }).value);
      assert.deepEqual(opt, unopt, `fuel=${fuel} mismatch for: ${src}`);
    }
  }
});
