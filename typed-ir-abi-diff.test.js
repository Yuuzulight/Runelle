'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { run: runPure } = require('./runelle/pure');
const { lower: lowerScalar, verify: verifyScalar } = require('./compiler/scalar');
const { emitPure } = require('./compiler/pure');
const { object: emitX64Object } = require('./compiler/x64');
const scalarCases = require('./compiler/scalar-cases');
const loweringBridge = require('./lowering/bridge');
const loweringSingle = require('./lowering/single');
const nestedBridge = require('./nested/bridge');
const int32Bridge = require('./int32/bridge');
const wideBridge = require('./wide/bridge');

const {
  IR_VERSION,
  INT32_MIN,
  INT32_MAX,
  fromScalarIR,
  cloneModule,
} = require('./ir/schema');
const { validateModule, IRValidationError } = require('./ir/validator');
const { evaluateModule } = require('./ir/evaluator');
const { optimizeModule, verifyEquivalence } = require('./ir/optimizer');
const {
  TARGETS,
  layoutStruct,
  layoutEnum,
  classifyAggregateCall,
} = require('./ir/abi');

function expectValidationFailure(mod, expectedCode) {
  assert.throws(
    () => validateModule(mod),
    err => {
      assert.ok(err instanceof IRValidationError, 'Expected IRValidationError, got ' + err);
      assert.equal(err.code, expectedCode, 'Expected code ' + expectedCode + ', got ' + err.code + ' (' + err.message + ')');
      return true;
    }
  );
}

function minimalModule(body, extraFunctions = [], returnType = 'Int') {
  const functions = [
    ...extraFunctions,
    {
      name: 'main',
      params: [],
      returnType,
      body,
    },
  ];
  return {
    version: IR_VERSION,
    entry: functions.length - 1,
    functions,
  };
}

