'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { parse, parseScalar, run } = require('./runelle/pure');
const { check } = require('./runelle/check');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { lower, verify: verifyIR } = require('./compiler/scalar');
const { object } = require('./compiler/x64');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { emit: seedEmit } = require('./bootstrap/darwin/arm64/emit');
const themed = readFileSync('examples/system/geis-invoke.runelle','utf8');
const classic = themed.replace(/^system\b/,'program').replace(/\bart\b/g,'fn')
  .replace(/\bgeis\b/g,'requires').replace(/\binvoke /g,'');
const fails = (fn,code,line) => assert.throws(fn,e => e.detail?.code === code &&
  (line === undefined || e.detail.line === line));

test('contextual aliases lower to the exact classic AST, Rust and native object', () => {
  assert.deepEqual(parse(themed),parse(classic));
  assert.deepEqual(parseScalar(themed),parseScalar(classic));
  assert.equal(run(themed),4);
  assert.equal(run(classic),4);
  const themedIR = lower(themed), classicIR = lower(classic);
  verifyIR(themedIR);
  assert.deepEqual(themedIR,classicIR);
  assert.equal(emitPure(themed),emitPure(classic));
  assert.deepEqual(object(themedIR),object(classicIR));
});

test('geis uses the existing static proof and replay obligations, not runtime authorization', () => {
  const report = JSON.parse(JSON.stringify(verify(themed)));
  assert.deepEqual(report,JSON.parse(JSON.stringify(verify(classic))));
  assert.deepEqual(replay(themed,report),['proved']);
  assert.deepEqual(replay(classic,report),['proved']);
  assert.throws(() => replay(themed,[{...report[0],obligations:[]}]));
  // A genuinely proved function can still be called outside its assumption.
  // The proof concerns admissible inputs; there is no automatic runtime guard.
  const outside = 'system art ward(x:Int)->Int geis lt(x,0) ensures true {return x} return invoke ward(2)';
  const outsideClassic = 'program fn ward(x:Int)->Int requires lt(x,0) ensures true {return x} return ward(2)';
  const outsideReport = JSON.parse(JSON.stringify(verify(outside)));
  assert.deepEqual(outsideReport,JSON.parse(JSON.stringify(verify(outsideClassic))));
  assert.deepEqual(replay(outside,outsideReport),['proved']);
  assert.equal(run(outside),2);
  assert.equal(run(outsideClassic),2);
  assert.equal(emitPure(outside),emitPure(outsideClassic));
  const source = (clauses,body='x') => 'system art f(x:Int)->Int '+clauses+' {return '+body+'} return invoke f(2)';
  for (const [clauses,body,status,reason] of [
    ['geis false','x','unknown','Inconsistent'],
    ['geis eq(div(1,0),0)','x','unknown','PossibleDivision'],
    ['geis lt(x,0) geis lt(0,x)','x','unknown','Inconsistent'],
    ['geis true ensures false','x','refuted',undefined],
  ]) {
    const spell = source(clauses,body);
    const old = spell.replace(/^system\b/,'program').replace(/\bart\b/g,'fn')
      .replace(/\bgeis\b/g,'requires').replace(/\binvoke /g,'');
    const result = JSON.parse(JSON.stringify(verify(spell)));
    assert.deepEqual(result,JSON.parse(JSON.stringify(verify(old))));
    assert.deepEqual(replay(spell,result),[status]);
    if (reason) assert.equal(result[0].reason,reason);
    // Ghost clauses are erased for both spellings, even when false or faulting.
    assert.equal(run(spell),2);
    assert.equal(run(old),2);
    assert.equal(emitPure(spell),emitPure(old));
  }
});

test('invoke preserves call argument order, specialization, source and fuel limits', () => {
  const call = 'system art f(a:Int,b:Int)->Int{return b} return invoke f(div(1,0),mul(65536,65536))';
  fails(() => run(call),'Division');
  fails(() => run(call.replace('invoke ','')),'Division');
  const generic = 'system art keep<T>(x:T)->T{return x} return invoke keep<Int>(7)';
  assert.deepEqual(parse(generic),parse(generic.replace('invoke ','')));
  assert.equal(run(generic),7);
  fails(() => parseScalar(generic),'UnsupportedGenerics');
  assert.equal(run('system rune n:Int=invoke add(1,2); return n'),3);
  fails(() => parse('system rune n:Int=invoke missing(1); return n'),'ConstantEffect');
  const fold = 'system art step(x:Int,i:Int)->Int{return x} art keep(x:Int)->Int{return x} return repeat(';
  assert.equal(run(fold+'9995,invoke keep(42),step)'),42);
  assert.equal(run(fold+'9995,keep(42),step)'),42);
  fails(() => run(fold+'9996,invoke keep(42),step)'),'Limit');
  fails(() => parse('system return invoke add(1,2)'+' '.repeat(8192)),'Source');
  fails(() => parse('system\nreturn invoke\nmissing(1)'),'Unknown',3);
  fails(() => parse('system\nart f(x:Int)->Int\n geis 1\n {return x} return f(2)'),'Type',4);
});

