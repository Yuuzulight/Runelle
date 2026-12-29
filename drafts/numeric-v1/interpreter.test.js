'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const pure = require('../../runelle/pure');
const header = 'program numeric_v1 ';
const expr = x => header + 'return ' + x;
const reject = (fn, code) => assert.throws(fn, e => e.detail?.code === code, code);

test('classic opt-in only, no new global names or input effects', async () => {
  for (const name of ['numeric_v1','Int64','i64','widen64','add64','narrow64']) {
    const body = 'fn '+name+'(x:Int)->Int{return x} return '+name+'(7)';
    for (const mode of ['program ', 'system ']) assert.equal(pure.run(mode + body), 7);
    if (name !== 'numeric_v1') reject(() => pure.parse(header + body), 'Reserved');
  }
  for (const prefix of ['system numeric_v1','program numeric_v2','program input Bytes numeric_v1',
    'program strings numeric_v1','program numeric_v1 input Bytes','program numeric_v1 strings',
    'program numeric_v1 import M.f','program numeric_v1 const x:Int=1',
    'program numeric_v1 struct P{x:Int}', 'program numeric_v1 enum E{A}',
    'program numeric_v1 collection C<Int,4>', 'program numeric_v1 trait T{}',
    'program numeric_v1 impl T for Int{}','program numeric_v1 fn f<T>(x:T)->T{return x}',
    'program numeric_v1 fn f(x:Int)->Int ensures true {return x}',
    'program numeric_v1 fn f(x:Int)->Int{return x} trait T{}'])
    reject(() => pure.parse(prefix+' return 0'), 'UnsupportedNumericV1');
  reject(() => pure.parse(expr('0'), ['module M']), 'UnsupportedNumericV1');
  reject(() => pure.run(expr('0'), new Uint8Array()), 'UnexpectedInput');
  reject(() => pure.parse(expr('if false { input() } else { 0 }')), 'Unknown');
  let calls = 0;
  const runner = require('../../runelle').createRunner({authorize: () => ++calls});
  assert.equal((await runner.run(expr('0'))).error.code, 'Syntax');
  assert.equal(calls, 0);
});

test('reject the entire profile at non-interpreter boundaries', () => {
  for (const src of [expr('0'), expr('if true { 0 } else { narrow64(i64(1)) }'),
    header+'fn unused(x:Int64)->Int64{return x} return 0']) {
    for (const action of [pure.parseScalar, pure.runResult, pure.runEnumResult,
      require('../../runelle/verify').verify, require('../../runelle/replay').replay,
      require('../../compiler/pure').emitPure, require('../../compiler/scalar').lower,
      require('../../compiler/native').native, require('../../compiler/opt/ir').lowerFromPure,
      require('../../tools/profiler').profilePure])
      reject(() => action(src), 'UnsupportedNumericV1');
    reject(() => require('../../compiler/opt/ir').lowerFromPure(pure.parse(src)), 'UnsupportedNumericV1');
    for (const action of [require('../../compiler/aot').emitRust, require('../../compiler/wasm').compileWasm])
      reject(() => action(src), 'Syntax');
  }
});

test('literal grammar, static checks in both arms and unused functions', () => {
  for (const n of ['-0','0000000000000000000']) assert.equal(pure.run(expr('narrow64(i64('+n+'))')),0);
  for (const n of ['9223372036854775808','-9223372036854775809','0'.repeat(20),'9'.repeat(8000)])
    reject(() => pure.parse(expr('if true { 1 } else { narrow64(i64('+n+')) }')), 'Range');
  for (const n of ['','+1','--1','1.0','1e3','2,3','true','widen64(1)','0x22'])
    reject(() => pure.parse(expr('narrow64(i64('+n+'))')), 'Syntax');
  for (const x of ['widen64(true)','add64(i64(1),1)','narrow64(1)','narrow64(i64(1),1)',
    'eq(i64(0),i64(0))','if true { 0 } else { i64(1) }','add(i64(1),i64(2))'])
    reject(() => pure.parse(expr('if true { 0 } else { '+x+' }')), 'Type');
  reject(() => pure.parse(header+'fn f(x:Int64)->Int{return x} return true'), 'Type');
  reject(() => pure.parse(expr('widen64(2147483648)')), 'Range');
  reject(() => pure.parse(expr('if false { i64(1) } else { i64(2) }')), 'ScalarRoot');
  assert.equal(pure.run(expr('eq(narrow64(if true { i64(3) } else { i64(5) }),3)')),true);
});

test('node fuel, stack bounds and first fault', () => {
  const count = n => header+'fn f(x:Int64,i:Int)->Int64{return add64(x,widen64(i))} '+
    'return narrow64(repeat('+n+',i64(0),f))';
  assert.equal(pure.run(count(2499)), 2499*2498/2);
  reject(() => pure.run(count(2500)), 'Limit');
  const depth = n => expr('narrow64('+'add64(i64(0),'.repeat(n)+'i64(1)'+')'.repeat(n+1));
  assert.equal(pure.run(depth(30)),1);
  reject(() => pure.parse(depth(31)), 'Limit');
  const height = n => header+'fn f0(x:Int64)->Int64{return x} '+
    Array.from({length:n},(_,i)=>'fn f'+(i+1)+'(x:Int64)->Int64{return f'+i+'(x)} ').join('')+
    'return narrow64(f'+n+'(i64(1)))';
  assert.equal(pure.run(height(61)),1);
  reject(() => pure.parse(height(62)), 'Limit');
  const overflow = 'add64(i64(9223372036854775807),i64(1))';
  const div = 'widen64(div(1,0))';
  for (const [x,y,code] of [[div,overflow,'Division'],[overflow,div,'Overflow']])
    reject(() => pure.run(expr('narrow64(add64('+x+','+y+'))')),code);
});

test('independent signed-width oracle with cancellation after each addition', () => {
  // BigInt.asIntN is only a representability test here. No production codec or bounds.
  const fits = (bits,x) => BigInt.asIntN(bits,x) === x;
  const values = new Set([0n,1n,-1n]);
  for (const k of [31n,53n,63n]) for (const sign of [-1n,1n])
    for (const delta of [-1n,0n,1n]) {
      const x = sign * (2n ** k) + delta;
      if (fits(64,x)) values.add(x);
    }
  for (const a of values) for (const b of values) {
    // A wrapped first sum could be hidden by the cancelling addend.
    for (const c of [0n, fits(64,-b) ? -b : -a].filter(x => fits(64,x))) {
      const source = expr('narrow64(add64(add64(i64('+a+'),i64('+b+')),i64('+c+')))');
      const total = a + b + c;
      if (!fits(64,a+b) || !fits(32,total)) reject(() => pure.run(source),'Overflow');
      else assert.equal(pure.run(source), Number(total), source);
    }
  }
});

test('draft #99 acceptance corpus through the CLI', () => {
  require('node:child_process').execFileSync(process.execPath,
    [require.resolve('./check.cjs'), '--candidate'], {timeout: 60000});
});