describe('Phase 4: Typed IR validator negative cases', () => {
  const validBase = fromScalarIR(
    lowerScalar('program fn inc(x:Int)->Int{return add(x,1)} return inc(41)')
  );

  test('accepts valid lowered module', () => {
    const res = validateModule(validBase);
    assert.equal(res.ok, true);
    assert.equal(res.stats.functions, 2);
  });

  test('rejects extra unchecked fields at module, function, param, block, instruction, and terminator levels', () => {
    const m1 = cloneModule(validBase);
    m1.unchecked = true;
    expectValidationFailure(m1, 'EXTRA_FIELD');

    const m2 = cloneModule(validBase);
    m2.functions[0].debugName = 'leak';
    expectValidationFailure(m2, 'EXTRA_FIELD');

    const m3 = cloneModule(validBase);
    m3.functions[0].params[0].extra = 1;
    expectValidationFailure(m3, 'EXTRA_FIELD');

    const m4 = cloneModule(validBase);
    m4.functions[0].body.meta = {};
    expectValidationFailure(m4, 'EXTRA_FIELD');

    const m5 = cloneModule(validBase);
    m5.functions[0].body.instructions[0].note = 'extra';
    expectValidationFailure(m5, 'EXTRA_FIELD');

    const m6 = cloneModule(validBase);
    m6.functions[0].body.terminator.reason = 'extra';
    expectValidationFailure(m6, 'EXTRA_FIELD');
  });

  test('rejects unknown opcodes', () => {
    const mod = minimalModule({
      instructions: [{ op: 'syscall', id: 'v0', type: 'Int', cost: 1 }],
      terminator: { kind: 'return', value: 'v0' },
    });
    expectValidationFailure(mod, 'UNKNOWN_OPCODE');
  });

  test('rejects ill-typed operands, immediates, and return types', () => {
    // add with Bool operand
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'const', id: 'b', type: 'Bool', value: 1, cost: 1 },
          { op: 'const', id: 'n', type: 'Int', value: 2, cost: 1 },
          { op: 'add', id: 'r', type: 'Int', lhs: 'b', rhs: 'n', cost: 1 },
        ],
        terminator: { kind: 'return', value: 'r' },
      }),
      'TYPE_ERROR'
    );

    // not with Int operand
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'const', id: 'n', type: 'Int', value: 1, cost: 1 },
          { op: 'not', id: 'r', type: 'Bool', operand: 'n', cost: 1 },
        ],
        terminator: { kind: 'return', value: 'r' },
      }, [], 'Bool'),
      'TYPE_ERROR'
    );

    // Int constant out of signed 32-bit range
    expectValidationFailure(
      minimalModule({
        instructions: [{ op: 'const', id: 'n', type: 'Int', value: 2147483648, cost: 1 }],
        terminator: { kind: 'return', value: 'n' },
      }),
      'TYPE_ERROR'
    );

    // Bool constant using JS boolean or 2 instead of canonical 0/1
    expectValidationFailure(
      minimalModule({
        instructions: [{ op: 'const', id: 'b', type: 'Bool', value: true, cost: 1 }],
        terminator: { kind: 'return', value: 'b' },
      }, [], 'Bool'),
      'TYPE_ERROR'
    );
    expectValidationFailure(
      minimalModule({
        instructions: [{ op: 'const', id: 'b', type: 'Bool', value: 2, cost: 1 }],
        terminator: { kind: 'return', value: 'b' },
      }, [], 'Bool'),
      'TYPE_ERROR'
    );

    // Function return type mismatch
    expectValidationFailure(
      minimalModule({
        instructions: [{ op: 'const', id: 'b', type: 'Bool', value: 1, cost: 1 }],
        terminator: { kind: 'return', value: 'b' },
      }, [], 'Int'),
      'TYPE_ERROR'
    );

    // if with non-Bool condition and mismatched branch types
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'const', id: 'c', type: 'Int', value: 1, cost: 1 },
          {
            op: 'if',
            id: 'r',
            type: 'Int',
            cond: 'c',
            then: {
              instructions: [{ op: 'const', id: 't', type: 'Int', value: 1, cost: 1 }],
              terminator: { kind: 'yield', value: 't' },
            },
            else: {
              instructions: [{ op: 'const', id: 'e', type: 'Int', value: 2, cost: 1 }],
              terminator: { kind: 'yield', value: 'e' },
            },
            cost: 1,
          },
        ],
        terminator: { kind: 'return', value: 'r' },
      }),
      'TYPE_ERROR'
    );

    // if with mismatched branch result type
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'const', id: 'c', type: 'Bool', value: 1, cost: 1 },
          {
            op: 'if',
            id: 'r',
            type: 'Int',
            cond: 'c',
            then: {
              instructions: [{ op: 'const', id: 't', type: 'Int', value: 1, cost: 1 }],
              terminator: { kind: 'yield', value: 't' },
            },
            else: {
              instructions: [{ op: 'const', id: 'e', type: 'Bool', value: 0, cost: 1 }],
              terminator: { kind: 'yield', value: 'e' },
            },
            cost: 1,
          },
        ],
        terminator: { kind: 'return', value: 'r' },
      }),
      'TYPE_ERROR'
    );
  });

  test('rejects dangling bindings, forward references, branch scope escapes, and duplicate SSA defs', () => {
    // Undefined reference
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'const', id: 'a', type: 'Int', value: 1, cost: 1 },
          { op: 'add', id: 'r', type: 'Int', lhs: 'a', rhs: 'missing', cost: 1 },
        ],
        terminator: { kind: 'return', value: 'r' },
      }),
      'DANGLING_BINDING'
    );

    // Forward reference to later binding
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'copy', id: 'r', type: 'Int', src: 'later', cost: 1 },
          { op: 'const', id: 'later', type: 'Int', value: 5, cost: 1 },
        ],
        terminator: { kind: 'return', value: 'r' },
      }),
      'DANGLING_BINDING'
    );

    // Reference escaping from then branch into outer scope
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'const', id: 'c', type: 'Bool', value: 1, cost: 1 },
          {
            op: 'if',
            id: 'r',
            type: 'Int',
            cond: 'c',
            then: {
              instructions: [{ op: 'const', id: 'inner', type: 'Int', value: 7, cost: 1 }],
              terminator: { kind: 'yield', value: 'inner' },
            },
            else: {
              instructions: [{ op: 'const', id: 'other', type: 'Int', value: 8, cost: 1 }],
              terminator: { kind: 'yield', value: 'other' },
            },
            cost: 1,
          },
        ],
        terminator: { kind: 'return', value: 'inner' },
      }),
      'DANGLING_BINDING'
    );

    // Duplicate SSA definition
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'const', id: 'v0', type: 'Int', value: 1, cost: 1 },
          { op: 'const', id: 'v0', type: 'Int', value: 2, cost: 1 },
        ],
        terminator: { kind: 'return', value: 'v0' },
      }),
      'DUPLICATE_BINDING'
    );
  });

  test('rejects missing return and invalid control flow (wrong terminators, recursion, bad repeat step)', () => {
    // Missing terminator on function body
    expectValidationFailure(
      minimalModule({
        instructions: [{ op: 'const', id: 'v0', type: 'Int', value: 1, cost: 1 }],
      }),
      'MISSING_RETURN'
    );

    // yield instead of return at function root
    expectValidationFailure(
      minimalModule({
        instructions: [{ op: 'const', id: 'v0', type: 'Int', value: 1, cost: 1 }],
        terminator: { kind: 'yield', value: 'v0' },
      }),
      'MISSING_RETURN'
    );

    // return instead of yield inside if branch
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'const', id: 'c', type: 'Bool', value: 1, cost: 1 },
          {
            op: 'if',
            id: 'r',
            type: 'Int',
            cond: 'c',
            then: {
              instructions: [{ op: 'const', id: 't', type: 'Int', value: 1, cost: 1 }],
              terminator: { kind: 'return', value: 't' },
            },
            else: {
              instructions: [{ op: 'const', id: 'e', type: 'Int', value: 2, cost: 1 }],
              terminator: { kind: 'yield', value: 'e' },
            },
            cost: 1,
          },
        ],
        terminator: { kind: 'return', value: 'r' },
      }),
      'INVALID_CONTROL_FLOW'
    );

    // Direct recursion (callee === fnIndex)
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'charge', cost: 1 },
          { op: 'call', id: 'r', type: 'Int', callee: 0, args: [], cost: 0 },
        ],
        terminator: { kind: 'return', value: 'r' },
      }),
      'INVALID_CONTROL_FLOW'
    );

    // Entry function with parameters
    expectValidationFailure(
      {
        version: IR_VERSION,
        entry: 0,
        functions: [
          {
            name: 'main',
            params: [{ name: 'x', type: 'Int' }],
            returnType: 'Int',
            body: {
              instructions: [{ op: 'param', id: 'v0', type: 'Int', index: 0, cost: 1 }],
              terminator: { kind: 'return', value: 'v0' },
            },
          },
        ],
      },
      'INVALID_CONTROL_FLOW'
    );

    // Invalid repeat step signature (takes only 1 param instead of (T, Int))
    expectValidationFailure(
      minimalModule(
        {
          instructions: [
            { op: 'const', id: 'n', type: 'Int', value: 3, cost: 1 },
            { op: 'const', id: 's', type: 'Int', value: 0, cost: 1 },
            { op: 'repeat', id: 'r', type: 'Int', callee: 0, count: 'n', seed: 's', cost: 1 },
          ],
          terminator: { kind: 'return', value: 'r' },
        },
        [
          {
            name: 'badStep',
            params: [{ name: 'x', type: 'Int' }],
            returnType: 'Int',
            body: {
              instructions: [{ op: 'param', id: 'p0', type: 'Int', index: 0, cost: 1 }],
              terminator: { kind: 'return', value: 'p0' },
            },
          },
        ]
      ),
      'INVALID_CONTROL_FLOW'
    );

    // Forward call (callee > fnIndex) rejected to keep call graph acyclic
    expectValidationFailure(
      {
        version: IR_VERSION,
        entry: 1,
        functions: [
          {
            name: 'first',
            params: [],
            returnType: 'Int',
            body: {
              instructions: [{ op: 'call', id: 'r', type: 'Int', callee: 1, args: [], cost: 1 }],
              terminator: { kind: 'return', value: 'r' },
            },
          },
          {
            name: 'main',
            params: [],
            returnType: 'Int',
            body: {
              instructions: [{ op: 'const', id: 'v0', type: 'Int', value: 1, cost: 1 }],
              terminator: { kind: 'return', value: 'v0' },
            },
          },
        ],
      },
      'INVALID_CONTROL_FLOW'
    );
  });

  test('rejects non-terminating/zero-cost bodies and invalid fuel budgets', () => {
    // Zero-cost function body (violates strict fuel progress invariant)
    expectValidationFailure(
      minimalModule({
        instructions: [{ op: 'const', id: 'v0', type: 'Int', value: 0, cost: 0 }],
        terminator: { kind: 'return', value: 'v0' },
      }),
      'FUEL_BUDGET_ERROR'
    );

    // Negative cost
    expectValidationFailure(
      minimalModule({
        instructions: [{ op: 'const', id: 'v0', type: 'Int', value: 0, cost: -1 }],
        terminator: { kind: 'return', value: 'v0' },
      }),
      'FUEL_BUDGET_ERROR'
    );

    // charge with cost 0
    expectValidationFailure(
      minimalModule({
        instructions: [
          { op: 'charge', cost: 0 },
          { op: 'const', id: 'v0', type: 'Int', value: 0, cost: 1 },
        ],
        terminator: { kind: 'return', value: 'v0' },
      }),
      'FUEL_BUDGET_ERROR'
    );

    // Runtime fuel exhaustion on bounded repeat
    const exhaust = fromScalarIR(
      lowerScalar('program fn s(x:Int,i:Int)->Int{return x} return repeat(9998,42,s)')
    );
    const res = evaluateModule(exhaust);
    assert.deepEqual({ ok: res.ok, fault: res.fault }, { ok: false, fault: 'Limit' });
  });
});

