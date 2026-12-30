'use strict';

const assert=require('node:assert/strict');

// No pointer or external input crosses the private scalar boundary. Every
// call takes fresh copies in EDI and ESI. Stage output until all calls pass.
const host=`
#include <stdint.h>
#include <stdio.h>
extern int64_t execute(int32_t, int32_t);
int main(void) {
  const int32_t cases[7][2] = {
    {0,0}, {-1,8192}, {255,1}, {1,255}, {INT32_MIN,INT32_MAX}, {INT32_MAX,INT32_MIN}, {0,0}
  };
  int64_t out[7];
  for (int i=0; i<7; ++i) {
    out[i]=execute(cases[i][0],cases[i][1]);
    if (out[i]==INT64_C(2147483651)) return 2;
  }
  return fwrite(out,sizeof out,1,stdout)==1 ? 0 : 3;
}`;

class Invocation {
  #values;
  constructor(pair) {
    assert(Array.isArray(pair) && pair.length===2);
    for (const n of pair) assert(Number.isInteger(n) && n>=-2147483648 && n<=2147483647);
    this.#values=Int32Array.of(...pair);
  }
  get(i) {
    assert(i===0 || i===1);
    return this.#values[i];
  }
}

function verify(models,native,sources,{runner,reference,program,listing,prefix}) {
  const min=-2147483648,max=2147483647,overflow=2147483648,limit=2147483650,stop=2147483651;
  const inputs=[[0,0],[-1,8192],[255,1],[1,255],[min,max],[max,min],[0,0]];
  const state=inputs.map(x=>new Invocation(x));
  const fixture=[-1,8192],copy=new Invocation(fixture);
  fixture.reverse();
  assert.deepEqual([copy.get(0),copy.get(1)],[-1,8192]);
  for (const i of [-1,2,0.5,'0',null,NaN,4294967296]) assert.throws(()=>copy.get(i));
  for (const p of [null,[],[0],[0,1,2],[min-1,0],[0,max+1],[1.5,0],['0',1],Array(2)])
    assert.throws(()=>new Invocation(p));
  const peak={cellParse:0,cellRoot:0};
  function compare(key,input,status) {
    const usage={},expected=models[key](input,false,usage);
    assert.equal(expected.status,status,input.toString().slice(0,100));
    peak[key]=Math.max(peak[key],usage.cells);
    assert(usage.cells<=(key==='cellParse'?574:2247) && usage.calls<=32 && usage.operands<=8);
    if (status) assert.equal(expected.bytes.length,0);
    assert.deepEqual(native[key](input,status),expected.bytes);
    return expected.bytes;
  }
  const parse=(s,status=0)=>compare('cellParse',Buffer.from(s),status);
  const pack=(x,status=0)=>compare('cellRoot',Buffer.from(x),status);
  const first=['get',0],second=['get',1],bad=['abort',2],call=i=>['call',i];
  const left=inputs.map(p=>p[0]),right=inputs.map(p=>p[1]);
  const results=[];
  function check(arts,expr,values,text=program(arts,expr)) {
    const trees=[...arts,expr];
    const expected=state.map(c=>reference(arts,expr,c));
    assert.deepEqual(expected,values);
    const tree=parse(text);
    assert.deepEqual(tree,Buffer.from([6,arts.length,...trees.flatMap(prefix)]));
    results.push(runner(listing(trees),pack(tree),expected.includes(stop)?stop:expected,results.length));
  }
  for (const [src,id,x,expected] of [
    [sources.parse,'ch',first,left],[sources.root,'v',second,right],[sources.snapshot,'ch',first,left]
  ]) check([bad,x],call(1),expected,src.toString().split('\n',3).join('\n')+'\nreturn '+id+'()');
  check([bad,first,second],call(2),right,sources.snapshot.toString().split('\n',4).join('\n')+'\nreturn tok()');
  check([first,second,['sub',call(0),call(1)]],call(2),[0,-8193,254,-254,overflow,overflow,0]);
  check([second,['add',call(0),first]],['sub',call(1),second],left);
  check([first],['if',['lt',call(0),0],second,call(0)],[0,8192,255,1,max,max,0]);
  check([bad],['if',['eq',first,-1],call(0),second],[0,stop,1,255,max,min,0]);
  check([bad],['add',['add',max,1],call(0)],inputs.map(()=>overflow));
  const defs=[0];
  for (let i=0;i<11;i++) defs.push(['add',call(i),call(i)]);
  const work=[11,8,7,6,2,0].map(call).reduce((a,b)=>['add',a,b]);
  check(defs,['add',work,second],right);
  check([...defs,first],['add',work,call(12)],inputs.map(()=>limit));
  const chain=n=>[second,...Array.from({length:n-1},(_,i)=>call(i))];
  check(chain(40),call(39),right);
  check(chain(41),call(40),right,program(chain(41),call(40)).padEnd(8192));
  assert.deepEqual(peak,{cellParse:574,cellRoot:2247});
  // Valid source may still exceed the unchanged machine-code cap.
  // Changing one get into a call adds exactly one byte.
  for (const n of [1488,1489]) {
    const defs=chain(41);
    for (let i=1;i<=9;i++) defs[i]=['add',call(0),call(0)];
    // 1,133 + 9 * 42 - 3 * 7 - (2 or 1) bytes, at most 63 nodes.
    defs[1]=['add',0,0];
    defs[2]=['add',0,first];
    if (n===1488) defs[3]=['add',second,call(0)];
    const tree=parse(program(defs,call(40)));
    assert.deepEqual(tree,Buffer.from([6,41,...defs.flatMap(prefix),4,40]));
    if (n===1488) assert.equal(pack(tree).length,549+n);
    else pack(tree,2);
  }
  const base=program([first],call(0));
  const invalid=['get()','get(-1)','get(-0)','get(2)','get(2147483647)','get(4294967296)',
    'get(01)','get(00)','get(1,0)','get(1','get(0 x)','get(a())','get(add(0,1))','get(abort(2))',
    'get(0)+1','read()','put(0,1)','write(0)','abort(1)','if eq(0,0){1}else{get(2)}']
    .map(x=>base.replace('get(0)',x));
  invalid.push(base.replace('art a','art get'),base.replace('system','program'),base.padEnd(8193),
    program([call(1),first],second),program([call(0)],first),sources.parse,sources.root,sources.snapshot);
  invalid.push(program(chain(42),call(41)),program(chain(41),call(40)).replace('art zo','art a'),
    program(chain(41),call(40)).replace('return zn()','return zo()'),program(chain(41),call(40)).padEnd(8193));
  for (const s of invalid) parse(s,2);
  const rejected=[[5,1,14,4,0],[6,0],[6,1,14],[6,1,15,4,1],[6,1,14,15,0],
    [6,1,16,14],[6,1,14,255],[6,1,14,4],[6,1,4,0,14],[6,1,14,5,0],[6,1,14,9,1]];
  for (const suffix of [[5,0],[9,0],[4,41],[4,255]])
    rejected.push([6,41,...chain(41).flatMap(prefix),...suffix]);
  rejected.push([6,42,...chain(42).flatMap(prefix),4,41]);
  for (const x of rejected) pack(x,2);
  for (const tool of Object.values(native)) tool(null,3);

  assert.equal(results.length,pins.length);
  console.log(results.length,'cell images,',invalid.length,'source and',rejected.length,'prefix refusals, two read faults');
  return results;
}
const pins=[
  '56904dda15740efa478524c58d8effd97bfb83be9d99eb611b520c443a7bf9b0',
  '17a7ab11053b482eb4562e9e87fced9e3b1075ebdce17614c07bbd463ff0b913',
  '56904dda15740efa478524c58d8effd97bfb83be9d99eb611b520c443a7bf9b0',
  'c3e4f85e300d866a4b993d95613c3c0cc1461c65552a8e33241768245af118f8',
  '819810d552e281e43ef55033c1ca49b808ecbd4b8a04477f66bf763499193445',
  '34371593b6ca3e5ba1ca19e737ca7e8ad46a40fd6b9c0100405877ed59db48da',
  '2d97f6e00c2b307a87f6965755cdd3d510420a9d125cd8f271a7a3f57af2d44c',
  'aba73b30bd3933a44f4be59e3ad529c288666d6a5685cd2d460650444879fd49',
  '6a6b92a8d921e1713bb47b3c95e364b6d5ba2083dcb339ce7879e1ec4dd93e41',
  '96fbb2c6391d419fecac3252483cf14a620b1fa04efea7c5243a239e071fa0b1',
  'ddff460b49a0d5c7112adb5c25b77d318586cd976223873b015efeb0e5a7b8a6',
  '608fbebf484208d92ecf0bc34fa28caf5099791b1c5664297f8430cd9e9141f8',
  'c345fcd0061cdeea9b9cd4d78f181fa9a24844e13d1a9a78b72dd93148f37215',
];
module.exports={verify,host,pins};
