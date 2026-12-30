'use strict';
const assert=require('node:assert/strict');
const {parse}=require('../../runelle/pure');

// Independent declaration and host transport check, before any probe.
function descriptor(source){
  const [[name,d],[rows,r],[out,o]]=[...parse(source).data];
  const fields=Array.from(d.members,([k,m])=>[k,m.type]);
  assert.deepEqual(fields.map(x=>x[1]),['Bool','Int']);
  assert.deepEqual([r.element,r.capacity,o.element,o.capacity],[name,8,'Int',8]);
  return Buffer.from(JSON.stringify([[name,fields],[rows,name,8],[out,'Int',8]]),'ascii');
}
function admit(source,frame,map){
  assert(Buffer.isBuffer(frame)&&frame.length===264&&!(frame.buffer instanceof SharedArrayBuffer));
  const f=Buffer.from(frame),d=descriptor(source);
  assert.equal(f.readUInt32LE(),1);
  const length=f.readUInt32LE(4);
  assert(length>=4 && length<=256);
  const n=f[11],end=map?28:12+8*n;
  assert(n<=(map?2:8) && length===end-8+d.length);
  assert.deepEqual(f.subarray(8,11),Buffer.from(map?[2,d.length,2]:[3,d.length,8]));
  assert(f.subarray(12+8*n,end).every(x=>x===0));
  assert.deepEqual(f.subarray(end,end+d.length),d);
  assert(f.subarray(8+length).every(x=>x===0));
  for(let i=0;i<n;i++)assert(f.readUInt32LE(12+i*8)<=1);
  return f;
}