describe('Phase 4: Optimizer legality & fault-preservation differential tests', () => {
  const optCases = [
    ['constant arithmetic fold', 'program return add(mul(6,7),sub(10,10))', { ok: true, value: 42 }, true],
    ['INT_MAX boundary exact', 'program return add(2147483646,1)', { ok: true, value: INT32_MAX }, true],
    ['INT_MIN boundary exact', 'program return sub(-2147483647,1)', { ok: true, value: INT32_MIN }, true],
    ['INT_MAX + 1 overflow preserved', 'program return add(2147483647,1)', { ok: false, fault: 'Overflow' }, false],
    ['INT_MIN - 1 overflow preserved', 'program return sub(-2147483648,1)', { ok: false, fault: 'Overflow' }, false],
    ['INT_MIN / -1 overflow preserved', 'program return div(-2147483648,-1)', { ok: false, fault: 'Overflow' }, false],
    ['mul overflow preserved', 'program return mul(65536,65536)', { ok: false, fault: 'Overflow' }, false],
    ['div by zero preserved', 'program return div(42,0)', { ok: false, fault: 'Division' }, false],
    ['fault order Division before Overflow', 'program return add(div(0,0),add(2147483647,1))', { ok: false, fault: 'Division' }, false],
    ['fault order Overflow before Division', 'program return add(add(2147483647,1),div(0,0))', { ok: false, fault: 'Overflow' }, false],
    ['lazy if true skips div-by-zero in else', 'program return if true { add(20,22) } else { div(1,0) }', { ok: true, value: 42 }, true],
    ['lazy if false skips INT_MIN/-1 in then', 'program return if eq(1,2) { div(-2147483648,-1) } else { sub(0,7) }', { ok: true, value: -7 }, true],
    ['lazy if with trapping cond preserves Division', 'program return if eq(div(1,0),0) { 1 } else { 1 }', { ok: false, fault: 'Division' }, false],
    ['dead-branch inside nested if', 'program return if not(false) { if lt(-7,2) { div(-7,2) } else { div(1,0) } } else { add(2147483647,1) }', { ok: true, value: -3 }, true],
  ];

  for (const [label, source, expected, expectFold] of optCases) {
    test(label, () => {
      const unopt = fromScalarIR(lowerScalar(source));
      const { module: opt, stats } = optimizeModule(unopt);

      const eq = verifyEquivalence(unopt, opt);
      assert.equal(eq.equivalent, true, eq.reason);
      assert.equal(eq.outcome.ok, expected.ok);
      if (expected.ok) assert.equal(eq.outcome.value, expected.value);
      else assert.equal(eq.outcome.fault, expected.fault);

      if (expectFold) {
        assert.ok(
          stats.constantsFolded + stats.branchesEliminated > 0,
          'Expected optimizer to simplify safe expression'
        );
      }
    });
  }

  test('copy propagation preserves exact fuel and value', () => {
    const mod = minimalModule({
      instructions: [
        { op: 'const', id: 'v0', type: 'Int', value: 99, cost: 1 },
        { op: 'copy', id: 'v1', type: 'Int', src: 'v0', cost: 1 },
        { op: 'copy', id: 'v2', type: 'Int', src: 'v1', cost: 2 },
      ],
      terminator: { kind: 'return', value: 'v2' },
    });
    const { module: opt, stats } = optimizeModule(mod);
    assert.ok(stats.copiesPropagated > 0);
    assert.equal(opt.functions[0].body.instructions.length, 1);
    assert.equal(opt.functions[0].body.instructions[0].cost, 4);

    const eq = verifyEquivalence(mod, opt, { probeFuels: [0, 1, 2, 3, 4, 5] });
    assert.equal(eq.equivalent, true, eq.reason);
    assert.equal(eq.outcome.value, 99);
    assert.equal(eq.outcome.fuelUsed, 4);
  });

  test('dead trapping instruction is never eliminated and fuel barrier before trap is preserved', () => {
    const mod = minimalModule({
      instructions: [
        { op: 'const', id: 'c0', type: 'Int', value: 1, cost: 1 },
        { op: 'const', id: 'c1', type: 'Int', value: 0, cost: 1 },
        { op: 'const', id: 'unusedPure', type: 'Int', value: 77, cost: 2 },
        { op: 'div', id: 'unusedTrap', type: 'Int', lhs: 'c0', rhs: 'c1', cost: 1 },
        { op: 'const', id: 'ret', type: 'Int', value: 123, cost: 1 },
      ],
      terminator: { kind: 'return', value: 'ret' },
    });
    const { module: opt } = optimizeModule(mod);
    assert.ok(opt.functions[0].body.instructions.some(i => i.op === 'div'));

    // Check every fuel value from 0 to 7: Limit at 0..4, Division at >= 5!
    const eq = verifyEquivalence(mod, opt, { probeFuels: [0, 1, 2, 3, 4, 5, 6, 7] });
    assert.equal(eq.equivalent, true, eq.reason);
    assert.equal(evaluateModule(opt, { fuel: 4 }).fault, 'Limit');
    assert.equal(evaluateModule(opt, { fuel: 5 }).fault, 'Division');

    // Also verify a trailing dead pure binding AFTER a trap is NEVER hoisted before the trap.
    const afterTrap = minimalModule({
      instructions: [
        { op: 'const', id: 'a', type: 'Int', value: 1, cost: 1 },
        { op: 'const', id: 'b', type: 'Int', value: 0, cost: 1 },
        { op: 'div', id: 'trap', type: 'Int', lhs: 'a', rhs: 'b', cost: 1 },
        { op: 'const', id: 'deadAfter', type: 'Int', value: 9, cost: 3 },
      ],
      terminator: { kind: 'return', value: 'trap' },
    });
    const { module: optAfter } = optimizeModule(afterTrap);
    const eqAfter = verifyEquivalence(afterTrap, optAfter, { probeFuels: [0, 1, 2, 3, 4, 5, 6] });
    assert.equal(eqAfter.equivalent, true, eqAfter.reason);
    assert.equal(evaluateModule(optAfter, { fuel: 2 }).fault, 'Limit');
    assert.equal(evaluateModule(optAfter, { fuel: 3 }).fault, 'Division');
  });

  test('legality checker detects illegal fuel-dropping or fault-dropping rewrites', () => {
    const orig = fromScalarIR(lowerScalar('program return add(1,2)'));
    const illegalFuelDrop = minimalModule({
      instructions: [{ op: 'const', id: 'v0', type: 'Int', value: 3, cost: 1 }],
      terminator: { kind: 'return', value: 'v0' },
    });
    const checkFuel = verifyEquivalence(orig, illegalFuelDrop);
    assert.equal(checkFuel.equivalent, false);

    const trapOrig = fromScalarIR(lowerScalar('program return div(-2147483648,-1)'));
    const illegalFoldTrap = minimalModule({
      instructions: [{ op: 'const', id: 'v0', type: 'Int', value: INT32_MIN, cost: 3 }],
      terminator: { kind: 'return', value: 'v0' },
    });
    const checkTrap = verifyEquivalence(trapOrig, illegalFoldTrap);
    assert.equal(checkTrap.equivalent, false);
  });
});

