'use strict';
const assert=require('node:assert/strict');
const {parse}=require('../../runelle/pure');
const {filterAssembly,map8Assembly}=require('./form-win64-pair-proof');

function assembly(source,arch,operation){
  const any=operation==='any',all=operation==='all',fold=operation==='fold',filter=operation===true;
  assert(any||all||fold||typeof operation==='boolean');
  const [[name,d],[rows,r],[totals,o]]=parse(source).data;
  const fields=Array.from(d.members,([key,m])=>[key,m.type]);
  assert.deepEqual(fields.map(f=>f[1]),['Bool','Int']);
  assert.deepEqual([r.element,r.capacity,o.element,o.capacity],[name,8,'Int',8]);
  const n=JSON.stringify([[name,fields],[rows,name,8],[totals,'Int',8]]).length;
  if(any&&arch==='x64')return `.intel_syntax noprefix
.text
.globl _runpair
_runpair:
xor eax,eax
mov ecx,20
Lclear:
dec ecx
mov DWORD PTR [rdx+rcx*4],eax
jne Lclear
movzx r8d,BYTE PTR [rsi+11]
cmp r8d,8
ja Lbad
lea eax,[r8*8+${4+n}]
cmp eax,DWORD PTR [rsi+4]
jne Lbad
mov r9d,6
Lbuild:
cmp ecx,r8d
jae Lready
mov rax,QWORD PTR [rsi+rcx*8+12]
add r9d,51
test rax,rax
jns Lcopy
add r9d,2
Lcopy:
cmp edi,r9d
jb Llimit
mov QWORD PTR [rdx+rcx*8+8],rax
inc ecx
mov DWORD PTR [rdx],ecx
jmp Lbuild
Lbad:
mov eax,-1
ret
Lready:
cmp edi,r9d
jb Llimit
xor ecx,ecx
Lcheck:
cmp ecx,r8d
jae Lno
cmp DWORD PTR [rdx+rcx*8+8],0
je Loff
add r9d,9
cmp edi,r9d
jb Llimit
mov eax,DWORD PTR [rdx+rcx*8+12]
add eax,ecx
jo Loverflow
jg Lyes
jmp Lnext
Loff:
add r9d,4
cmp edi,r9d
jb Llimit
Lnext:
inc ecx
jmp Lcheck
Lno:
xor eax,eax
jmp Ldone
Lyes:
mov eax,1
Ldone:
shl r9,32
or rax,r9
ret
Llimit:
mov eax,196608
add eax,edi
shl rax,32
ret
Loverflow:
mov eax,65536
add eax,r9d
shl rax,32
ret
`;
  if(arch==='x64'){
    // Apple clang chooses the store form for register-register instructions.
    return (all||fold?require('./form-win64-pair-proof').assembly:filter?filterAssembly:map8Assembly)(source,true)
      .replace('.text','.text\n.globl _runpair\n_runpair:\nmov r8,rdx\nmov rdx,rsi\nmov ecx,edi')
      .replaceAll('{load} ','').replaceAll('short ','')
      .replace(/^([a-z]\w*):|^(j\w+) (\w+)$/gm,(_,label,j,ref)=>label?'L'+label+':':j+' L'+ref);
  }
  assert.equal(arch,'arm64');
  const header=`.text
.globl _runpair
_runpair:
stp xzr,xzr,[x2]
stp xzr,xzr,[x2,#16]
stp xzr,xzr,[x2,#32]
stp xzr,xzr,[x2,#48]
stp xzr,xzr,[x2,#64]
ldrb w3,[x1,#11]
cmp w3,#8
b.hi Lbad
ldr w4,[x1,#4]
lsl w5,w3,#3
add w5,w5,#${4+n}
cmp w4,w5
b.ne Lbad
`;
  const receiver=header+`mov w4,#6
add x5,x1,#12
add x10,x2,#8
mov w6,#0
Lbuild:
cmp w6,w3
b.hs Lready
ldr x7,[x5,x6,lsl #3]
add w4,w4,#51
tbz x7,#63,Lcopy
add w4,w4,#2
Lcopy:
cmp w0,w4
b.lo Llimit
str x7,[x10,x6,lsl #3]
add w6,w6,#1
str w6,[x2]
b Lbuild
Lready:
`;
  if(fold||any)return receiver+`${any?'':'add w4,w4,#1'}
cmp w0,w4
b.lo Llimit
mov w6,#0
mov w7,#0
Lrow:
cmp w6,w3
b.hs Ldone
add x8,x10,x6,lsl #3
ldr w9,[x8]
cbz w9,Loff
add w4,w4,#9
cmp w0,w4
b.lo Llimit
ldr w9,[x8,#4]
adds w9,w9,w6
b.vs Loverflow
${any?'b.gt Lyes':'adds w7,w7,w9\nb.vs Loverflow'}
b Lnext
Loff:
add w4,w4,#4
cmp w0,w4
b.lo Llimit
Lnext:
add w6,w6,#1
b Lrow
${any?'Lyes:\nmov w7,#1':''}
Ldone:
orr x0,x7,x4,lsl #32
ret
Llimit:
mov w4,w0
movk w4,#3,lsl #16
lsl x0,x4,#32
ret
Loverflow:
movk w4,#1,lsl #16
lsl x0,x4,#32
ret
Lbad:
mov w0,#-1
ret
`;
  if(all)return receiver+`cmp w0,w4
b.lo Llimit
mov w6,#0
Lcheck:
cmp w6,w3
b.hs Lyes
add x7,x10,x6,lsl #3
ldr w8,[x7]
cbz w8,Loff
add w4,w4,#9
cmp w0,w4
b.lo Llimit
ldr w8,[x7,#4]
cbz w8,Lzero
mov w9,#42
sdiv w8,w9,w8
cmp w8,#0
b.le Lno
add w6,w6,#1
b Lcheck
Loff:
add w4,w4,#4
cmp w0,w4
b.lo Llimit
Lno:
mov w7,#0
b Ldone
Lyes:
mov w7,#1
Ldone:
orr x0,x7,x4,lsl #32
ret
Llimit:
mov w4,w0
movk w4,#3,lsl #16
lsl x0,x4,#32
ret
Lzero:
movk w4,#2,lsl #16
lsl x0,x4,#32
ret
Lbad:
mov w0,#-1
ret
`;
  return header+`mov w4,#7
add x5,x1,#12
mov w6,#0
Lsign:
cmp w6,w3
b.hs Lbegin
add x7,x5,x6,lsl #3
ldrb w8,[x7,#7]
add w4,w4,#51
tbz w8,#7,Lpositive
add w4,w4,#2
Lpositive:
add w6,w6,#1
b Lsign
Lbegin:
mov w6,#0
mov w9,#0
add x10,x2,#8
Lrows:
cmp w6,w3
b.hs Lseed
add x7,x5,x6,lsl #3
ldr w8,[x7]
cbz w8,Loff
add w4,w4,#${filter?9:7}
cmp w0,w4
b.lo Llimit
ldr w8,[x7,#4]
adds w8,w8,w6
b.vs Loverflow
${filter?`b.le Lnext
ldr x8,[x7]`:''}
b Lcommit
Loff:
add w4,w4,#4
cmp w0,w4
b.lo Llimit
${filter?'b Lnext':'mov w8,#0'}
Lcommit:
str x8,[x10,x9,lsl #3]
add w9,w9,#1
str w9,[x2]
Lnext:
add w6,w6,#1
b Lrows
Lseed:
add w4,w4,#1
cmp w0,w4
b.lo Llimit
mov w6,#0
mov w7,#0
Lsum:
cmp w6,w9
b.hs Ldone
add w4,w4,#${filter?4:3}
cmp w0,w4
b.lo Llimit
add x8,x10,x6,lsl #3
ldr w8,[x8,#${filter?4:0}]
adds w7,w7,w8
b.vs Loverflow
add w6,w6,#1
b Lsum
Ldone:
orr x0,x7,x4,lsl #32
ret
Llimit:
mov w4,w0
movk w4,#3,lsl #16
lsl x0,x4,#32
ret
Loverflow:
movk w4,#1,lsl #16
lsl x0,x4,#32
ret
Lbad:
mov w0,#-1
ret
`;
}
module.exports={assembly};

