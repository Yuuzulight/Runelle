'use strict';

const assert=require('node:assert/strict');
const {arts:prior,edges,disassembly}=require('./space-check');
const {Parser}=require('./eat-check');
const {encode,listingFor}=require('./bump-check');
const refused=2147483651,io=2147483652,overflow=2147483648;
const call=i=>['call',i],body=(ss,x)=>['body',ss,x],add=(a,b)=>['add',a,b];
const next=call(6),open=call(7),end=call(8),over=add(2147483647,1);
const arts=[...prior,body([['loop',call(4),call(2)]],0),body([call(3)],call(5)),
  body([['put',2,40]],next),body([['put',2,41]],next)];
const fixtures=[
  [40,1,[41,65],false],[40,2,[32,41,9,255],false],[40,1,[9,10,13,41],false],
  [40,8190,[41,0],false],[40,8191,[41],false],[40,8191,[41,65],false],
  [40,8192,[],false],[40,8192,[41],false],[40,8192,[],true],
  [40,8191,[32],true],[40,4,[42],true],[40,7,[41,10],true],
  [41,1,[32,13,10,0],false],[41,8192,[],true],[-1,0,[],true],
  [0,1,[9,40],false],[0,8192,[0],false],[0,8192,[],true],[255,1,[41],false],
  [40,1,[41,0,32,255],true]
];
// Each plan specifies its precharged outer arithmetic visits, the
// delimiter sequence and the final expression after successful calls.
const plans=[
  ['next()',next,0,[0]],['open()',open,0,[40]],['end()',end,0,[41]],
  ['add(open(),end())',add(open,end),1,[40,41]],
  ['add(open(),add(end(),ch()))',add(open,add(end,call(1))),1,[40,41],'ch'],
  ['add(open(),add(end(),get(2)))',add(open,add(end,['get',2])),1,[40,41],'expected'],
  ['add(open(),add(2147483647,1))',add(open,over),1,[40],'overflow'],
  ['add(add(2147483647,1),open())',add(over,open),1,[],'overflow']
];

// Independent cost and cursor model. The first read fault preserves
// lookahead. An excess byte is consumed and installed before refusal.
function predict([look,count,bytes,error],[,,initial,sequence,tail]) {
  let visits=initial,cursor=0,expected=0;
  function bump() {
    if (cursor===bytes.length) {
      if (error) {visits+=4;throw io;}
      look=-1;visits+=10;return;
    }
    look=bytes[cursor++];
    if (count===8192) {visits+=16;throw refused;}
    count++;
    visits+=20;
  }
  let value=0;
  try {
    for (const [i,delimiter] of sequence.entries()) {
      if (i && tail) visits++; // inner add before end()
      if (delimiter) {expected=delimiter;visits+=4;} // wrapper and literal store
      visits++; // next
      if (look!==expected) {visits+=10;throw refused;}
      visits+=7;
      bump();
      visits++; // skip
      while (true) {
        visits+=24;
        if (![9,10,13,32].includes(look)) break;
        bump();
      }
      visits++;
    }
    if (tail==='overflow') {visits+=3;throw overflow;}
    if (tail==='ch') {visits+=3;value=look;}
    if (tail==='expected') {visits+=2;value=expected;}
  } catch (fault) {
    assert([io,refused,overflow].includes(fault));
    value=fault;
  }
  assert(visits>0 && visits<=10000);
  const trace=((((10000-visits)*256+expected)*8+bytes.length-cursor)*16384+count)*512+look+1;
  assert(Number.isSafeInteger(trace) && trace>=0 && trace<2**48);
  return {value,trace};
}
const predictions=plans.map(plan=>fixtures.map(f=>predict(f,plan)));