describe('Phase 4/5: Cross-target differential equivalence (pure interpreter vs Typed IR vs compiler/lowering)', () => {
  test('matches runelle/pure.js across all compiler/scalar-cases fixtures (unoptimized and optimized IR + emitters)', () => {
    for (const [rawSource, expected] of scalarCases.cases) {
      const source = rawSource.trimStart().startsWith('program') ? rawSource : 'program ' + rawSource;
      let interpOutcome;
      try {
        interpOutcome = { ok: true, value: runPure(source) };
      } catch (err) {
        interpOutcome = { ok: false, fault: err.detail?.code };
      }

      if (typeof expected === 'string') {
        assert.deepEqual(interpOutcome, { ok: false, fault: expected }, source);
      } else {
        assert.deepEqual(interpOutcome, { ok: true, value: expected }, source);
      }

      const scalarIr = lowerScalar(source);
      verifyScalar(scalarIr);

      // Existing emitters must accept every valid lowered scalar program deterministically.
      const rustSrc = emitPure(source);
      assert.ok(rustSrc.includes('pub extern "C" fn execute()->i64'));
      const coffA = emitX64Object(scalarIr);
      const coffB = emitX64Object(scalarIr);
      assert.deepEqual(coffA, coffB);
      assert.equal(coffA.readUInt16LE(0), 0x8664);

      const typedMod = fromScalarIR(scalarIr);
      const evalUnopt = evaluateModule(typedMod);
      const { module: optMod } = optimizeModule(typedMod);
      const eq = verifyEquivalence(typedMod, optMod);

      assert.equal(eq.equivalent, true, 'Optimizer broke parity for: ' + source);
      assert.equal(evalUnopt.ok, interpOutcome.ok, source);
      if (interpOutcome.ok) {
        assert.equal(evalUnopt.value, interpOutcome.value, source);
      } else {
        assert.equal(evalUnopt.fault, interpOutcome.fault, source);
      }
    }
  });

  test('matches lowering/, lowering/single, nested/, int32/, and wide/ bridges against Typed IR evaluator and interpreter', () => {
    const flatSamples = [
      'program return 1',
      'program return 007',
      'program return add(1,0)',
      'program return add(999,999)',
    ];
    for (const text of flatSamples) {
      const bytes = Buffer.from(text);
      const r1 = loweringBridge.compile(bytes);
      const r2 = loweringSingle.compile(bytes);
      assert.deepEqual(r1.ir, r2.ir);
      assert.deepEqual(r1.ir, lowerScalar(text));

      const mod = fromScalarIR(r1.ir);
      const { module: opt } = optimizeModule(mod);
      assert.equal(verifyEquivalence(mod, opt).equivalent, true);
      assert.equal(evaluateModule(mod).value, runPure(text));
    }

    const nestedSamples = [
      'program return sub(add(1,2),9)',
      'program return sub(1,add(2,9))',
      'program return sub(sub(1,2),9)',
      'program return sub(1,sub(2,9))',
    ];
    for (const text of nestedSamples) {
      const { ir } = nestedBridge.compile(Buffer.from(text));
      assert.deepEqual(ir, lowerScalar(text));
      const mod = fromScalarIR(ir);
      const { module: opt } = optimizeModule(mod);
      assert.equal(verifyEquivalence(mod, opt).equivalent, true);
      assert.equal(evaluateModule(mod).value, runPure(text));
    }

    const int32Samples = [
      ['program return -2147483648', { ok: true, value: INT32_MIN }],
      ['program return 2147483647', { ok: true, value: INT32_MAX }],
      ['program return add(2147483647,1)', { ok: false, fault: 'Overflow' }],
      ['program return add(-1,sub(2,3))', { ok: true, value: -2 }],
    ];
    for (const [text, expected] of int32Samples) {
      const { ir } = int32Bridge.compile(Buffer.from(text));
      assert.deepEqual(ir, lowerScalar(text));
      const mod = fromScalarIR(ir);
      const { module: opt } = optimizeModule(mod);
      assert.equal(verifyEquivalence(mod, opt).equivalent, true);
      const res = evaluateModule(mod);
      assert.equal(res.ok, expected.ok);
      if (expected.ok) {
        assert.equal(res.value, expected.value);
        assert.equal(runPure(text), expected.value);
      } else {
        assert.equal(res.fault, expected.fault);
        assert.throws(() => runPure(text), e => e.detail?.code === expected.fault);
      }
    }

    const wideSamples = [
      ['program return sub(-2147483648,1)', { ok: false, fault: 'Overflow' }],
      ['program return sub(2147483647,-1)', { ok: false, fault: 'Overflow' }],
      ['program return sub(-2147483648,-2147483648)', { ok: true, value: 0 }],
      ['program return add(2147483647,-2147483648)', { ok: true, value: -1 }],
      ['program return sub(0,-2147483648)', { ok: false, fault: 'Overflow' }],
    ];
    for (const [text, expected] of wideSamples) {
      const { ir } = wideBridge.compile(Buffer.from(text));
      assert.deepEqual(ir, lowerScalar(text));
      const mod = fromScalarIR(ir);
      const { module: opt } = optimizeModule(mod);
      assert.equal(verifyEquivalence(mod, opt).equivalent, true);
      const res = evaluateModule(mod);
      assert.equal(res.ok, expected.ok);
      if (expected.ok) {
        assert.equal(res.value, expected.value);
        assert.equal(runPure(text), expected.value);
      } else {
        assert.equal(res.fault, expected.fault);
        assert.throws(() => runPure(text), e => e.detail?.code === expected.fault);
      }
    }
  });

  test('matches exact fuel boundaries on repeat(9997..9998) and compiler examples', () => {
    const okSrc = 'program fn s(x:Int,i:Int)->Int{return x} return repeat(9997,42,s)';
    const okMod = fromScalarIR(lowerScalar(okSrc));
    const okRes = evaluateModule(okMod);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.value, 42);
    assert.equal(okRes.fuelUsed, 10000);
    assert.equal(okRes.fuelRemaining, 0);
    assert.equal(runPure(okSrc), 42);

    const limitSrc = 'program fn s(x:Int,i:Int)->Int{return x} return repeat(9998,42,s)';
    const limitMod = fromScalarIR(lowerScalar(limitSrc));
    const limitRes = evaluateModule(limitMod);
    assert.equal(limitRes.ok, false);
    assert.equal(limitRes.fault, 'Limit');
    assert.throws(() => runPure(limitSrc), e => e.detail?.code === 'Limit');

    const digitSrc = fs.readFileSync('compiler/digit.runelle', 'utf8');
    const digitMod = fromScalarIR(lowerScalar(digitSrc));
    const { module: digitOpt } = optimizeModule(digitMod);
    assert.equal(verifyEquivalence(digitMod, digitOpt).equivalent, true);
    assert.equal(evaluateModule(digitMod).value, runPure(digitSrc));
  });
});

