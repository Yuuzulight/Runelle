'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run } = require('./runelle/pure');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { compileWasm } = require('./compiler/wasm');
const records = fs.readFileSync('records.runelle','utf8');
const ints = 'program collection N(Int,64) ';
const root = expr => ints + 'return ' + expr;
function rejects(action,code) {
  assert.throws(action, e => e.detail?.code === code);
}
assert.equal(run(records),4);
assert.equal(run(root('N().size()')),0);
assert.equal(run(root('N().push(4).push(5).at(1)')),5);
assert.equal(run(ints + 'fn keep(a:N)->Int{return add(a.push(2).size(),a.size())} return keep(N().push(1))'),3);
assert.equal(run(ints + 'collection Rows(N,2) return Rows().push(N().push(7)).at(0).at(0)'),7);
assert.equal(run(ints + 'enum E(Row:N) return match(E.Row(N().push(3))){Row(r)->r.at(0)}'),3);
assert.equal(run('program collection Flags(Bool,1) return Flags().push(true).at(0)'),true);
assert.equal(run('program input Bytes collection B(Bytes,1) return byte(B().push(input()).at(0),0)',Buffer.from([255])),255);
const fold = ints + 'fn step(a:Int,v:Int,i:Int)->Int{return add(mul(a,10),add(v,i))} return ';
assert.equal(run(fold + 'N().push(3).push(6).fold(0,step)'),37);
assert.equal(run(fold + 'N().fold(42,step)'),42);
rejects(() => run(fold + 'N().fold(div(1,0),step)'),'Division');
// Iteration must stop at the original length even when the seed aliases it.
const alias = ints +
  'fn copy(a:N,v:Int,i:Int)->N{return a.push(v)} ' +
  'fn inspect(a:N,b:N)->Int{return add(mul(a.size(),100),add(mul(b.size(),10),b.at(3)))} ' +
  'fn twice(xs:N)->Int{return inspect(xs,xs.fold(xs,copy))} ' +
  'return twice(N().push(3).push(7))';
assert.equal(run(alias),247);
assert.equal(run(ints + 'fn copy(a:N,v:Int,i:Int)->N{return a.push(v)} return N().push(9).fold(N(),copy).at(0)'),9);
assert.equal(run(root('if false { N().at(0) } else { 1 }')),1);
for (const expr of ['N().at(0)','N().push(1).at(-1)','N().push(1).at(1)'])
  rejects(() => run(root(expr)),'Bounds');
rejects(() => run(root('N().at(div(1,0))')),'Division');
rejects(() => run('program collection N(Int,1) return N().push(1).push(div(1,0)).size()'),'Division');
const build = ints + 'fn append(a:N,i:Int)->N{return a.push(i)} return ';
assert.equal(run(build + 'repeat(64,N(),append).at(63)'),63);
rejects(() => run(build + 'repeat(65,N(),append).size()'),'Capacity');
// 64*65/2 + 63*64/2 = 4096 slots. All versions share one evaluation budget.
const full = 'add(repeat(64,N(),append).size(),repeat(63,N(),append).size())';
assert.equal(run(build + full),127);
// Build one 64-element inner value (2080 slots), then append the same
// reference 63 times (2016 slots). No deep copying or deduplication credit.
const shared = ints + 'collection Rows(N,64) struct State(row:N,rows:Rows) ' +
  'fn append(a:N,i:Int)->N{return a.push(i)} ' +
  'fn share(s:State,i:Int)->State{return State(s.row,s.rows.push(s.row))} ' +
  'fn inspect(r:Rows)->Int{return add(r.at(0).at(62),r.at(62).at(63))} return ';
const rows = 'inspect(repeat(63,State(repeat(64,N(),append),Rows()),share).rows)';
assert.equal(run(shared + rows),125);
rejects(() => run(shared + 'add(' + rows + ',N().push(0).size())'),'Storage');
rejects(() => run(build + 'add(' + full + ',N().push(0).size())'),'Storage');
assert.equal(run(build + full),127);
const fuel = n => ints + 'fn id(a:Int,i:Int)->Int{return a} fn step(a:Int,v:Int,i:Int)->Int{return a}' +
  ' return N().push(1).fold(repeat(' + n + ',42,id),step)';
assert.equal(run(fuel(9992)),42);
rejects(() => run(fuel(9993)),'Limit');
for (const [body,code] of [
  ['collection A(Int,0) return 0','Capacity'],
  ['collection A(Int,65) return 0','Capacity'],
  ['collection A(A,2) return 0','Type'],
  ['collection A(Int,1) collection A(Bool,1) return 0','Duplicate'],
  ['return N().push(false).size()','Type'],
  ['return N().at(false)','Type'],
  ['return N().pop()','UnknownMethod'],
  ['return N().fold(0,missing)','Unknown'],
  ['fn bad(a:Int,b:Bool,i:Int)->Int{return a} return N().fold(0,bad)','Type'],
  ['fn bad(a:Int,b:Int,i:Int)->Bool{return true} return N().fold(0,bad)','Type'],
  ['collection M(Int,64) fn f(a:N)->Int{return a.size()} return f(M())','Type'],
  ['return N()','ScalarRoot'],
]) rejects(() => parse(ints + body),code);
const scalar = 'program fn f(x:Int)->Int ensures true {return x} return 0';
const evidence = verify(scalar);
for (const source of [records,scalar.replace('program',ints), 'program input Bytes collection A(Int,1) return 0']) {
  rejects(() => verify(source),'UnsupportedCollection');
  rejects(() => replay(source,evidence),'UnsupportedCollection');
  rejects(() => emitPure(source),'UnsupportedCollection');
  // The separate job backends reject program syntax before any build.
  rejects(() => emitRust(source),'Syntax');
  rejects(() => compileWasm(source),'Syntax');
}
console.log('Collection checks passed');