// Test-only SysV observer, with no memory operands or new scalar ABI.
// Capture the volatile registers before returning to C. Compare the
// entire trace even for faults, without emitting any diagnostic bytes.
const host=String.raw`
#include <stdint.h>
#include <stdio.h>
typedef struct { int64_t value; uint64_t trace; } observation;
extern observation observe(int32_t,int32_t,uint32_t,int,uint32_t,uint32_t);
__asm__(".text\n.type observe,@function\nobserve:\n"
  "sub $8,%rsp\ncall execute\nadd $8,%rsp\n"
  "mov %r11d,%edx\nshl $8,%rdx\nor %r10,%rdx\n"
  "shl $3,%rdx\nor %r8,%rdx\nshl $14,%rdx\nor %rsi,%rdx\n"
  "shl $9,%rdx\ninc %edi\nor %rdi,%rdx\nret\n.size observe,.-observe\n");
int main(int argc,char **argv) {
  static const struct { int ch,count; uint32_t bytes,len,error; } cases[]={
    {40,1,0x4129,2,0},{40,2,0xff092920,4,0},{40,1,0x290d0a09,4,0},
    {40,8190,41,2,0},{40,8191,41,1,0},{40,8191,0x4129,2,0},
    {40,8192,0,0,0},{40,8192,41,1,0},{40,8192,0,0,1},
    {40,8191,32,1,1},{40,4,42,1,1},{40,7,0x0a29,2,1},
    {41,1,0x000a0d20,4,0},{41,8192,0,0,1},{-1,0,0,0,1},
    {0,1,0x2809,2,0},{0,8192,0,1,0},{0,8192,0,0,1},{255,1,41,1,0},
    {40,1,0xff200029,4,1}
  };
  static const uint64_t traces[8][20]={
    ${predictions.map(row=>'{'+row.map(x=>x.trace).join(',')+'}').join(',\n    ')}
  };
  if(argc!=3 || argv[1][0]<'0' || argv[1][0]>'7' || argv[1][1]) return 4;
  const char *p=argv[2];
  if(*p<'0'||*p>'9') return 4;
  unsigned i=*p++-'0';
  if(*p) {
    if(i!=1 || *p<'0'||*p>'9'||p[1]) return 4;
    i=10+*p-'0';
  }
  int ch=cases[i].ch,n=cases[i].count;
  uint32_t word=cases[i].bytes,len=cases[i].len,error=cases[i].error;
  if(ch< -1||ch>255||n<0||n>8192||len>4||error>1||(len<4 && (word>>(8*len)))) return 4;
  observation a=observe(ch,n,word,0,len,error),b=observe(ch,n,word,0,len,error);
  if(a.trace!=traces[argv[1][0]-'0'][i]||a.trace!=b.trace||a.value!=b.value) return 4;
  if(a.value==INT64_C(2147483651)) return 2;
  if(a.value==INT64_C(2147483652)) return 3;
  return fwrite(&a.value,sizeof a.value,1,stdout)==1?0:4;
}`;
function observe(dis) {
  const ops=dis.split('\n').filter(s=>/^\s*[0-9a-f]+:/.test(s)).map(s=>
    s.trim().replace(/^[0-9a-f]+:\s+/,'').replace(/\s+/g,' ').replace(/^call [0-9a-f]+ <execute>$/,'call execute'));
  assert.deepEqual(ops,['sub rsp,0x8','call execute','add rsp,0x8','mov edx,r11d','shl rdx,0x8',
    'or rdx,r10','shl rdx,0x3','or rdx,r8','shl rdx,0xe','or rdx,rsi','shl rdx,0x9','inc edi','or rdx,rdi','ret']);
}
function verify(models,native,sources,{runner,reference,listing,prefix}) {
  const src=sources.parse.toString('ascii');
  const pinned=src.slice(0,src.indexOf('art emit()'));
  function compare(key,input,status) {
    const usage={},model=models[key](input,false,usage);
    assert.equal(model.status,status,input.toString().slice(-160));
    assert(usage.cells<=(key==='spaceParse'?574:2247) && usage.calls<=32 && usage.operands<=8);
    if (status) assert.equal(model.bytes.length,0);
    assert.deepEqual(native[key](input,status),model.bytes);
    return model.bytes;
  }
  const parse=(s,status=0)=>compare('spaceParse',Buffer.from(s),status);
  const pack=(x,status=0)=>compare('spaceRoot',Buffer.from(x),status);
  const results=[],counts=[0,0,0,0];
  for (const [i,[source,x]] of plans.entries()) {
    const values=fixtures.map(f=>reference(arts,x,new Parser(...f)));
    assert.deepEqual(values,predictions[i].map(p=>p.value));
    const tree=encode(arts,x,prefix,10);
    assert.deepEqual(parse(pinned+'return '+source),tree);
    results.push(runner(listingFor(arts,x,listing,true),pack(tree),values,i));
    for (const v of values) counts[[overflow,refused,io].indexOf(v)+1]++;
  }
  assert.equal(results.length,pins.length);
  assert.deepEqual(counts,[30,30,85,15]);
  assert.equal(pinned.match(/[a-z]+\s*\(|-?\d+/g).length-arts.length,56);
  const exact=pinned+'return add(open(),add(end(),add(0,0)))';
  const tree=encode(arts,add(open,add(end,add(0,0))),prefix,10);
  assert.deepEqual(parse(exact.padEnd(8192)),tree);
  assert(pack(tree).length<=2037);
  const tooMany=add(open,add(end,add(0,['get',2])));
  // Keep both sides of the declaration boundary below the node and
  // prefix ceilings. Compact get(0) leaves avoid an unrelated byte cap.
  const declarations=n=>Array.from({length:n},(_,i)=>body([],i<4?['get',0]:0));
  const names=Array.from({length:42},(_,i)=>'z'+String.fromCharCode(97+(i>>4),97+(i&15)));
  const table=n=>'system '+names.slice(0,n).map((name,i)=>
    'art '+name+'()->Int{return '+(i<4?'get(0)':'0')+'} ').join('')+'return '+names[n-1]+'()';
  const full=encode(declarations(41),call(40),prefix,10);
  const excess=encode(declarations(42),call(41),prefix,10);
  assert(excess.length<248);
  assert.deepEqual(parse(table(41)),full);
  assert(pack(full).length<=2037);
  const emit=src.slice(0,src.indexOf('art ch()'))+
    src.slice(src.indexOf('art emit()'),src.indexOf('art digit()'))+'return emit()';
  const invalid=[table(42),emit,exact.padEnd(8193),pinned+'return add(open(),add(end(),add(0,get(2))))',
    exact.replace('put(2,40)','put(2,42)'),exact.replace('put(2,41)','put(3,41)'),
    exact.replace('eat() return skip()','open() return skip()'),
    exact.replace('eat() return skip()','next() return skip()'),
    exact.replace('return next()','return next(1)'),
    exact.replace('art end()','art open()'),pinned+'return end(0)',pinned+'return next() trailing',
    sources.parse,sources.snapshot];
  for (const text of invalid) parse(text,2);
  const bad=[excess,encode(arts,tooMany,prefix,10),[...tree,0],[9,...tree.subarray(1)]];
  const offset=tree.indexOf(Buffer.from([1,4,3,4,5,1,20,40,4,6,1,20,41,4,6]));
  assert(offset>0);
  for (const [i,n] of [[2,6],[4,7],[7,42],[9,7],[12,0],[14,255]]) {
    const b=Buffer.from(tree);
    b[offset+i]=n;
    bad.push(b);
  }
  for (let i=offset;i<tree.length;i++) bad.push(tree.subarray(0,i));
  for (const b of bad) pack(b,2);
  for (const tool of Object.values(native)) tool(null,3);
  console.log(results.length,'next/open/end images, Int/Overflow/refusal/read fault',counts,
    invalid.length,'source and',bad.length,'prefix refusals, two read faults');
  return results;
}
const pins=Object.freeze([
  '06509c077654112de9cf2f802d017e74a1d24267f2c337ce5fba3badb71ec464',
  '61b76df4ba219cb4e20678d4b29241bd787608dc1120487bd999c0564ab064db',
  '654e23d1aaef4be3a44fc74c27ca8eda4acbaeb1a42f01336e37496b612753dc',
  '971624be46bbe77d82892af8b07a9c5b2381a0f48cae979fa19fc017d1308919',
  '0ed5b3ab4c9702d1f237403c5c284bb9196b77aa06903c4edc1493301f48b3c0',
  '03aab833cc0f2a90e9849706c7624fec1e552769c13e2305417e5acb14d114a8',
  'f0515ba24352e8b224431e8f6cc49f0e33c13a48d56f589d67cf751f62643431',
  '5b468e2625b0ab12d528a548ce4ea1aedce7bb3a657aa14d813551a1e5ecdbff',
]);
module.exports=Object.freeze({verify,host,disassembly,edges,pins,observe});