function assembly(source,gnu=false){
  const n=descriptor(source).length;
  const map=parse(source).root.kind==='call';
  const a=[
    'xor eax,eax','mov r9d,20','clear_slot:','dec r9d','mov DWORD PTR [r8+r9*4],eax','jne short clear_slot',
    'cmp DWORD PTR [rdx],1','jne short refused',
    ...(map?[
      'cmp DWORD PTR [rdx+4],'+(20+n),'jne short refused',
      'cmp WORD PTR [rdx+8],'+(2+n*256),'jne short refused',
      'cmp BYTE PTR [rdx+10],2','jne short refused','movzx r10d,BYTE PTR [rdx+11]',
      'cmp r10d,2','ja short refused','mov eax,DWORD PTR [rdx+4]'
    ]:[
    'cmp DWORD PTR [rdx+4],256','ja short refused',
    'cmp DWORD PTR [rdx+4],4','jb short refused','cmp WORD PTR [rdx+8],'+(3+n*256),'jne short refused',
    'cmp BYTE PTR [rdx+10],8','jne short refused','movzx eax,BYTE PTR [rdx+11]','cmp eax,8','ja short refused',
    'lea eax,[rax*8+'+(4+n)+']','cmp eax,DWORD PTR [rdx+4]','jne short refused',
    ]),
    'padding_loop:','cmp eax,256','jae short admitted','cmp BYTE PTR [rdx+rax*1+8],0','jne short refused',
    'inc eax','jmp short padding_loop','refused:','mov eax,4294967295','ret',
    'depleted:','mov eax,196608','add eax,ecx','shl rax,32','ret',
    'admitted:',
    ...(map?[
      'mov r11d,17','test r10d,r10d','jz short sum_cost','mov r11d,15',
      'read_sign:','add r11d,46','cmp BYTE PTR [rdx+r9*8+19],128','jb short nonnegative',
      'add r11d,2','nonnegative:','inc r9d','cmp r9d,r10d','jb short read_sign',
      'xor r9d,r9d','cmp ecx,r11d','jb short depleted',
      'map_row:','cmp DWORD PTR [rdx+r9*8+12],0','je short masked',
      'add r11d,7','cmp ecx,r11d','jb short depleted',
      'mov eax,DWORD PTR [rdx+r9*8+16]','add eax,r9d','jo short failed_add','jmp short commit_score',
      'masked:','add r11d,4','cmp ecx,r11d','jb short depleted','xor eax,eax',
      'commit_score:','mov DWORD PTR [r8+r9*8+8],eax','inc r9d','mov DWORD PTR [r8],r9d',
      'cmp r9d,r10d','jb short map_row','lea r11d,[r11+r10*4+9]',
      'sum_cost:','cmp ecx,r11d','jb short depleted','xor eax,eax','test r10d,r10d','jz short emit_total',
      'mov eax,DWORD PTR [r8+8]','cmp r10d,2','jb short emit_total',
      'add eax,DWORD PTR [r8+16]','jo short failed_add',
      'emit_total:','shl r11,32','or rax,r11','ret',
      'failed_add:','mov eax,65536','add eax,r11d','shl rax,32','ret'
    ]:[
    'mov r11d,6','build_rows:','cmp BYTE PTR [rdx+11],r9b','jbe short initial_sum',
    'add r11d,51','cmp ecx,r11d','jb short depleted','mov rax,QWORD PTR [rdx+r9*8+12]',
    'test rax,rax','jns short store_row','add r11d,2','cmp ecx,r11d','jb short depleted',
    'store_row:','mov QWORD PTR [r8+r9*8+8],rax','inc r9d','mov DWORD PTR [r8],r9d','jmp short build_rows',
    'initial_sum:',
    ...(parse(source).root.kind==='all'?[
      'cmp ecx,r11d','jb short depleted','xor r9d,r9d',
      'check_row:','cmp r9d,DWORD PTR [r8]','jae short passed_all',
      'cmp DWORD PTR [r8+r9*8+8],0','jne short enabled_row',
      'add r11d,4','cmp ecx,r11d','jb short depleted','jmp short rejected_row',
      'enabled_row:','add r11d,9','cmp ecx,r11d','jb short depleted',
      'mov eax,DWORD PTR [r8+r9*8+12]','test eax,eax','je short zero_divisor',
      'cmp eax,42','ja short rejected_row',
      'inc r9d','jmp short check_row',
      'passed_all:','mov eax,1','jmp short bool_result','rejected_row:','xor eax,eax',
      'bool_result:','shl r11,32','or rax,r11','ret',
      'zero_divisor:','mov eax,131072','add eax,r11d','shl rax,32','ret'
    ]:[
    'inc r11d','cmp ecx,r11d','jb short depleted','xor r9d,r9d','xor r10d,r10d',
    'sum_rows:','cmp r9d,DWORD PTR [r8]','jae short completed',
    'cmp DWORD PTR [r8+r9*8+8],0','je short ignored','add r11d,9','cmp ecx,r11d','jb short depleted',
    'mov eax,DWORD PTR [r8+r9*8+12]','add eax,r9d','jo short failed_add',
    'add r10d,eax','jo short failed_add','jmp short next_row',
    'ignored:','add r11d,4','cmp ecx,r11d','jb short depleted',
    'next_row:','inc r9d','jmp short sum_rows',
    'completed:','mov eax,r10d','shl r11,32','or rax,r11','ret',
    'failed_add:','mov eax,65536','add eax,r11d','shl rax,32','ret'
    ])
    ])
  ];
  if(!gnu)return ['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    ...a,'witness ENDP','winend LABEL BYTE','END',''].join('\n');
  // Select the same register/register encoding direction used by ML64.
  return ['.intel_syntax noprefix','.text',...a.map(s=>
    /^(xor |add eax,(ecx|r9d|r11d)|add r10d,eax|cmp r9d,r10d|cmp ecx,r11d|mov eax,r10d|or rax,r11)/.test(s)?
      '{load} '+s:s),''].join('\n');
}
module.exports={assembly,host:(s,f)=>admit(s,f,false),hostMap:(s,f)=>admit(s,f,true)};

function pipelineAssembly(source,gnu,filter){
  const n=descriptor(source).length;
  const code=`{load} xor eax,eax
mov r9d,20
clear_slot:
dec r9d
mov DWORD PTR [r8+r9*4],eax
jne short clear_slot
cmp DWORD PTR [rdx],1
jne short refused
cmp DWORD PTR [rdx+4],4
jb short refused
cmp WORD PTR [rdx+8],${3+n*256}
jne short refused
cmp BYTE PTR [rdx+10],8
jne short refused
movzx r10d,BYTE PTR [rdx+11]
cmp r10d,8
ja short refused
lea eax,[r10*8+${4+n}]
cmp eax,DWORD PTR [rdx+4]
jne short refused
padding_loop:
${filter?'test ah,ah\njne short admitted':'cmp eax,256\njae short admitted'}
cmp BYTE PTR [rdx+rax*1+8],0
jne short refused
inc eax
jmp short padding_loop
refused:
mov eax,4294967295
ret
admitted:
mov r11d,7
jmp short test_rows
depleted:
mov eax,196608
{load} add eax,ecx
shl rax,32
ret
read_sign:
add r11d,51
cmp BYTE PTR [rdx+r9*8+19],128
jb short nonnegative
add r11d,2
nonnegative:
inc r9d
test_rows:
{load} cmp r9d,r10d
jb short read_sign
{load} xor r9d,r9d
jmp short test_map
${filter?`filter_row:
add r11d,4
cmp DWORD PTR [rdx+r9*8+12],0
je short advance_row
add r11d,5
{load} cmp ecx,r11d
jb short depleted
mov eax,DWORD PTR [rdx+r9*8+16]
{load} add eax,r9d
jo short failed_add
jle short advance_row
mov eax,DWORD PTR [r8]
mov r10,QWORD PTR [rdx+r9*8+12]
mov QWORD PTR [r8+rax*8+8],r10
inc DWORD PTR [r8]
advance_row:
inc r9d
test_map:
cmp r9b,BYTE PTR [rdx+11]
jb short filter_row
`:`map_row:
cmp DWORD PTR [rdx+r9*8+12],0
je short masked
add r11d,7
{load} cmp ecx,r11d
jb short depleted
mov eax,DWORD PTR [rdx+r9*8+16]
{load} add eax,r9d
jo short failed_add
jmp short commit_score
masked:
add r11d,4
{load} cmp ecx,r11d
jb short depleted
{load} xor eax,eax
commit_score:
mov DWORD PTR [r8+r9*8+8],eax
inc r9d
mov DWORD PTR [r8],r9d
test_map:
{load} cmp r9d,r10d
jb short map_row
`}inc r11d
{load} cmp ecx,r11d
jb short depleted
{load} xor eax,eax
{load} xor r9d,r9d
jmp short test_sum
sum_row:
add r11d,${filter?4:3}
{load} cmp ecx,r11d
jb short depleted
add eax,DWORD PTR [r8+r9*8+${filter?12:8}]
jo short failed_add
inc r9d
test_sum:
${filter?'cmp r9d,DWORD PTR [r8]':'{load} cmp r9d,r10d'}
jb short sum_row
shl r11,32
{load} or rax,r11
ret
failed_add:
mov eax,65536
{load} add eax,r11d
shl rax,32
ret
`;
  if(gnu)return '.intel_syntax noprefix\n.text\n'+code;
  return ['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    code.replaceAll('{load} ',''),'witness ENDP','winend LABEL BYTE','END',''].join('\n');
}
function linuxReference(source,filter=false){
  return `.intel_syntax noprefix
.text
sub rsp,120
lea rdx,[rsp+128]
lea r8,[rsp+32]
mov ecx,edi
call .Lmap8
add rsp,120
mov rdx,rax
shr rdx,32
cmp edx,65535
jbe .Lok
mov eax,2147483648
test edx,131072
jz .Lrestore
add eax,2
.Lrestore:
movzx edx,dx
ret
.Lok:
cdqe
ret
.Lmap8:
`+pipelineAssembly(source,true,filter);
}
module.exports.map8Assembly=(s,gnu)=>pipelineAssembly(s,gnu,false);
module.exports.filterAssembly=(s,gnu)=>pipelineAssembly(s,gnu,true);
module.exports.linuxReference=linuxReference;
