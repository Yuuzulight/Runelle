'use strict';
const assert=require('node:assert/strict');
const {decode}=require('./hosted');

// Independent integer model. Division of the unsigned word avoids
// relying on the JS or x86 implicit masking of shift counts.
function logical(value,count) {
  const n=BigInt.asUintN(5,BigInt(count));
  const word=BigInt.asUintN(32,BigInt(value));
  return Number(BigInt.asIntN(32,word/(2n**n)));
}

// Execute the three exact expr() statements only in the hosted decoder,
// including their real get/put operations on fresh internal cells.
function hosted(compile) {
  const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../../../bootstrap/compiler.runelle'));
  assert.equal(require('node:crypto').createHash('sha256').update(src).digest('hex'),
    '17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  const lines=src.toString().split('\n');
  const {trees,counts}=require('./expression-inventory')(src);
  assert.equal(counts.get('shr'),7);
  const calls=trees.filter(t=>t.owner==='expr' && t.text.includes('shr('));
  assert.deepEqual(calls.map(t=>t.text),[310,316,328].map(i=>lines[i].trim()));
  const head=['system',lines[71],lines[77],'art main()->Int { put(7,3)'].join('\n');
  let checks=0;
  function check(setup,index,cell,expected) {
    const text=[head,setup,calls[index].text,'return get('+cell+') }'].join('\n');
    const raw=compile(Buffer.from(text));
    assert.equal(raw.status,0);
    assert.deepEqual(decode(raw.bytes,true)(Buffer.alloc(0)),{status:expected,bytes:Buffer.alloc(0)});
    checks++;
  }
  for (const v of [0,1,2147483647,-2147483648,-1]) {
    check('put(65,'+v+')',0,102,logical(v,3));
    for (const left of [1,2,3,4])
      check('put(100,'+v+') put(102,'+left+')',1,64,logical(v,6*(left-1)));
    check('put(102,'+v+')',2,60,logical(v,24));
  }
  assert.equal(checks,30);
  console.log(checks,'hosted observations of the three pinned expr shift statements');
}

const valid=[
  ...[-2147483648,-33,-32,-1,0,1,3,8,16,24,30,31,32,33,255,256,2147483647]
    .map(n=>['shr(x,'+n+')',-2147483648]),
  ['shr(x,y)',-1],['shr(-1,y)',1],['shr(2147483647,x)',31],
  ['shr(g(x),mul(6,sub(y,1)))',4],['shr(16777215,mul(6,sub(x,1)))',3],
  ['shr(f(x,-1),g(3))',15],['shr(shr(-1,y),x)',8],
  ['g(g(g(g(shr(y,24)))))',-2147483648],
  ['shr(g(g(g(1))),g(g(g(-2))))',1],
  ['add(shr(x,1),-1)',-1],['f(shr(x,31),shr(y,0))',-2147483648],
  ['shr(add(x,1),mul(y,2))',2147483647],
  ['shr(0,sub(y,1))',-2147483648],
  ['add(shr(x,1),1)',-1],['mul(shr(x,32),-1)',-2147483648],
  ['f(y,shr(x,mul(6,sub(y,1))))',2147483647],
  ['shr(sub(x,1),add(y,-1))',-2147483648],
];
const bad=[
  'shr()','shr(x)','shr(,y)','shr(x,)','shr(x,1,2)','shr(x y)','shr(x,1',
  'shr(x,2147483648)','shr(-2147483649,1)','shr(x,-)','shr(x,+1)',
  'shr(x,read())','shr(get(65),3)','shr(top(),24)','shr(x,put(0,1))',
  'shr(x,band(y,1))','shr(eq(x,y),1)','shr(x,h(y))','shr(z,1)','shr(x,q(1))',
  'shl(x,1)','sar(x,1)','shr(x,1).a','shr(x,1) g(y)',
  'g(g(g(g(g(shr(x,1))))))','shr(g(g(g(x))),g(g(g(g(y)))))',
];
module.exports={logical,hosted,valid,bad};
