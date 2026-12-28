'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run, runResult } = require('./runelle/pure');
const bridge = require('./runelle/result');
const { verify } = require('./runelle/verify');
const { replay } = require('./runelle/replay');
const { emitPure } = require('./compiler/pure');
const { emitRust } = require('./compiler/aot');
const { compileWasm } = require('./compiler/wasm');

function reject(code, action) {
  assert.throws(action,e => e.detail?.code === code);
}

// Count real invocations of the root producer without adding an API callback.
function counted(expected, action) {
  const original = bridge.detach;
  let calls = 0;
  bridge.detach = (data,type,produce) => original(data,type,() => {
    calls++;
    return produce();
  });
  try { return action(); }
  finally {
    bridge.detach = original;
    assert.equal(calls,expected);
  }
}

const source = fs.readFileSync('parser/parser.runelle','utf8').replaceAll('\r\n','\n').trimEnd();
const suffix = 'return observe(tree(),0,0)';
assert.ok(source.endsWith(suffix));
const prefix = source.slice(0,-suffix.length);
const record = prefix + 'return tree()';
for (const text of ['program return 1','program return add(1,0)','program return add ( 001 , 02 ) ','']) {
  const input = Buffer.from(text);
  const tree = counted(1,() => runResult(record,input,'Parse'));
  assert.equal(Object.getPrototypeOf(tree),null);
  assert.deepEqual(Object.keys(tree),['phase','nodes','begin','fault']);
  assert.ok(Object.isFrozen(tree) && Object.isFrozen(tree.nodes));
  const scalar = expr => run(prefix+'return '+expr,input);
  for (const key of ['phase','begin','fault']) assert.equal(tree[key],scalar('tree().'+key));
  if (tree.fault < 0) {
    assert.equal(tree.fault,run(source,input));
    assert.equal(tree.nodes.length,0);
    continue;
  }
  assert.equal(tree.nodes.length,scalar('observe(tree(),0,1)'));
  for (const [i,n] of tree.nodes.entries()) {
    assert.ok(Object.isFrozen(n));
    assert.equal(Object.getPrototypeOf(n),null);
    const fields = ['kind','start','stop','value','left','right'];
    assert.deepEqual(Object.keys(n),fields);
    for (const [j,key] of fields.entries())
      assert.equal(n[key],scalar('observe(tree(),'+(i+1)+','+(j+1)+')'));
  }
}
reject('ScalarRoot',() => parse(record));
reject('ScalarRoot',() => run(record,Buffer.alloc(0)));
for (const target of [verify,s => replay(s,[]),emitPure]) reject('ScalarRoot',() => target(record));
for (const target of [emitRust,compileWasm]) reject('Syntax',() => target(record));

const project = (body,type = 'R') => runResult('program '+body,undefined,type);
reject('ResultType',() => project('return 1','Int'));
reject('ResultType',() => project('struct R(x:Int) return R(1)','Other'));
reject('UnsupportedResult',() => project('enum E(A) struct R(e:E) return R(E.A())'));
counted(0,() => reject('UnsupportedResult',() => runResult(
  'program input Bytes struct S(b:Bytes) collection R(S,1) return R()',Buffer.from('x'),'R')));
reject('ResultType',() => runResult('program input Bytes return input()',Buffer.from('x'),'Bytes'));
counted(1,() => reject('Division',() => project('struct R(x:Int) return R(div(1,0))')));
const input = Buffer.from([255]);
const flags = runResult('program input Bytes collection Flags(Bool,1) return Flags().push(eq(byte(input(),0),255))',input,'Flags');
input[0] = 0;
assert.deepEqual(flags,[true]);
assert.throws(() => { flags[0] = false; },TypeError);
const odd = project('struct R(__proto__:Int,constructor:Bool) return R(1,false)');
assert.equal(odd.__proto__,1);
assert.equal(odd.constructor,false);
assert.equal(Object.getPrototypeOf(odd),null);

function nested(count) {
  let defs = '', name = 'Int', expr = '1';
  for (let i = 0; i < count; i++) {
    defs += 'struct S'+i+'(v:'+name+') ';
    name = 'S'+i;
    expr = name+'('+expr+')';
  }
  return project(defs+'return '+expr,name);
}
assert.equal(nested(7).v.v.v.v.v.v.v,1);
reject('ResultDepth',() => nested(8));
const wide = n => project('struct R('+'x'.repeat(n)+':Int) return R(0)');
assert.equal(Buffer.byteLength(JSON.stringify(wide(4090))),4096);
reject('ResultSize',() => wide(4091));

// R + Rows + ten appearances of (Row + 50 integers) = 512 visits.
const repeated = extra => project('collection Row(Int,50) collection Rows(Row,10) ' +
  'struct R(xs:Rows'+(extra?',n:Int':'')+') fn addOne(r:Row,i:Int)->Row{return r.push(i)} ' +
  'fn share(r:Row)->R{return R(Rows()'+'.push(r)'.repeat(10)+(extra?',0':'')+')} ' +
  'return share(repeat(50,Row(),addOne))');
const rows = counted(1,() => repeated(false)).xs;
assert.equal(rows[9][49],49);
assert.notEqual(rows[0],rows[1]);
assert.ok(Object.isFrozen(rows[0]));
counted(1,() => reject('ResultTraversal',() => repeated(true)));
const fuel = n => project('struct R(x:Int) fn step(a:Int,i:Int)->Int{return a} return R(repeat('+n+',7,step))');
assert.equal(fuel(9996).x,7);
reject('Limit',() => fuel(9997));
console.log('Detached result checks passed');
