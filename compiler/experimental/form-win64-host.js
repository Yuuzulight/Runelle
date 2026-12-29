'use strict';
// Fixed trusted caller. Emit a 24-byte record per call: RAX followed by
// the first 16 bytes of caller-owned home space after the leaf returns.
const budgets=[...Array.from({length:17},(_,i)=>i),127,128,9999,10000];
const inputs=budgets.flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);
const imm=n=>'0'+BigInt.asUintN(64,n).toString(16)+'h';
const regs=['rbx','rbp','rsi','rdi','r12','r13','r14','r15'];
const canary=i=>0x134689ac5427bd10n+BigInt(i)*0x0101010101010101n;
const mapInputs=[...Array.from({length:27},(_,i)=>i),127,128,9999,10000]
  .flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);
function probe(mapping=false){return emitProbe(mapping?mapInputs:inputs);}
function emitProbe(inputs){
  const a=['OPTION CASEMAP:NONE','PUBLIC start','EXTERN formleaf:PROC',
    'EXTERN GetStdHandle:PROC','EXTERN WriteFile:PROC','EXTERN ExitProcess:PROC',
    '.const','ALIGN 16'];
  for(let i=6;i<=15;i++)a.push('vec'+i+' QWORD '+imm(canary(i))+','+imm(~canary(i)));
  a.push('budgets LABEL QWORD',...inputs.map(n=>'QWORD '+imm(n)),'.data',
    'savedStack QWORD 0','ordinal QWORD 0','results BYTE '+inputs.length*24+' DUP(0)',
    '.code','start PROC','and rsp,-16','sub rsp,80h','again:');
  for(const [i,r] of regs.entries())a.push('mov '+r+','+imm(canary(i)));
  for(let i=6;i<=15;i++)a.push('movdqu xmm'+i+',XMMWORD PTR [vec'+i+']');
  for(let i=0;i<6;i++)a.push('mov r10,'+imm(canary(20+i)),'mov QWORD PTR [rsp+'+8*i+'],r10');
  a.push('mov QWORD PTR [savedStack],rsp','test rsp,15','jne failed',
    'mov r10,QWORD PTR [ordinal]','lea r11,budgets','mov rcx,QWORD PTR [r11+r10*8]',
    'call formleaf','cmp rsp,QWORD PTR [savedStack]','jne failed',
    'mov r10,QWORD PTR [ordinal]','imul r10,r10,24','lea r11,results',
    'mov QWORD PTR [r11+r10],rax','movdqa xmm0,XMMWORD PTR [rsp]',
    'movdqu XMMWORD PTR [r11+r10+8],xmm0');
  for(const [i,r] of regs.entries())a.push('mov r10,'+imm(canary(i)),'cmp '+r+',r10','jne failed');
  for(let i=6;i<=15;i++)a.push('movdqu xmm0,XMMWORD PTR [vec'+i+']','pcmpeqb xmm0,xmm'+i,
    'pmovmskb r10d,xmm0','cmp r10d,0FFFFh','jne failed');
  for(let i=3;i<6;i++)a.push('mov r10,'+imm(canary(20+i)),'cmp QWORD PTR [rsp+'+8*i+'],r10','jne failed');
  a.push('inc QWORD PTR [ordinal]','cmp QWORD PTR [ordinal],'+inputs.length,'jb again',
    'mov ecx,-11','call GetStdHandle','mov rcx,rax','lea rdx,results','mov r8d,'+inputs.length*24,
    'lea r9,[rsp+48]','mov QWORD PTR [rsp+32],0','call WriteFile','test eax,eax','je failed',
    'cmp DWORD PTR [rsp+48],'+inputs.length*24,'jne failed','xor ecx,ecx','call ExitProcess',
    'failed:','mov ecx,111','call ExitProcess','start ENDP','END','');
  return a.join('\n');
}
module.exports={probe,inputs,mapInputs};
