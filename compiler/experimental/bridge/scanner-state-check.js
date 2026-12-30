'use strict';

const assert=require('node:assert/strict');
const refused=2147483651,io=2147483652,overflow=2147483648,limit=2147483650;

// Fixed independent encodings of the same snapshots. No file descriptor,
// pointer, cell address or user-selected bytes cross the scalar boundary.
const host=`
#include <stdint.h>
#include <stdio.h>
extern int64_t execute(int32_t,int32_t,uint32_t,int,uint32_t,uint32_t);
int main(int argc,char **argv) {
  static const struct { int ch,count; uint32_t bytes,len,error; } cases[]={
    {0,0,0,0,0},{-1,0,0x8041ff00,4,0},{7,8191,255,1,0},{0,8192,0,0,0},
    {1,8192,65,1,0},{0,8192,0,0,1},{9,2,0x1234,2,1},{255,0,0xff0080fe,4,1}
  };
  if (argc!=2 || argv[1][0]<'0' || argv[1][0]>'7' || argv[1][1]) return 4;
  const unsigned i=argv[1][0]-'0';
  const int ch=cases[i].ch, n=cases[i].count;
  const uint32_t word=cases[i].bytes,len=cases[i].len,error=cases[i].error;
  if (ch< -1 || ch>255 || n<0 || n>8192 || len>4 || error>1 ||
      (len<4 && (word>>(8*len)))) return 4;
  int64_t result=execute(ch,n,word,0,len,error);
  if (result!=execute(ch,n,word,0,len,error)) return 4;
  if (result==INT64_C(2147483651)) return 2;
  if (result==INT64_C(2147483652)) return 3;
  return fwrite(&result,sizeof result,1,stdout)==1 ? 0 : 4;
}`;

