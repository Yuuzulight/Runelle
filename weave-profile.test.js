'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { parse, parseScalar, run } = require('./runelle/pure');
const { profilePure } = require('./tools/profiler');
const { lower, verify: validateScalar } = require('./compiler/scalar');
const { emitPure } = require('./compiler/pure');
const { object } = require('./compiler/x64');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const source = readFileSync('examples/system/weave.runelle','utf8');
const classic = source.replace(/^system weaves\b/,'program').replace(/\bart\b/g,'fn')
  .replace('weave combination(x:Int)->Int = kindle -> shape;',
    'fn combination(x:Int)->Int {return shape(kindle(x))}')
  .replace('invoke combination','combination');
const fail = (fn,code,line) => assert.throws(fn,e=>e.detail?.code === code &&
  (line === undefined || e.detail.line === line));
const profile = (s,fuel) => JSON.parse(profilePure(s,{maxFuel:fuel}).toJSON());
const base = 'system weaves art first(x:Int)->Int {return add(x,1)} '+
  'art second(x:Int)->Int {return mul(x,2)} ';
const compose = (chain,signature='x:Int',result='Int') => base+
  'weave combo('+signature+')->'+result+' = '+chain+'; return combo(20)';

test('typed weave chain is the exact ordinary nested checked call representation', () => {
  assert.equal(run(source),42);
  assert.equal(run(classic),42);
  assert.deepEqual(parse(source),parse(classic));
  assert.deepEqual(parseScalar(source),parseScalar(classic));
  assert.deepEqual(lower(source),lower(classic));
  validateScalar(lower(source));
  assert.equal(emitPure(source),emitPure(classic));
  assert.deepEqual(object(lower(source)),object(lower(classic)));
  for (let fuel=0;fuel<=12;fuel++) assert.deepEqual(profile(source,fuel),profile(classic,fuel));
  const report = profile(source,10000);
  assert.equal(report.fuel.used,11);
  assert.equal(report.functions.combination.calls,1);
  assert.equal(report.functions.kindle.calls,1);
  assert.equal(report.functions.shape.calls,1);
  assert.deepEqual(report.trace.events.filter(e=>e.kind==='call_enter').map(e=>e.fn),
    ['combination','kindle','shape']);
});

test('weave type transitions and first fault preserve ordinary call order and fuel', () => {
  assert.equal(run('system weaves art test(x:Int)->Bool {return lt(x,10)} '+
    'art choose(b:Bool)->Int {return if b {42} else {0}} '+
    'weave combo(x:Int)->Int = test -> choose; return combo(3)'),42);
  const broken = 'system weaves art one(x:Int)->Int {return div(x,0)} '+
    'art two(x:Int)->Int {return add(2147483647,1)} weave both(x:Int)->Int = one -> two; return both(1)';
  const ordinary = broken.replace('system weaves','program').replace(/\bart\b/g,'fn')
    .replace('weave both(x:Int)->Int = one -> two;','fn both(x:Int)->Int {return two(one(x))}');
  fail(()=>run(broken),'Division');
  for(let fuel=0;fuel<=15;fuel++) assert.deepEqual(profile(broken,fuel),profile(ordinary,fuel));
  assert.equal(profile(broken,10000).functions.two,undefined);
  const identity = 'system weaves art id(x:Int)->Int {return x} weave w(x:Int)->Int = ';
  const chain = n => identity+Array(n).fill('id').join(' -> ')+'; return w(42)';
  assert.equal(run(chain(31)),42);
  fail(()=>parse(chain(32)),'Limit');
  fail(()=>run(compose('first -> second').replace('combo(20)','combo(2147483647)')),'Overflow');
});

test('weave is opt-in contextual and rejects unsupported or mismatched composition', () => {
  for (const h of ['system','program','system weaves']) {
    const k=h==='program'?'fn':'art';
    assert.equal(run(h+' '+k+' weave(weave:Int)->Int {return weave} return weave(42)'),42);
  }
  assert.equal(run('system form X(weave:Int) return X(42).weave'),42);
  assert.equal(run('system weaves art weave(x:Int)->Int{return x} art y(x:Int)->Int{return x} weave combo(x:Int)->Int=weave->y;return combo(42)'),42);
  fail(()=>parse(compose('first')),'WeaveStage');
  fail(()=>parse(compose('first -> missing')),'Unknown');
  fail(()=>parse(compose('combo -> first')),'Unknown');
  fail(()=>parse(compose('first -> second','x:Int,y:Int')),'Type');
  fail(()=>parse(compose('first -> second','x:Bool')),'Type');
  fail(()=>parse(compose('first -> second','x:Int','Bool')),'Type');
  fail(()=>parse(base+'art wrong(x:Int,y:Int)->Int {return x} weave z(x:Int)->Int = first -> wrong; return 0'),'Type');
  fail(()=>parse(base+'art wrong(x:Bool)->Int {return 1} weave z(x:Int)->Int = first -> wrong; return 0'),'Type');
  fail(()=>parse(base+'art promised(x:Int)->Int geis true {return x} weave z(x:Int)->Int = first -> promised;return 0'),'WeaveStage');
  fail(()=>parse(base+'weave z(x:Int)->Int=first->second; weave y(x:Int)->Int=z->second;return 0'),'WeaveStage');
  fail(()=>parse(base+'weave first(x:Int)->Int=first->second;return 0'),'Duplicate');
  fail(()=>parse('system weaves art first(x:Int)->Int {return x}\nweave w(x:Int)->Int=first->missing;return 0'),'Unknown',2);
  for(const decl of ['input Bytes','strings','access m.f','rune x:Int=1;','form X(a:Int)',
    'element X(A)','collection X(Int,1)','trait X','grant X','art f<T>(x:T)->T{return x}'])
    fail(()=>parse('system weaves '+decl+' return 42'),'WeaveProfile');
  for(const bad of [source.replace('system weaves','system'),source.replace('system weaves','program weaves'),
    source.replace('system weaves','system wards weaves'),compose('first -> second').replace(';',''),
    compose('first -> second').replace('first -> second','first ->')])
    assert.throws(()=>parse(bad));
  fail(()=>parse('system weaves authority return 42'),'Reserved');
  fail(()=>parse('system weaves art f(x:Int)->Int requires true {return x} return f(42)'),'Reserved');
});

test('weave does not add proof obligations or a new proof rule', () => {
  const suffix = 'art checked(x:Int)->Int geis true ensures true {return x} ';
  const themed = source.replace('return invoke combination(20)',suffix+'return checked(invoke combination(20))');
  const plain = classic.replace('return combination(20)',suffix.replace('art ','fn ').replace('geis ','requires ')+'return checked(combination(20))');
  const result = JSON.parse(JSON.stringify(verify(themed)));
  assert.deepEqual(result,JSON.parse(JSON.stringify(verify(plain))));
  assert.deepEqual(replay(themed,result),replay(plain,result));
  assert.equal(run(themed),run(plain));
});
