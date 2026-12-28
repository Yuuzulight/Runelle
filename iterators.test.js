'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { compileWasm } = require('./compiler/wasm');
const read = name => fs.readFileSync('examples/iterators/'+name+'.runelle','utf8');
const ints = 'program collection N(Int,64) ';
const test = 'fn zero(v:Int,i:Int)->Bool{return eq(v,0)} ';
const flags = 'program collection F(Bool,2) fn flag(v:Bool,i:Int)->Bool{return v} ';
function rejects(code,action) {
  assert.throws(action,e => e.detail?.code === code);
}
assert.equal(run(read('empty-span')),true);
assert.equal(run(read('sequential')),false);
assert.equal(run(ints+test+'return N().push(3).push(0).any(zero)'),true);
assert.equal(run(ints+test+'return N().push(3).push(4).any(zero)'),false);
assert.equal(run(ints+test+'return N().push(0).push(0).all(zero)'),true);
assert.equal(run('program struct R(any:Int,all:Int) return add(R(2,3).any,R(2,3).all)'),5);
const fault = 'fn check(v:Int,i:Int)->Bool{return eq(div(1,v),1)} ';
for (const [op,stop,go] of [['any',1,2],['all',2,1]]) {
  const answer = op === 'any';
  const evaluate = xs => run(ints+fault+'return '+xs+'.'+op+'(check)');
  assert.equal(evaluate('N()'),!answer);
  assert.equal(evaluate('N().push('+stop+').push(0)'),answer);
  rejects('Division',() => evaluate('N().push('+go+').push(0)'));
  rejects('Division',() => evaluate('N().push(0).push('+stop+')'));
  // Receiver construction is eager even if its first value would decide.
  rejects('Overflow',() => evaluate('N().push('+stop+').push(add(2147483647,1))'));
  rejects('Overflow',() => evaluate('N().push(0).push(add(2147483647,1))'));
  // Expanded height = leaf 32 + wrapper call + n negations + predicate call + method.
  const negate = (n,x) => 'not('.repeat(n)+x+')'.repeat(n);
  const deep = n => ints+'fn leaf(v:Int,i:Int)->Bool{return '+negate(30,'eq(v,i)')+'} '+
    'fn wrap(v:Int,i:Int)->Bool{return '+negate(n,'leaf(v,i)')+'} '+
    'fn pred(v:Int,i:Int)->Bool{return wrap(v,i)} return N().push(0).'+op+'(pred)';
  assert.equal(parse(deep(29)).root.height,64);
  assert.equal(run(deep(29)),false);
  rejects('Limit',() => parse(deep(30)));
  for (const [decl,code] of [
    ['', 'Unknown'],
    ['fn pred(x:Int)->Bool{return true} ', 'Type'],
    ['fn pred(x:Bool,i:Int)->Bool{return x} ', 'Type'],
    ['fn pred(x:Int,i:Bool)->Bool{return i} ', 'Type'],
    ['fn pred(x:Int,i:Int)->Int{return x} ', 'Type'],
    ['fn pred<T>(x:T)->T{return x} ', 'GenericCallback'],
  ]) rejects(code,() => parse(ints+decl+'return N().'+op+'(pred)'));
  rejects('Syntax',() => parse(ints+test+'return N().'+op+'(zero,zero)'));

  // Method + repeat + count + two pushes, two values and empty = 8.
  // One visit per identity step and one per predicate actually called.
  const fuel = (n,first) => flags+'fn keep(a:F,i:Int)->F{return a} return repeat('+
    n+',F().push('+first+').push('+answer+'),keep).'+op+'(flag)';
  assert.equal(run(fuel(9991,answer)),answer);
  rejects('Limit',() => run(fuel(9992,answer)));
  assert.equal(run(fuel(9990,!answer)),answer);
  rejects('Limit',() => run(fuel(9991,!answer)));
}

// Visit the last valid index and keep nested callbacks in their own scope.
const full = ints+'fn append(a:N,i:Int)->N{return a.push(i)} '+
  'fn same(v:Int,i:Int)->Bool{return eq(v,i)} fn last(v:Int,i:Int)->Bool{return eq(i,63)} '+
  'return repeat(64,N(),append).';
assert.equal(run(full+'all(same)'),true);
assert.equal(run(full+'any(last)'),true);
assert.equal(run(ints+'collection Rows(N,2) '+test+
  'fn contains(a:N,i:Int)->Bool{return a.any(zero)} return Rows().push(N().push(0)).push(N()).all(contains)'),false);