const fixtures=[
  [0,0,[],false],[-1,0,[0,255,65,128],false],[7,8191,[255],false],[0,8192,[],false],
  [1,8192,[65],false],[0,8192,[],true],[9,2,[52,18],true],[255,0,[254,128,0,255],true]
];
function valid(i,v) {
  return Number.isInteger(v) && (i===0?v>=-1 && v<=255:i===1 && v>=0 && v<=8192);
}
class Scanner {
  #cells; #bytes; #error; #cursor=0;
  constructor(ch,count,bytes,error) {
    assert(valid(0,ch) && valid(1,count) && typeof error==='boolean');
    assert(Array.isArray(bytes) && bytes.length<=4);
    for (const b of bytes) assert(Number.isInteger(b) && b>=0 && b<=255);
    this.#bytes=Uint8Array.from(bytes);
    this.#cells=[ch,count];
    this.#error=error;
  }
  get(i) { assert(i===0 || i===1); return this.#cells[i]; }
  put(i,value) {
    if (!valid(i,value)) throw refused;
    this.#cells[i]=value;
    return 0;
  }
  read() {
    if (this.#cursor<this.#bytes.length) return this.#bytes[this.#cursor++];
    if (this.#error) throw io;
    return -1;
  }
}

// Symbolic GNU as labels independently resolve the local jumps and the
// exit to the common stack restore, even under a pending arithmetic push.
function assemble(asm) {
  const call=name=>'call F'+name+'\n.byte 0x48,0x81,0xc4\n.long ';
  asm=asm.replaceAll(call('Read')+'0',`test r8d,r8d
je 1f
movzx eax,dl
shr edx,8
dec r8d
jmp 2f
1:
mov eax,-1
test r9d,r9d
je 2f
mov eax,2147483652
{disp32} jmp done
2:`);
  // The synthetic index marker leaves only the original visit charge.
  asm=asm.replaceAll(call('Index')+'0\npush rax\n','');
  for (const i of [0,1]) asm=asm.replaceAll('push rax\n'+call('Put'+i)+'16',`cmp eax,${i?0:-1}
jl 3f
cmp eax,${i?8192:255}
jg 3f
mov ${i?'esi':'edi'},eax
xor eax,eax
jmp 4f
3:
mov eax,2147483651
{disp32} jmp done
4:`);
  assert(!/call F[A-Z]/.test(asm));
  return asm;
}
function disassembly(dis,asm) {
  const regs=/\b(?:[re]?[ds]i|[ds]il|[re]?dx|d[lh]|r[89][dwb]?)\b/;
  const actual=dis.split('\n').filter(s=>regs.test(s)).map(s=>s.trim().replace(/^[0-9a-f]+:\s+/,'').replace(/\s+/g,' ').replace('edx,0x8','edx,8'));
  assert.deepEqual(actual,asm.split('\n').filter(s=>regs.test(s)));
  assert(!/syscall|\(bad\)|\[/.test(dis));
}

function verify(models,native,sources,{runner,reference,program,listing,prefix}) {
  require('./scanner-state-layout').audit(sources.snapshot);
  const input=[255,0],copy=new Scanner(0,0,input,false);
  input.reverse();
  assert.deepEqual([copy.read(),copy.read(),copy.read(),copy.read()],[255,0,-1,-1]);
  for (const x of [[-2,0,[],false],[256,0,[],false],[0,-1,[],false],[0,8193,[],false],
    [0,0,[256],false],[0,0,[-1],false],[0,0,[0,0,0,0,0],false],[0,0,[],1]])
    assert.throws(()=>new Scanner(...x));
  for (const [i,v] of [[2,0],[-1,0],[0,256],[0,-2],[1,8193],[1,-1]]) {
    assert.throws(()=>copy.put(i,v),e=>e===refused);
    assert.deepEqual([copy.get(0),copy.get(1)],[0,0]);
  }
  function compare(key,input,status) {
    const usage={},expected=models[key](input,false,usage);
    assert.equal(expected.status,status,input.toString().slice(0,160));
    assert(usage.cells<=(key==='stateParse'?574:2247) && usage.calls<=32 && usage.operands<=8);
    if (status) assert.equal(expected.bytes.length,0);
    assert.deepEqual(native[key](input,status),expected.bytes);
    return expected.bytes;
  }
  const parse=(s,status=0)=>compare('stateParse',Buffer.from(s),status);
  const pack=(x,status=0)=>compare('stateRoot',Buffer.from(x),status);
  const results=[],counts=[0,0,0,0,0];
  const read=['read'],ch=['get',0],count=['get',1],bad=['abort',2];
  const put=(i,x)=>['put',i,x],add=(a,b)=>['add',a,b],call=i=>['call',i];
  const fill=n=>fixtures.map(()=>n);
  function check(arts,expr,values,text=program(arts,expr)) {
    const trees=[...arts,expr];
    const expected=fixtures.map(x=>reference(arts,expr,new Scanner(...x)));
    assert.deepEqual(expected,values);
    for (const v of expected) counts[[overflow,limit,refused,io].indexOf(v)+1]++;
    const tree=parse(text);
    assert.deepEqual(tree,Buffer.from([7,arts.length,...trees.flatMap(prefix)]));
    results.push(runner(assemble(listing(trees)),pack(tree),expected,results.length));
  }
  const lines=sources.parse.toString().split('\n');
  const initial=lines.slice(0,3).join('\n');
  assert.equal(lines[4].trim(),'put(0,read())');
  assert.equal(lines[7].trim(),'put(1,add(get(1),1))');
  const load=put(0,read),inc=put(1,add(count,1));
  const first=[-1,0,255,-1,65,io,52,254];
  check([bad,ch],read,first,initial+'\nreturn read()');
  check([bad,ch],load,[0,0,0,0,0,io,0,0],initial+'\nreturn '+lines[4].trim());
  check([bad,ch],inc,[0,0,0,refused,refused,refused,0,0],initial+'\nreturn '+lines[7].trim());
  check([bad,ch,load],add(call(2),call(1)),first);
  const next=add(load,ch);
  check([next],['sub',call(0),call(0)],[0,-255,256,0,66,io,34,126]);
  check([load],add(call(0),add(call(0),add(call(0),next))),[-1,128,-1,-1,-1,io,io,255]);
  check([load],add(call(0),add(call(0),add(call(0),add(call(0),read)))),[-1,-1,-1,-1,-1,io,io,io]);
  // Expression equivalent of the ordered bump statements. Return a
  // diagnostic encoding of both cells, including the selected EOF path.
  const bump=add(load,['if',['eq',call(1),-1],0,['if',['lt',count,8192],inc,call(0)]]);
  check([bad,ch,bump],add(call(2),add(['mul',count,256],ch)),
    [-1,256,8192*256+255,8192*256-1,refused,io,3*256+52,256+254]);
  check([inc],add(inc,count),[1,1,8192,refused,refused,refused,3,1]);
  check([ch],add(put(0,put(1,7)),add(ch,count)),fill(7));
  for (const [i,v] of [[0,-2],[0,256],[1,-1],[1,8193]]) check([ch],put(i,v),fill(refused));
  check([ch],put(0,add(2147483647,1)),fill(overflow));
  check([ch],add(bad,read),fill(refused));
  check([ch],add(read,bad),[refused,refused,refused,refused,refused,io,refused,refused]);
  check([ch],['if',['lt',count,8192],read,ch],[-1,0,255,0,1,0,52,254]);
  const defs=[0];
  for (let i=0;i<11;i++) defs.push(add(call(i),call(i)));
  const work=[11,8,7,6,2,0].map(call).reduce(add);
  check(defs,add(work,load),fill(limit));
  check(defs,add(work,read),first);
  // Static controls with 15 pending writes plus a leaf. Two such
  // declarations and the scalar call use all 63 nodes.
  const nest=(depth,x)=>Array(depth).fill(0).reduce(a=>put(0,a),x);
  const exact=[nest(15,read),nest(15,read)];
  const tree=parse(program(exact,call(0)));
  assert.deepEqual(tree,Buffer.from([7,2,...exact.flatMap(prefix),4,0]));
  for (const arts of [[nest(16,read)],[nest(15,ch),exact[1]]]) {
    parse(program(arts,call(0)),2);
    pack([7,arts.length,...arts.flatMap(prefix),4,0],2);
  }
  const base=program([ch],call(0));
  const invalid=['put()','put(0)','put(2,0)','put(-1,0)','put(-0,0)','put(00,0)','put(01,0)',
    'put(0,)','put(0,1,2)','put(get(0),0)','put(add(0,1),1)','read(0)','read(','read( )!',
    'write(1)','get(2)','if eq(0,0){1}else{put(2,0)}','put(0,read(0))']
    .map(x=>base.replace('get(0)',x));
  invalid.push(base.replace('art a','art put'),base.replace('art a','art read'),base.replace('system','program'),
    base.padEnd(8193),sources.parse,sources.root,sources.snapshot);
  for (const s of invalid) parse(s,2);
  const rejected=[[6,1,16,14],[7,1,16],[7,1,16,17],[7,1,16,18],[7,1,16,19],[7,1,16,255],
    [7,1,16,17,0],[7,1,16,17,16,0],[7,1,16,5,0],[7,1,16,9,0],[7,1,16,4,1]];
  for (const x of rejected) pack(x,2);
  for (const tool of Object.values(native)) tool(null,3);
  assert.equal(results.length,pins.length);
  assert.deepEqual(counts,[78,8,8,54,12]);
  console.log('Int/Overflow/Limit/refused/read error',counts);
  console.log(results.length,'state cases,',invalid.length+2,'source and',rejected.length+2,'prefix refusals, two read faults');
  return results;
}
const pins=Object.freeze([
  '3e883859786610f000a62ffacf9158e966e76694c32df49ba0bbebaca85b1484',
  'ef14bd775651531c6b34d9abc796521bcfa1307bd6229d240856b9fff08c2c95',
  '4ab3c6bbcb4c9b61be9df8f8f83f71cb9f1498eab55638a0b141da345df5a0bb',
  '2857eb40d01aa6b29be3e98f1fe84e4457f8951bc088d480596fdb8ef46fe874',
  'd71b827751905a2b3f0978c4357e984cbb54e8a20f000252eb4693c4fc2ef331',
  '7c74a3a55be7e44e1124a38fa4994184356e78a958300c39c39732d70d744f7a',
  'b3af3a93ed8853ed79997d5a2da715f47ec709b295795332982b28abe66822c4',
  'fa9415f38f0f961417151564ecf41e5ddb65b5dda5d719f6e00e275389875c7f',
  'ed66b15f76cc696853edbe3765eb87c20c10c912140640f91070d3813a386622',
  '03c490dd458c79465982e91ab16e1dcc9bdbfb0a3ab0317f78ff7a60ae52b3d8',
  'a12dd790cca8d0ea128fe9e350fde6f057418902eb79becfbefa10685f87f99a',
  '47e188a64a57471fc7edfd43fad06803bb2b6b1568812176c64d7f59ca59cc94',
  '6683e2e292444569e9f827483ef8031c2f6aac252938457c9373d1a1b291dd6c',
  '0bf7cacc21d4d6a25694f85b4abc585f97ffb7704cdd8f031cdeffc563030881',
  'ec8f9f47b98bbbfee86e05bec62651af75065f69c81b7ee1152e5dd6291dc06a',
  'f9971c4d6237fb72cd198a002aff86c4a071b5fc1f1eca83df82100810e07d5b',
  'd5b2aae0c1f71e1b08ca43b6a378523690221ecef226527d30d3dbb327c15d7b',
  'd5eea4e49bbcfc3020cfcc9cc10f950000b05adfe4916a51b54545985cae808e',
  'c856a9d378dfacb70694ede344edd709bdc44e93c9e946993b0412d2fce3d7ee',
  'c56a45ec6791d08a483f100872ab2a072b77ce5c08a160e51d5018484535e0f4',
]);
module.exports=Object.freeze({verify,host,disassembly,pins,assemble,Scanner,fixtures});
