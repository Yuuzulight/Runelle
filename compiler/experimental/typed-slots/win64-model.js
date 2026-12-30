'use strict';
// Data-only model of the exact, independently assembled fixture subset.
// No loader or executable memory. Not a general disassembler or emulator.
const assert=require('node:assert/strict');

function model(listing,starts,wide=false) {
  const size=wide?288:224;
  const ops=new Map();
  let prev;
  for(const line of listing.split('\n')) {
    const match=line.match(/^\s*([a-f0-9]+):\s+(\w+)\s*(.*)$/);
    if(!match)continue;
    const [,hex,op,args]=match;
    const pc=parseInt(hex,16);
    if(prev)prev.next=pc;
    const [a,b]=args.replace('DWORD PTR ','').split(',');
    prev={op,a,b,target:parseInt(a,16)};
    ops.set(pc,prev);
  }
  for(const {op,target} of ops.values()){
    if(op==='call')assert(starts.includes(target));
    if(op.startsWith('j'))assert(ops.has(target));
  }
  return function observe(fuel) {
    // Numeric 32-bit words except for the final three packed register lanes.
    const r={eax:0,ecx:fuel,r9d:0,r10d:0,r11d:0,rbp:0x7777,rsp:0x8008};
    const stack=new Map([[r.rsp,-1]]);
    let pc=0,zero,borrow,overflow,less;
    function addr(x,lea=false){
      const [,base,sign,disp]=x.match(/^\[(rbp|rsp)([+-])0x([0-9a-f]+)\]$/);
      const d=parseInt(disp,16)*(sign==='+'?1:-1);
      if(lea)assert(base==='rsp' && d===size);
      else if(base==='rsp')assert(d>=32 && d<=(wide?152:88) && d%8===0);
      if(base==='rbp') assert((d>=-128 && d<0 && d%4===0) || (d>=48 && d<=(wide?168:104) && d%8===0));
      return r[base]+d;
    }
    function read(x) {
      if(x.startsWith('0x'))return Number(x);
      if(x.startsWith('[')){
        const value=stack.get(addr(x));
        assert.notEqual(value,undefined);
        return value;
      }
      assert(Object.hasOwn(r,x));
      return r[x];
    }
    function write(x,v) {
      if(x.startsWith('['))stack.set(addr(x),v>>>0);
      else {assert(Object.hasOwn(r,x));r[x]=v>>>0;}
    }
    function push(v){r.rsp-=8;stack.set(r.rsp,v);}
    function pop(){const v=stack.get(r.rsp);r.rsp+=8;return v;}
    for(let remaining=2000000;remaining>0;remaining--){
      const {op,a,b,target,next}=ops.get(pc);
      pc=next;
      switch(op){
        case 'push': push(read(a));break;
        case 'pop': write(a,pop());break;
        case 'lea': write(a,addr(b,true));break;
        case 'call':
          assert.equal(r.rsp%16,0);
          push(next);pc=target;
          break;
        case 'ret':
          pc=pop();
          if(pc===-1){
            assert.equal(r.rsp,0x8010);
            assert.equal(r.rbp,0x7777);
            return r.rax;
          }
          break;
        case 'mov': write(a,read(b));break;
        case 'sub': case 'add': case 'imul': case 'cmp': {
          const x=read(a),y=read(b);
          zero=x===y;borrow=x<y;less=(x|0)<(y|0);
          if(op==='cmp')break;
          if(a==='rsp' && op==='sub'){
            assert.equal(y,size);
            assert(x-y>=0x8008-(wide?2424:1912));
            // Each activation must initialize its own slots.
            for(let pos=x-y;pos<x;pos+=4)stack.delete(pos);
          }
          const s=x|0,t=y|0;
          const value=op==='sub'?s-t:op==='add'?s+t:s*t;
          overflow=value>2147483647||value< -2147483648;
          write(a,op==='imul'?Math.imul(s,t):value);
          break;
        }
        case 'xor': write(a,read(a)^read(b));break;
        case 'inc': write(a,read(a)+1);break;
        case 'test': zero=(read(a)&read(b))===0;break;
        case 'cdq': r.edx=(r.eax|0)<0?-1:0;break;
        case 'idiv': {
          const n=r.eax|0,d=read(a)|0;
          assert.equal(r.edx,n>>31);
          assert(d!==0 && !(n===-2147483648 && d===-1));
          write('eax',Math.trunc(n/d));break;
        }
        case 'sete': case 'setl': r.al=Number(op==='sete'?zero:less);break;
        case 'movzx': write(a,read(b));break;
        case 'shl': r[a]=BigInt(read(a+'d'))<<BigInt(b);break;
        case 'or': r.rax=(r.rax??BigInt(r.eax))|read(b);break;
        case 'jmp':pc=target;break;
        case 'jo':if(overflow)pc=target;break;
        case 'jb':if(borrow)pc=target;break;
        case 'ja':if(!borrow&&!zero)pc=target;break;
        case 'jae':if(!borrow)pc=target;break;
        case 'je':if(zero)pc=target;break;
        case 'jne':if(!zero)pc=target;break;
        default:assert.fail('Unknown fixture op '+op);
      }
    }
    assert.fail('Fixture observation exceeded step limit');
  };
}
module.exports={model};