rejects('Type',() => parse('program struct A(v:Int) struct B(v:Int) collection Rows(A,2) '+
  'fn pred(x:B,i:Int)->Bool{return true} return Rows().any(pred)'));

// 2080 copied slots per visited predicate. A second visit exceeds 4096.
const storage = ints+'fn append(a:N,i:Int)->N{return a.push(i)} '+
  'fn pred(v:Int,i:Int)->Bool{return eq(repeat(64,N(),append).size(),v)} return N().push(64).push(64).';
assert.equal(run(storage+'any(pred)'),true);
rejects('Storage',() => run(storage+'all(pred)'));
const mismatch = storage.replaceAll('push(64)','push(63)');
assert.equal(run(mismatch+'all(pred)'),false);
rejects('Storage',() => run(mismatch+'any(pred)'));
// One receiver costs 2080 slots. A second evaluation would exceed 4096.
assert.equal(run(full+'any(same)'),true);
const text = 'program strings collection N(Int,2) fn yes(s:String)->Bool{return true} '+
  'fn pred(v:Int,i:Int)->Bool{return yes("'+'x'.repeat(2049)+'")} return N().push(1).push(2).';
assert.equal(run(text+'any(pred)'),true);
rejects('StringLimit',() => run(text+'all(pred)'));
const negative = text.replace('return true','return false');
assert.equal(run(negative+'all(pred)'),false);
rejects('StringLimit',() => run(negative+'any(pred)'));

const lib = (name,value) => 'module '+name+' collection N(Int,1) '+
  'fn pred(v:Int,i:Int)->Bool{return eq(v,'+value+')} export fn '+name+'()->Bool{return N().push(1).any(pred)}';
const libs = [lib('one',1),lib('two',2)];
for (const sources of [libs,[...libs].reverse()])
  assert.equal(run('program import one.one import two.two return if one() { not(two()) } else { false }',undefined,sources),true);
const imported = 'program import m.pred collection N(Int,1) return N().push(0).all(pred)';
assert.equal(run(imported,undefined,['module m export fn pred(v:Int,i:Int)->Bool{return eq(v,i)}']),true);
rejects('PrivateExport',() => parse(imported,['module m fn pred(v:Int,i:Int)->Bool{return true}']));

assert.equal(run(read('visible-width')),5);
const filtered = xs => run(ints+fault+'return '+xs+'.filter(check).size()');
assert.equal(filtered('N()'),0);
assert.equal(filtered('N().push(2).push(2)'),0);
rejects('Division',() => filtered('N().push(1).push(0)'));
rejects('Overflow',() => filtered('N().push(0).push(add(2147483647,1))'));
assert.equal(run(full+'filter(same).size()'),64);
assert.equal(run(full+'filter(last).at(0)'),63);
rejects('Bounds',() => run(full+'filter(last).at(1)'));
rejects('Capacity',() => run(full+'filter(same).push(0).size()'));
const ordered = ints+'fn keep(v:Int,i:Int)->Bool{return not(eq(i,1))} '+
  'fn digits(a:Int,v:Int,i:Int)->Int{return add(mul(a,10),v)} '+
  'fn inspect(xs:N)->Int{return add(xs.filter(keep).fold(0,digits),mul(xs.size(),100))} '+
  'return inspect(N().push(7).push(8).push(3))';
assert.equal(run(ordered),373);
assert.equal(run(ordered.replace('xs.filter(keep).fold','xs.filter(keep).filter(keep).fold')),307);
// Read the entire original after filtering, including the rejected middle value.
assert.equal(run(ordered.replace('mul(xs.size(),100)',
  'mul(add(mul(xs.size(),1000),xs.fold(0,digits)),100)')),378373);
assert.equal(run(ints+'struct Row(filter:Int) return Row(9).filter'),9);
rejects('Unknown',() => parse(ints+'return N().filter(absent).size()'));
rejects('GenericCallback',() => parse(ints+'fn id<T>(x:T)->T{return x} return N().filter(id).size()'));
rejects('Type',() => parse(ints+'fn bad(x:Int,i:Int)->Int{return x} return N().filter(bad).size()'));
rejects('Type',() => parse(ints+'collection Other(Int,64) '+test+
  'fn wrong(xs:N)->Other{return xs.filter(zero)} return 0'));