test('invoke and geis remain ordinary identifiers, even in themed units', () => {
  for (const name of ['invoke','geis']) {
    assert.equal(run('program fn '+name+'(x:Int)->Int{return x} return '+name+'(1)'),1);
    assert.equal(run('system art '+name+'(x:Int)->Int{return x} return '+name+'(1)'),1);
  }
  assert.equal(run('system art invoke(x:Int)->Int{return x} return invoke invoke(7)'),7);
  assert.equal(run('system art invoke<T>(x:T)->T{return x} return invoke<Int>(7)'),7);
  assert.equal(run('system art geis(invoke:Int)->Int{return invoke} return invoke geis(4)'),4);
  assert.equal(run('system art geis(x:Int)->Bool{return lt(x,5)} art f(geis:Int)->Int geis geis(geis) {return geis} return invoke f(2)'),2);
  assert.equal(run('system form invoke(geis:Int) return generate invoke(3).geis'),3);
  assert.equal(run('system rune invoke:Int=1; rune geis:Bool=true; return if geis {invoke} else {0}'),1);
  assert.equal(run('system strings rune geis:Int=7; return "invoke geis ${geis}"'),'invoke geis 7');
  assert.equal(run('system access invoke.geis return invoke geis(2)',undefined,
    ['domain invoke export art geis(x:Int)->Int{return invoke add(x,2)}']),4);
  assert.equal(run('system access geis.invoke return invoke(3)',undefined,
    ['domain geis export art invoke(x:Int)->Int{return x}']),3);
});

test('unsupported prefix targets, malformed contracts and host permissions remain rejected', () => {
  for (const [source,code] of [
    ['system return invoke missing(1)','Unknown'],
    ['system return invoke add(true,1)','Type'],
    ['system return invoke add(1)','Type'],
    ['system form P(x:Int) return invoke P(1).x','Unknown'],
    ['system art step(x:Int,i:Int)->Int{return x} return invoke repeat(1,2,step)','Unknown'],
    ['system input Bytes return invoke byte(input(),0)','Unknown'],
    ['system return invoke read()','Unknown'],
    ['system art f(x:Int)->Int geis 1 {return x} return f(2)','Type'],
    ['system art f(x:Int)->Int geis eq(result,1) {return x} return f(2)','Unknown'],
    ['system art f(result:Int)->Int geis true {return result} return f(2)','Reserved'],
    ['system art f(x:Int)->Int ensures true geis true {return x} return f(2)','Syntax'],
    ['program fn f(x:Int)->Int geis true {return x} return f(2)','Syntax'],
    ['program return invoke add(1,2)','Unknown'],
  ]) fails(() => parse(source),code);
  fails(() => parse('system\nart f(x:Int)->Int requires true {return x} return f(2)'),'Reserved',2);
  fails(() => parse('system\nart authority()->Int{return 1} return 0'),'Reserved',2);
  fails(() => parse('system\nart f(x:Int)->Int geis authority {return x} return 0'),'Reserved',2);
  const greet = readFileSync('examples/system/greet.runelle','utf8');
  fails(() => check(greet.replace('await input.read','invoke input.read')),'Syntax');
  for (const name of ['invoke','geis'])
    assert.equal(check(greet.replaceAll('greeting',name)).result,name);
  fails(() => emitRust(themed),'Syntax');
  const data = 'system form P(x:Int) art f(x:Int)->Int geis true {return x} return invoke f(1)';
  assert.equal(run(data),1);
  for (const target of [lower,emitPure,verify])
    fails(() => target(data),'UnsupportedData');
  // The independent bootstrap seed is not silently extended with the aliases.
  assert.throws(() => seedEmit('system return invoke add(1,2)'),/Invalid or unsupported source/);
  assert.throws(() => seedEmit('system art f(x:Int)->Int geis true {return x} return f(2)'),/Invalid or unsupported source/);
});
