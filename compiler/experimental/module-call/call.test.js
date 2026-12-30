'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {bindModule16:bind} = require('../typed-wasm');
const {quote,branch,fanout} = require('./cases');
const {compare} = require('./compare');

test('direct helpers match source, typed IR, independent costs and unchanged witness calls',()=>{
  assert.deepEqual([quote,branch(),fanout()].map(c=>compare(c).rows.length),[142,126,18]);
});

test('only the checked explicit import can be selected',()=>{
  const one = 'program import A.id return id(1)';
  const libs = ['module A export fn id(n:Int)->Int{return n}'];
  for (const [source,units] of [
    ['program import A.id return add(id(1),2)',libs],
    ['program import A.id return id(div(1,0))',libs],
    ['program import A.id fn local(x:Int)->Int{return x} return local(1)',libs],
    ['program import A.id return id()',['module A export fn id()->Int{return 1}']],
    ['program import A.id return id(1,2,3,4)',
      ['module A export fn id(a:Int,b:Int,c:Int,d:Int)->Int{return a}']]
  ]) assert.throws(()=>bind(source,units),/single imported scalar call/);
  for (const [source,units,code] of [
    [one,['module A fn id(n:Int)->Int{return n}'],'PrivateExport'],
    [one,['module A import B.other export fn id(n:Int)->Int{return n}',
      'module B import A.id export fn other(n:Int)->Int{return n}'],'ModuleCycle'],
    [one,['module B'],'MissingModule'],
    [one.replace('id(1)','id(false)'),libs,'Type'],
    [one,['domain A export art id(n:Int)->Int geis true {return n}'],'UnsupportedContracts']
  ]) assert.throws(()=>bind(source,units),e=>e.detail?.code===code,code);
  assert.throws(()=>bind(one,libs,0),/sources only/);
  const deep = branch(11,3), wide = branch(10,5);
  assert.throws(()=>bind(deep.entry,deep.libs),/12 frames/);
  assert.throws(()=>bind(wide.entry,wide.libs),/16 functions/);
});

test('no implicit scalar conversions, inherited words or budget wrapping',()=>{
  const invoke = bind(quote.entry,quote.libs);
  const good = [2,1,false];
  const accessor = [...good];
  Object.defineProperty(accessor,0,{get(){assert.fail('getter ran');}});
  const sparse = [,1,false];
  Object.setPrototypeOf(sparse,{0:2});
  for (const values of [accessor,sparse,null,new Int32Array(3),[],[2,1],[...good,2],
    [2,1,0],[2,1,'false'],[false,1,true],[1,1n,false],[1.5,2,true],['1',1,true],
    [Infinity,0,true],[NaN,1,true],[-2147483649,1,true],[2147483648,1,true]])
    assert.throws(()=>invoke(values),TypeError);
  for (const fuel of [-1,1.5,'1',10001,2**32,NaN,null,true])
    assert.throws(()=>invoke(good,fuel),RangeError);
  assert.throws(()=>invoke(good,10000,0),/Unexpected/);
  assert.equal(invoke(good),(13n<<16n)|9989n);
});

test('all 73 parameterless graph pairs retain #354 bytes',
  {skip:process.platform!=='linux' || process.arch!=='x64'},()=>{
    const {graphs,graphs16} = require('../module-graph/graphs');
    const hash = require('node:crypto').createHash('sha256');
    for (const {entry,libs} of [...graphs(),...graphs16()]) {
      hash.update(require('../typed-wasm').compileModule16(entry,libs,'wasm32-unknown-unknown').bytes);
      hash.update(require('../typed-slots/source').compileModule16(entry,libs,'linux-x64').object);
    }
    assert.equal(hash.digest('hex'),'b40a3fe72878cd94144a3a5480b0e8030c33dc512f3ceb1035b32dd4408c2947');
  });
