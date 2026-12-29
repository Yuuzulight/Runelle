'use strict';
const {fixture}=require('./form-win64-map-cases');
const block=Array.from('3141592653589793',c=>c.charCodeAt(0));
const min=-2147483648,max=2147483647;
const wide=[
  ...Array.from({length:17},(_,i)=>fixture(block.slice(0,16-i),15)),
  fixture(block,null),fixture([],null),fixture(block,-1),fixture(block,16),
  fixture(block,max),fixture(block,0),fixture(block,15,'i'),
  fixture([...block.slice(0,15),min],-1),fixture([min,...block.slice(1)],null),
  fixture([max,...block.slice(1)],0,-1),fixture([...block.slice(0,8),min],0,'i'),
  fixture(block.map((x,i)=>i===15?min+48:x),15),
  fixture(block.map((x,i)=>i===15?max:x),15)
];
const wideInputs=[...Array.from({length:118},(_,i)=>i),128,9999,10000]
  .flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);

// Independent MASM witness parameterized by the fixture operation only.
function wideReference({at,delta}){
  const lit=x=>'0'+(x>>>0).toString(16)+'h';
  const guard=['cmp ecx,DWORD PTR [rsp+8]','jb short exhausted'];
  const fault=['add eax,DWORD PTR [rsp+8]','shl rax,32','ret'];
  const a=['OPTION CASEMAP:NONE','PUBLIC witness','PUBLIC winend','.code','witness PROC',
    'xor eax,eax','mov r9d,20','wipe_lane:','dec r9d','mov DWORD PTR [r8+r9*4],eax',
    'jne short wipe_lane','cmp DWORD PTR [rdx],16','jbe short valid_count',
    'mov eax,0FFFFFFFFh','ret','valid_count:','imul eax,DWORD PTR [rdx],3',
    'add eax,3','mov DWORD PTR [rsp+8],eax',...guard,
    'next_lane:','cmp r9d,DWORD PTR [rdx]','jae short terminal_op',
    'add DWORD PTR [rsp+8],4',...guard,'mov eax,DWORD PTR [rdx+r9*4+4]'];
  if(delta==='i')a.push('sub eax,r9d');
  else a.push('mov r10d,'+lit(delta),'sub eax,r10d');
  a.push('jo short bad_value','mov DWORD PTR [r8+r9*4+4],eax','inc r9d',
    'mov DWORD PTR [r8],r9d','jmp short next_lane','terminal_op:');
  if(at===null)a.push('mov eax,DWORD PTR [r8]');
  else a.push('inc DWORD PTR [rsp+8]',...guard,'mov r10d,'+lit(at),
    'cmp r10d,DWORD PTR [r8]','jae short bad_index','mov eax,DWORD PTR [r8+r10*4+4]');
  a.push('mov DWORD PTR [rsp+16],eax','mov eax,DWORD PTR [rsp+8]',
    'mov DWORD PTR [rsp+20],eax','mov rax,QWORD PTR [rsp+16]','ret',
    'exhausted:','mov eax,30000h','add eax,ecx','shl rax,32','ret',
    'bad_value:','mov eax,10000h',...fault);
  if(at!==null)a.push('bad_index:','mov eax,40000h',...fault);
  return a.concat('witness ENDP','winend LABEL BYTE','END','').join('\n');
}
module.exports={wide,wideInputs,wideReference};
