'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parse, parseScalar, run } = require('./runelle/pure');
const { check } = require('./runelle/check');
const { profilePure } = require('./tools/profiler');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { lower } = require('./compiler/scalar');
const { emitPure } = require('./compiler/pure');
const { native } = require('./compiler/native');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const fail = (fn, code, line) => assert.throws(fn,e => e.detail?.code === code &&
  (line === undefined || e.detail.line === line));
const spell = expr => 'system wards\nreturn '+expr;

test('ward evaluates one Boolean condition and only the allowed body', () => {
  const source = 'system wards art guard(x:Int)->Bool {return lt(x,4)} ' +
    'art body(x:Int)->Int {return add(x,1)} return ward [invoke guard(3)] {invoke body(3)}';
  assert.equal(run(source),4);
  const report = profilePure(source);
  assert.equal(report.value,4);
  assert.equal(report.opCounts.ward,1);
  assert.equal(report.functions.guard.calls,1);
  assert.equal(report.functions.body.calls,1);
  assert.equal(report.opCounts.call,2);
  assert.equal(report.fuel.used,11);
  assert.equal(run(spell('ward [true] { false }')),false);
  assert.equal(run(spell('if false {ward [false] {div(1,0)}} else {42}')),42);
  assert.equal(run(spell('ward [true] {ward [true] {42}}')),42);
  const blocked = source.replace('guard(3)','guard(4)');
  fail(() => run(blocked),'WardFailed',1);
  const stopped = profilePure(blocked);
  assert.equal(stopped.fault.code,'WardFailed');
  assert.equal(stopped.functions.guard.calls,1);
  assert.equal(stopped.functions.body,undefined);
  assert.equal(stopped.opCounts.add,undefined);
});

test('ward fault order, lines, fuel and short-circuit profile agree', () => {
  for (const [expr,code,line] of [
    ['ward [false] { div(1,0) }','WardFailed',2],
    ['ward [eq(div(1,0),0)] { 42 }','Division'],
    ['ward [eq(add(2147483647,1),0)] { 42 }','Overflow'],
    ['ward [true] { div(1,0) }','Division'],
    ['ward [true] {\nward [false] {42}}','WardFailed',3],
  ]) {
    const src = spell(expr);
    fail(() => run(src),code,line);
    const report = profilePure(src);
    assert.equal(report.fault.code,code);
    if (line !== undefined) assert.equal(report.fault.line,line);
  }
  const no = spell('ward [false] {42}');
  const yes = spell('ward [true] {42}');
  for (const fuel of [0,1]) {
    assert.equal(profilePure(no,{maxFuel:fuel}).fault.code,'Limit');
    assert.equal(profilePure(yes,{maxFuel:fuel}).fault.code,'Limit');
  }
  assert.equal(profilePure(no,{maxFuel:2}).fault.code,'WardFailed');
  assert.equal(profilePure(yes,{maxFuel:2}).fault.code,'Limit');
  assert.equal(profilePure(yes,{maxFuel:3}).value,42);
  const loop = n => 'system wards art step(x:Int,i:Int)->Int {return x} ' +
    'return ward [true] {repeat('+n+',42,step)}';
  assert.equal(run(loop(9995)),42);
  assert.equal(profilePure(loop(9995)).fuel.remaining,0);
  fail(() => run(loop(9996)),'Limit');
  assert.equal(profilePure(loop(9996)).fault.code,'Limit');
});

test('ward opt-in is contextual and never enables effects or ghost execution', () => {
  for (const header of ['system','system wards','program']) {
    const kw = header === 'program' ? 'fn' : 'art';
    assert.equal(run(header+' '+kw+' ward(x:Int)->Int {return x} return ward(42)'),42);
    assert.equal(run(header+' '+kw+' f(ward:Bool)->Int {return if ward {42} else {0}} return f(true)'),42);
  }
  assert.equal(run('system wards art ward(x:Int)->Int {return x} return invoke ward(42)'),42);
  assert.equal(run('system form X(ward:Int) return X(42).ward'),42);
  assert.equal(run('system wards art f(x:Int)->Int geis false ensures false {return ward [true] {x}} return f(42)'),42);
  for (const source of [
    'system return ward [true] {42}', 'program return ward [true] {42}',
    'program wards return 42', 'system wards return ward(true){42}',
    'system wards return ward [true] 42', 'system wards return ward [true] {42',
    'system wards return invoke ward [true] {42}',
    'system wards return ward [true] {Host.Read(1)}',
  ]) assert.throws(() => parse(source));
  fail(() => parse(spell('ward [1] {42}')),'Type');
  for (const clause of ['geis','ensures'])
    fail(() => parse('system wards art f(x:Int)->Int '+clause+' ward [true] {true} {return x} return f(42)'),'WardContext');
  for (const decl of [
    'input Bytes','strings','access m.f','rune n:Int=1;','form X(a:Int)',
    'element X(A)','collection X(Int,1)','trait X','grant X','art f<T>(x:T)->T{return x}',
  ]) fail(() => parse('system wards '+decl+' return 42'),'WardProfile');
  fail(() => parse('system wards authority return 42'),'Reserved');
  fail(() => parse('system wards art f(x:Int)->Int requires true {return x} return f(42)'),'Reserved');
  assert.throws(() => check('system wards return ward [true] {42}'));
});

test('all compiled, scalar IR and proof/replay paths reject opt-in even if unused', () => {
  for (const source of [
    spell('42'),
    'system wards art f(x:Int)->Int {return ward [false] {x}} return 42',
    spell('if false {ward [true] {0}} else {42}'),
  ]) {
    assert.equal(run(source),42);
    for (const fn of [parseScalar, lower, emitPure, native, verify, s=>replay(s,[])])
      fail(() => fn(source),'UnsupportedWard',1);
  }
});

test('CLI reports WardFailed with unchanged schema and failure status', () => {
  const cwd = mkdtempSync(join(tmpdir(),'runelle-ward-'));
  try {
    const f = join(cwd,'ward.runelle');
    writeFileSync(f,spell('ward [false] {42}'));
    const child = spawnSync(process.execPath,['cli.js','run',f,'--format','json'], {encoding:'utf8'});
    assert.equal(child.status,1);
    const result = JSON.parse(child.stdout);
    assert.equal(result.schemaVersion,'1.0');
    assert.equal(result.exitCode,1);
    assert.equal(result.diagnostic.code,'WardFailed');
    assert.equal(result.diagnostic.line,2);
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