// Inspect thin objects and final images. Require a unique external definition
// in executable __TEXT,__text and compare the whole bounded leaf there.
function verify(bytes,arch,code,linked=false){
  const u=i=>bytes.readUInt32LE(i),q=i=>Number(bytes.readBigUInt64LE(i));
  const name=i=>bytes.toString('ascii',i,i+16).split('\0')[0];
  assert.equal(u(0),0xfeedfacf);
  assert.equal(u(4),arch==='arm64'?0x100000c:0x1000007);
  assert.equal(u(12),linked?2:1);
  let p=32,index=0,table,text;
  const end=32+u(20);
  assert(end<=bytes.length && u(16)<=128);
  for(let i=0;i<u(16);i++){
    const cmd=u(p),size=u(p+4);
    assert(size>=8 && size%8===0 && p+size<=end);
    if(cmd===2){
      assert(!table && size===24);
      table=p;
    }
    if(cmd===0x19){
      const sections=u(p+64);
      assert(size===72+80*sections);
      for(let j=0;j<sections;j++){
        index++;
        const s=p+72+j*80;
        if(name(s)!=='__text'||name(s+16)!=='__TEXT')continue;
        assert(!text && !u(s+60));
        assert((u(s+64)&0x80000000)!==0);
        if(linked){
          assert.equal(name(p+8),'__TEXT');
          assert.equal(u(p+60),5);
          assert.equal(q(s+32)-q(p+24),u(s+48)-q(p+40));
          assert(u(s+48)+q(s+40)<=q(p+40)+q(p+48));
        }
        text={index,addr:q(s+32),length:q(s+40),pos:u(s+48)};
      }
    }
    p+=size;
  }
  assert(p===end && table && text && text.pos>=end && text.pos+text.length<=bytes.length);
  if(!linked){
    assert.equal(index,1);
    assert.equal(text.length,code.length);
    if(arch==='arm64')require('../../bootstrap/prelink-validate').validateMachoArm64(bytes);
  }
  const syms=u(table+8),count=u(table+12),strings=u(table+16),length=u(table+20);
  assert(syms+count*16<=bytes.length && strings+length<=bytes.length);
  let offset;
  for(let i=0;i<count;i++){
    const s=syms+16*i,str=strings+u(s);
    assert(str<strings+length);
    if(bytes.toString('latin1',str,str+9)!=='_runpair\0')continue;
    assert.equal(offset,undefined);
    assert.equal(bytes[s+4],15);
    assert.equal(bytes[s+5],text.index);
    const delta=q(s+8)-text.addr;
    assert(delta>=0 && delta+code.length<=text.length);
    offset=text.pos+delta;
  }
  assert(Number.isSafeInteger(offset));
  assert.deepEqual(bytes.subarray(offset,offset+code.length),code);
  return offset;
}
module.exports.verify=verify;