// Nine fixed visits including size, then n identity steps and two predicate visits.
const filterFuel = n => flags+'fn keep(a:F,i:Int)->F{return a} return repeat('+
  n+',F().push(true).push(false),keep).filter(flag).size()';
assert.equal(run(filterFuel(9989)),1);
rejects('Limit',() => run(filterFuel(9990)));
rejects('StringLimit',() => run(negative+'filter(pred).size()'));

// Building the receiver twice would already exceed 4096. With 62 padding
// elements the exact total is 2080 + 1953 + 63. With 63, no slots remain.
const budget = (n,body) => ints+'fn append(a:N,i:Int)->N{return a.push(i)} '+
  'fn choose(v:Int,i:Int)->Bool{return '+body+'} '+
  'fn count(pad:N,xs:N)->Int{return xs.filter(choose).size()} '+
  'return count(repeat('+n+',N(),append),repeat(64,N(),append))';
assert.equal(run(budget(62,'lt(i,63)')),63);
rejects('Storage',() => run(budget(62,'true')));
// One 62-element inner collection (1953 slots), 64 references to it
// (2080 slots), then 63 or 64 retained references (4096 or 4097 total).
const sharedRows = ints+'collection Rows(N,64) struct State(row:N,rows:Rows) '+
  'fn append(a:N,i:Int)->N{return a.push(i)} '+
  'fn share(s:State,i:Int)->State{return State(s.row,s.rows.push(s.row))} '+
  'fn retain(row:N,i:Int)->Bool{return lt(i,63)} '+
  'fn inspect(r:Rows)->Int{return add(mul(r.size(),100),r.at(62).at(61))} '+
  'return inspect(repeat(64,State(repeat(62,N(),append),Rows()),share).rows.filter(retain))';
assert.equal(run(sharedRows),6361);
rejects('Storage',() => run(sharedRows.replace('lt(i,63)','true')));
assert.equal(run(budget(63,'false')),0);
rejects('Storage',() => run(budget(63,'if eq(i,0) { true } else { eq(div(1,0),0) }')));
rejects('Division',() => run(budget(63,'eq(div(1,0),0)')));

const filterLibs = libs.map(s => s.replace('N().push(1).any(pred)','eq(N().push(1).filter(pred).size(),1)'));
for (const sources of [filterLibs,[...filterLibs].reverse()])
  assert.equal(run('program import one.one import two.two return if one() { not(two()) } else { false }',undefined,sources),true);
const filterImport = imported.replace('all(pred)','filter(pred).size()');
assert.equal(run(filterImport,undefined,['module m export fn pred(v:Int,i:Int)->Bool{return eq(v,i)}']),1);
rejects('PrivateExport',() => parse(filterImport,['module m fn pred(v:Int,i:Int)->Bool{return true}']));

assert.equal(run(read('end-offsets')),true);
const mapped = ints+'fn shift(v:Int,i:Int)->Int{return add(v,i)} '+
  'fn digits(a:Int,v:Int,i:Int)->Int{return add(mul(a,10),v)} '+
  'fn inspect(xs:N)->Int{return add(mul(xs.map(shift).fold(0,digits),1000),xs.fold(0,digits))} '+
  'return inspect(N().push(3).push(0).push(4))';
assert.equal(run(mapped),316304);
assert.equal(run(ints+'struct Box(map:Int) return Box(7).map'),7);
// One construction of the full receiver costs 2080 slots. Two cannot fit.
const mapFull = full.replace('fn same','fn index(v:Int,i:Int)->Int{return i} fn same');
assert.equal(run(mapFull+'map(index).all(same)'),true);
assert.equal(run(mapFull+'map(index).size()'),64);
rejects('Capacity',() => run(mapFull+'map(index).push(1).size()'));
const convert = 'program collection A(Int,2) collection B(Bool,3) '+test+
  'fn convert(xs:A)->B{return xs.map(B,zero)} return convert(A().push(1).push(0)).push(false).';
assert.equal(run(convert+'at(0)'),false);
assert.equal(run(convert+'at(1)'),true);
assert.equal(run(convert+'size()'),3);
rejects('Type',() => parse(convert.replace('->B','->A')));
// Equal element types and capacities do not make A and B interchangeable.
const nominal = 'program collection A(Int,2) collection B(Int,2) '+
  'fn copy(v:Int,i:Int)->Int{return v} fn change(xs:A)->B{return xs.map(B,copy)} '+
  'return change(A().push(7)).at(0)';
