'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {compile} = require('../linux-x64');
const {lower,verify,lowerModules} = require('../../scalar');
const pure = require('../../../runelle/pure');
const {assembly} = require('../reference');
const build = source => compile(source,'linux-x64');
if (process.argv[2] === 'bounds') {
  const reject = (f,code) => assert.throws(f,e => e.detail?.code===code);
  const src = 'system return 0'.padEnd(8192);
  build(src);
  reject(()=>build(src+' '),'Source');
  const entry = 'system access A.id return invoke id(1)';
  const lib = 'domain A export art id(x:Int)->Int{return x}';
  reject(()=>build(entry),'UnsupportedModules');
  verify(lowerModules(entry,[lib]));
  reject(()=>lowerModules(entry,Array(17).fill(lib)),'ModuleLimit');
  reject(()=>lowerModules(entry,[lib.padEnd(8193)]),'Source');
  reject(()=>lowerModules(entry,[lib,...['B','C','D','E'].map(x=>('domain '+x).padEnd(8192))]),'ModuleLimit');
  const nested = n => 'program return '+'add(1,'.repeat(n)+'1'+')'.repeat(n);
  build(nested(31));
  reject(()=>build(nested(32)),'Limit');
  const chain = n => 'program fn a0()->Int{return 1} '+
    Array.from({length:n},(_,i)=>'fn a'+(i+1)+'()->Int{return a'+i+'()}').join(' ')+
    ' return a'+n+'()';
  build(chain(62));
  reject(()=>build(chain(63)),'Limit');
  return;
}
const source = fs.readFileSync('fold.runelle','utf8');
const ir = lower(source);
verify(ir);
const count = node => 1+node[3].reduce((sum,n)=>sum+count(n),0);
const nodes = ir.reduce((sum,f)=>sum+count(f[2]),0);
const height = pure.parseScalar(source).root.height;
const {object,type} = build(source);
assert.equal(type,'Int');
assert.deepEqual(build(source).object,object);
fs.writeFileSync('ref.s',assembly(ir));
fs.writeFileSync('expected.o',object);
let result;
try { result = pure.run(source); }
catch (e) {
  if (!['Overflow','Limit'].includes(e.detail?.code)) throw e;
  result = e.detail.code;
}
console.log(JSON.stringify({nodes,height,functions:ir.length-1,bytes:object.length,result:String(result)}));