describe('Phase 5: Static ABI layout & alignment fixtures (x86-64 System V POSIX vs Darwin arm64)', () => {
  const sysv = 'x86_64-sysv-posix';
  const darwin = 'arm64-apple-darwin';

  test('explicitly marks x86-64 System V POSIX runtime as not verified on Darwin arm64', () => {
    assert.equal(TARGETS[sysv].runtimeVerifiedOnDarwinArm64, false);
    assert.equal(TARGETS[darwin].runtimeVerifiedOnDarwinArm64, true);
    assert.deepEqual(TARGETS[darwin].reservedRegs, ['x18']);
    assert.equal(TARGETS[sysv].stackAlign, 16);
    assert.equal(TARGETS[darwin].stackAlign, 16);
    assert.equal(TARGETS[sysv].intArgRegs.length, 6);
    assert.equal(TARGETS[darwin].intArgRegs.length, 8);
  });

  test('verifies nominal struct field offsets, interior padding, and tail padding on both LP64 targets', () => {
    // 1. Padded scalar record: { flag: Bool, value: Int, ok: Bool }
    // Expected: flag@0 (1B), pad 3B, value@4 (4B), ok@8 (1B), tail pad 3B -> size 12, align 4
    const scalarRecord = [
      { name: 'flag', type: 'Bool' },
      { name: 'value', type: 'Int' },
      { name: 'ok', type: 'Bool' },
    ];
    for (const target of [sysv, darwin]) {
      const lay = layoutStruct(scalarRecord, target);
      assert.equal(lay.size, 12);
      assert.equal(lay.align, 4);
      assert.equal(lay.tailPadding, 3);
      assert.deepEqual(
        lay.fields.map(f => [f.name, f.offset, f.size, f.paddingBefore]),
        [
          ['flag', 0, 1, 0],
          ['value', 4, 4, 3],
          ['ok', 8, 1, 0],
        ]
      );
    }

    // 2. Host interop buffer record: { tag: Byte, view: BytesView, count: Int }
    // Expected: tag@0 (1B), pad 7B, view@8 (16B, align 8), count@24 (4B), tail pad 4B -> size 32, align 8
    const viewRecord = [
      { name: 'tag', type: 'Byte' },
      { name: 'view', type: 'BytesView' },
      { name: 'count', type: 'Int' },
    ];
    for (const target of [sysv, darwin]) {
      const lay = layoutStruct(viewRecord, target);
      assert.equal(lay.size, 32);
      assert.equal(lay.align, 8);
      assert.equal(lay.tailPadding, 4);
      assert.deepEqual(
        lay.fields.map(f => [f.name, f.offset, f.size, f.paddingBefore]),
        [
          ['tag', 0, 1, 0],
          ['view', 8, 16, 7],
          ['count', 24, 4, 0],
        ]
      );
    }

    // 3. Nested nominal struct (Token-like): Span { start: Int, stop: Int } inside Token { kind: Byte, span: Span, ok: Bool }
    // Span: size 8, align 4. Token: kind@0 (1B), pad 3B, span@4 (8B), ok@12 (1B), tail pad 3B -> size 16, align 4.
    const registry = new Map();
    const spanSysv = layoutStruct([{ name: 'start', type: 'Int' }, { name: 'stop', type: 'Int' }], sysv);
    assert.equal(spanSysv.size, 8);
    assert.equal(spanSysv.align, 4);
    registry.set('Span', spanSysv);

    for (const target of [sysv, darwin]) {
      const tok = layoutStruct(
        [
          { name: 'kind', type: 'Byte' },
          { name: 'span', type: 'Span' },
          { name: 'ok', type: 'Bool' },
        ],
        target,
        registry
      );
      assert.equal(tok.size, 16);
      assert.equal(tok.align, 4);
      assert.equal(tok.tailPadding, 3);
      assert.deepEqual(tok.fields.map(f => [f.name, f.offset]), [
        ['kind', 0],
        ['span', 4],
        ['ok', 12],
      ]);
    }
  });

  test('verifies nominal tagged enum layout and alignment on both LP64 targets', () => {
    // Unit-only enum: tag u32 -> size 4, align 4
    for (const target of [sysv, darwin]) {
      const unitEnum = layoutEnum([{ name: 'Low' }, { name: 'High' }], target);
      assert.equal(unitEnum.size, 4);
      assert.equal(unitEnum.align, 4);
      assert.equal(unitEnum.payloadOffset, null);
    }

    // Payload enum with Int and BytesView: tag@0 (4B), pad 4B, payload@8 (16B, align 8) -> size 24, align 8
    for (const target of [sysv, darwin]) {
      const mixedEnum = layoutEnum(
        [
          { name: 'Empty' },
          { name: 'Num', payload: 'Int' },
          { name: 'Slice', payload: 'BytesView' },
        ],
        target
      );
      assert.equal(mixedEnum.tagOffset, 0);
      assert.equal(mixedEnum.payloadOffset, 8);
      assert.equal(mixedEnum.payloadSize, 16);
      assert.equal(mixedEnum.size, 24);
      assert.equal(mixedEnum.align, 8);
    }
  });

  test('verifies aggregate call & return ABI classification differences (System V x86-64 vs Darwin arm64)', () => {
    // Small 12-byte struct: register-passed and register-returned on both targets
    const small = layoutStruct(
      [{ name: 'a', type: 'Int' }, { name: 'b', type: 'Int' }, { name: 'c', type: 'Int' }],
      sysv
    );
    assert.deepEqual(classifyAggregateCall(small, sysv), {
      target: sysv,
      passMode: 'registers',
      returnMode: 'registers',
      regCount: 2,
      returnRegs: ['rax', 'rdx'],
    });
    assert.deepEqual(classifyAggregateCall(small, darwin), {
      target: darwin,
      passMode: 'registers',
      returnMode: 'registers',
      regCount: 2,
      returnRegs: ['x0', 'x1'],
    });

    // Large 24-byte struct: indirect sret (rdi on System V x86-64 vs x8 on Darwin arm64)
    const large = layoutStruct(
      [{ name: 'v', type: 'BytesView' }, { name: 'n', type: 'Int64' }],
      sysv
    );
    assert.equal(large.size, 24);
    assert.deepEqual(classifyAggregateCall(large, sysv), {
      target: sysv,
      passMode: 'stack-memory',
      returnMode: 'indirect-sret',
      regCount: 0,
      sretReg: 'rdi',
    });
    assert.deepEqual(classifyAggregateCall(large, darwin), {
      target: darwin,
      passMode: 'indirect-copy-ptr',
      returnMode: 'indirect-sret',
      regCount: 0,
      sretReg: 'x8',
    });
  });

  test('rejects empty structs, empty enums, and unknown ABI targets', () => {
    assert.throws(() => layoutStruct([], darwin), /at least one field/);
    assert.throws(() => layoutEnum([], sysv), /at least one variant/);
    assert.throws(() => layoutStruct([{ name: 'a', type: 'Int' }], 'win64-msvc'), /Unknown ABI target/);
  });
});