assert.equal(run(nominal),7);
rejects('Type',() => parse(nominal.replace('->B','->A')));
rejects('Type',() => parse(nominal.replace('map(B,copy)','map(copy)')));
for (const [mode,dest] of [['strings','String'],['input Bytes','Bytes']]) {
  const source = ints+test+'return N().map('+dest+',zero).size()';
  rejects('Reserved',() => parse(source.replace('program','program '+mode)));
  rejects('Type',() => parse(source));
}
rejects('Type',() => parse(ints+'struct Row(v:Int) '+test+'return N().map(Row,zero).size()'));
rejects('Capacity',() => parse(ints+'collection Tiny(Bool,1) '+test+
  'return if false { N().map(Tiny,zero).size() } else { 0 }'));
for (const [decl,call,code] of [
  [test,'zero','Type'], [test,'Int,zero','Type'], [test,'Missing,zero','Type'],
  ['', 'absent','Unknown'], ['fn id<T>(x:T)->T{return x} ','id','GenericCallback'],
  ['fn f(v:Int)->Int{return v} ','f','Type'],
  ['fn f(v:Bool,i:Int)->Int{return i} ','f','Type'],
  ['fn f(v:Int,i:Bool)->Int{return v} ','f','Type'],
]) rejects(code,() => parse(ints+decl+'return N().map('+call+').size()'));

const mapFault = xs => run(ints+'fn risk(v:Int,i:Int)->Int{return if eq(i,0) { div(1,v) } else { add(v,1) }} '+
  'return '+xs+'.map(risk).size()');
assert.equal(mapFault('N()'),0);
rejects('Overflow',() => mapFault('N().push(0).push(add(2147483647,1))'));
rejects('Division',() => mapFault('N().push(0).push(2147483647)'));
rejects('Overflow',() => mapFault('N().push(1).push(2147483647)'));
assert.equal(run(filterFuel(9989).replace('filter(flag)','map(flag)')),2);
rejects('Limit',() => run(filterFuel(9990).replace('filter(flag)','map(flag)')));
rejects('StringLimit',() => run(text.replace('collection N','collection B(Bool,2) collection N')+
  'map(B,pred).size()'));

// 2080 inner slots + 1953 outer + 1 padding + 62 mapped references = 4096.
// A second singleton before map forces Storage on its very last append.
const mapRows = pad => ints+'collection Rows(N,64) struct State(row:N,rows:Rows) '+
  'fn append(a:N,i:Int)->N{return a.push(i)} '+
  'fn share(s:State,i:Int)->State{return State(s.row,s.rows.push(s.row))} '+
  'fn copy(row:N,i:Int)->N{return row} '+
  'fn inspect(pad:Int,r:Rows)->Int{return r.map(copy).at(61).at(63)} '+
  'return inspect('+pad+',repeat(62,State(repeat(64,N(),append),Rows()),share).rows)';
assert.equal(run(mapRows('N().push(0).size()')),63);
rejects('Storage',() => run(mapRows('add(N().push(0).size(),N().push(0).size())')));
const exhausted = body => budget(63,body).replace('->Bool','->Int').replace('filter(choose)','map(choose)');
rejects('Division',() => run(exhausted('div(1,0)')));
rejects('Storage',() => run(exhausted('if eq(i,0) { 1 } else { div(1,0) }')));

const mapLibs = libs.map(s => s.replace('fn pred','collection B(Bool,1) fn pred')
  .replace('any(pred)','map(B,pred).at(0)'));
for (const sources of [mapLibs,[...mapLibs].reverse()])
  assert.equal(run('program import one.one import two.two return if one() { not(two()) } else { false }',undefined,sources),true);
const mapImport = imported.replace('all(pred)','map(pred).at(0)');
assert.equal(run(mapImport,undefined,['module m export fn pred(v:Int,i:Int)->Int{return add(v,7)}']),7);
rejects('PrivateExport',() => parse(mapImport,['module m fn pred(v:Int,i:Int)->Int{return v}']));

const evidence = verify('program fn f(x:Int)->Int ensures true {return x} return 0');
for (const source of [read('empty-span'),read('sequential'),read('visible-width'),read('end-offsets'),mapped]) {
  for (const target of [verify,s => replay(s,evidence),emitPure])
    rejects('UnsupportedCollection',() => target(source));
  for (const target of [emitRust,compileWasm]) rejects('Syntax',() => target(source));
}
console.log('Collection iterator checks passed');
