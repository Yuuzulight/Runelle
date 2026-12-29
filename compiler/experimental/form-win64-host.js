'use strict';
// Fixed trusted caller. Compact probes emit RAX followed by
// the first 16 bytes of caller-owned home space. Wide probes capture RAX and the entire 80-byte destination.
const budgets=[...Array.from({length:17},(_,i)=>i),127,128,9999,10000];
const inputs=budgets.flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);
const imm=n=>'0'+BigInt.asUintN(64,n).toString(16)+'h';
const regs=['rbx','rbp','rsi','rdi','r12','r13','r14','r15'];
const canary=i=>0x134689ac5427bd10n+BigInt(i)*0x0101010101010101n;
const mapInputs=[...Array.from({length:27},(_,i)=>i),127,128,9999,10000]
  .flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);
function probe(mapping=false){return emitProbe(mapping?mapInputs:inputs);}
function wideProbe(argument){
  if(!Buffer.isBuffer(argument)||argument.length!==80)throw Error('Invalid caller slot');
  return emitProbe(require('./form-win64-wide').wideInputs,argument);
}
function blockProbe(argument){
  if(!Buffer.isBuffer(argument)||argument.length!==264)throw Error('Invalid caller frame');
  return emitProbe(require('./form-win64-block').budgets,argument);
}
function digitProbe(argument){
  if(!Buffer.isBuffer(argument)||argument.length!==264)throw Error('Invalid caller frame');
  return emitProbe(require('./form-win64-digits').digitBudgets,argument,true);
}
function combineProbe(argument){
  if(!Buffer.isBuffer(argument)||argument.length!==264)throw Error('Invalid caller frame');
  return emitProbe(require('./form-win64-combine').combineBudgets,argument,true,true);
}
function scanProbe(argument,batch,fused=false){
  if(!Buffer.isBuffer(argument)||argument.length!==264)throw Error('Invalid caller frame');
  return emitProbe(batch,argument,false,false,true,null,fused);
}
function textProbe(argument,batch,text,fused=false){
  if(!Buffer.isBuffer(argument)||argument.length!==264||text.template.length!==65)throw Error('Invalid text caller');
  return emitProbe(batch,argument,false,false,true,text,fused);
}
// The CLI uses one fixed caller. No input bytes enter the assembler.
function statisticsCaller(template){
  return emitProbe([10000n],Buffer.alloc(264),false,false,true,{template},true,true);
}
function emitProbe(inputs,argument,digits=false,combine=false,scan=false,text=null,fused=false,stdin=false){
  const frame=argument?.length===264;
  const stride=text?240:scan?144:digits?168:argument?88:24;
  const setup=[],verify=[],save=[];
  if(argument){
    // Disjoint aligned copies with a guard on both sides.
    const dest=frame?352:160;
    const guards=scan?[48,56,328,336,344,488,496,504]:frame?[48,56,328,336,344,432,440]:[48,56,144,152,240,248];
    if(text){
      guards.push(528,536,624,632);
      for(let i=544;i<624;i+=8)setup.push('mov QWORD PTR [rsp+'+i+'],-1');
    }
    if(digits)guards.push(528,536);
    for(const offset of guards){
      const v=imm(canary(offset));
      setup.push('mov r10,'+v,'mov QWORD PTR [rsp+'+offset+'],r10');
      verify.push('mov r10,'+v,'cmp QWORD PTR [rsp+'+offset+'],r10','jne failed');
    }
    for(let i=0;i<argument.length;i+=8){
      const v=imm(argument.readBigUInt64LE(i)),slot='QWORD PTR [rsp+'+(64+i)+']';
      const load=stdin?'mov r10,QWORD PTR [framebytes+'+i+']':'mov r10,'+v;
      setup.push(load,'mov '+slot+',r10');
      if(scan&&i<136)setup.push('mov QWORD PTR [rsp+'+(dest+i)+'],-1');
      if(!scan&&i<80)setup.push('mov r10,'+imm(canary(i)),'mov QWORD PTR [rsp+'+(dest+i)+'],r10');
      verify.push(load,'cmp '+slot+',r10','jne failed');
    }
    setup.push('lea rdx,[rsp+64]','lea r8,[rsp+'+dest+']');
    for(let i=0;i<(scan?128:80);i+=16)save.push('movdqa xmm0,XMMWORD PTR [rsp+'+(dest+i)+']',
      'movdqu XMMWORD PTR [r11+r10+'+(8+i)+'],xmm0');
    if(scan)save.push('mov r9,QWORD PTR [rsp+480]','mov QWORD PTR [r11+r10+136],r9');
    if(digits){
      setup.push('lea r9,[rsp+448]');
      for(let i=0;i<80;i+=8)setup.push('mov r10,'+imm(canary(80+i)),'mov QWORD PTR [rsp+'+(448+i)+'],r10');
      for(let i=0;i<80;i+=16)save.push('movdqa xmm0,XMMWORD PTR [rsp+'+(448+i)+']',
        'movdqu XMMWORD PTR [r11+r10+'+(88+i)+'],xmm0');
    }
  }else save.push('movdqa xmm0,XMMWORD PTR [rsp]','movdqu XMMWORD PTR [r11+r10+8],xmm0');
  // A zero upper word denotes frame refusal. Source faults have a
  // nonzero tag above the visit count. Neither may enter the fold.
  const resume=combine?[
    'mov r8,rax','shr r8,32','test r8d,r8d','jz end_pair',
    'cmp r8d,0FFFFh','ja end_pair','cmp eax,DWORD PTR [rsp+352]','jne failed',
    'lea rdx,[rsp+352]','mov r10,QWORD PTR [ordinal]','lea r11,budgets',
    'mov rcx,QWORD PTR [r11+r10*8]','call formfold',
    'cmp rsp,QWORD PTR [savedStack]','jne failed','end_pair:']:[];
  const a=['OPTION CASEMAP:NONE','PUBLIC start','EXTERN formleaf:PROC',
    ...(stdin?['EXTERN ReadFile:PROC']:[]),
    ...(combine||text?['EXTERN formfold:PROC']:[]),
    'EXTERN GetStdHandle:PROC','EXTERN WriteFile:PROC','EXTERN ExitProcess:PROC',
    '.const','ALIGN 16'];
  for(let i=6;i<=15;i++)a.push('vec'+i+' QWORD '+imm(canary(i))+','+imm(~canary(i)));
  if(text)a.push('formatbytes LABEL BYTE',...Array.from(text.template,x=>'BYTE '+x),'ALIGN 8');
  a.push('budgets LABEL QWORD',...inputs.map(n=>'QWORD '+imm(n)),'.data',
    ...(stdin?['framebytes BYTE 264 DUP(0)']:[]),
    'savedStack QWORD 0','ordinal QWORD 0','results BYTE '+inputs.length*stride+' DUP(0)',
    '.code','start PROC','and rsp,-16',text?'sub rsp,280h':scan?'sub rsp,200h':digits?'sub rsp,220h':frame?'sub rsp,1C0h':argument?'sub rsp,100h':'sub rsp,80h');
  if(stdin)a.push('mov ecx,-10','call GetStdHandle','mov rcx,rax','lea rdx,framebytes',
    'mov r8d,264','lea r9,[rsp+48]','mov QWORD PTR [rsp+32],0','call ReadFile',
    'test eax,eax','je failed','cmp DWORD PTR [rsp+48],264','jne failed');
  a.push('again:');
  for(const [i,r] of regs.entries())a.push('mov '+r+','+imm(canary(i)));
  for(let i=6;i<=15;i++)a.push('movdqu xmm'+i+',XMMWORD PTR [vec'+i+']');
  for(let i=0;i<6;i++)a.push('mov r10,'+imm(canary(20+i)),'mov QWORD PTR [rsp+'+8*i+'],r10');
  a.push(...setup,'mov QWORD PTR [savedStack],rsp','test rsp,15','jne failed',
    'mov r10,QWORD PTR [ordinal]','lea r11,budgets','mov rcx,QWORD PTR [r11+r10*8]',
    'call formleaf','cmp rsp,QWORD PTR [savedStack]','jne failed',...resume,
    'mov r10,QWORD PTR [ordinal]','imul r10,r10,'+stride,'lea r11,results',
    'mov QWORD PTR [r11+r10],rax',...save,...verify);
  const checksAt=a.length;
  for(const [i,r] of regs.entries())a.push('mov r10,'+imm(canary(i)),'cmp '+r+',r10','jne failed');
  for(let i=6;i<=15;i++)a.push('movdqu xmm0,XMMWORD PTR [vec'+i+']','pcmpeqb xmm0,xmm'+i,
    'pmovmskb r10d,xmm0','cmp r10d,0FFFFh','jne failed');
  const preserved=a.slice(checksAt);
  // The scan reserves all 32 home bytes. Its last eight scratch
  // bytes overlap the older probes' optional guard at offset 24.
  // Keep all other guards and check every untouched scratch byte.
  if(scan){
    let max=0;
    const length=argument.readUInt32LE(4);
    if(!fused&&argument.readUInt32LE()===1&&length<=256&&argument.subarray(8+length).every(x=>x===0)){
      for(let i=0;i<length;i+=16){
        const codes=argument.subarray(8+i,8+Math.min(i+16,length));
        max=Math.max(max,codes.filter(x=>x>=48&&x<=57).length);
      }
    }
    for(let i=max;i<16;i++){
      const byte=Number((canary(22+(i>>3))>>BigInt((i%8)*8))&255n);
      a.push('cmp BYTE PTR [rsp+'+(16+i)+'],'+byte,'jne failed');
    }
  }
  for(let i=scan?4:3;i<6;i++)a.push('mov r10,'+imm(canary(20+i)),'cmp QWORD PTR [rsp+'+8*i+'],r10','jne failed');
  if(text){
    const locate=['mov r10,QWORD PTR [ordinal]','imul r10,r10,'+stride,'lea r11,results'];
    // A refused frame has no Text1 result. On scan Limit, pass only
    // the status and cleared arguments. Never read an uncommitted pair.
    a.push(...locate,'mov rax,QWORD PTR [r11+r10]','shr rax,32','test eax,eax','jz no_text',
      'mov DWORD PTR [rsp+524],eax');
    if(text.values){
      for(const [i,x] of text.values.entries())
        a.push('mov DWORD PTR [rsp+'+(512+4*i)+'],0'+(x>>>0).toString(16)+'h');
    }else{
      a.push('mov edx,DWORD PTR [rsp+68]','mov DWORD PTR [rsp+512],edx',
        'mov QWORD PTR [rsp+516],0','cmp eax,0FFFFh','ja have_args',
        'cmp edx,256','ja failed','shr edx,4','mov rax,QWORD PTR [rsp+rdx*8+352]',
        'cmp eax,DWORD PTR [r11+r10]','jne failed','mov QWORD PTR [rsp+516],rax','have_args:');
    }
    a.push('movdqa xmm0,XMMWORD PTR [rsp+512]','movdqu XMMWORD PTR [r11+r10+144],xmm0',
      'mov r10,QWORD PTR [ordinal]','lea r11,budgets','mov rcx,QWORD PTR [r11+r10*8]',
      'lea rdx,[rsp+512]','lea r8,[rsp+544]','lea r9,formatbytes','call formfold',
      'cmp rsp,QWORD PTR [savedStack]','jne failed','cmp rax,QWORD PTR [rsp+544]','jne failed',
      ...verify,...preserved,...locate);
    for(let i=4;i<6;i++)a.push('mov rax,'+imm(canary(20+i)),'cmp QWORD PTR [rsp+'+8*i+'],rax','jne failed');
    // The second leaf must not alter the tuple, frame or scan snapshots.
    for(let i=0;i<152;i+=8){
      const slot=i<136?352+i:512+i-136;
      a.push('mov rax,QWORD PTR [rsp+'+slot+']','cmp rax,QWORD PTR [r11+r10+'+(i+8)+']','jne failed');
    }
    a.push('jmp copy_text','no_text:','mov QWORD PTR [r11+r10+144],-1','mov QWORD PTR [r11+r10+152],-1','copy_text:');
    for(let i=0;i<80;i+=16)a.push('movdqa xmm0,XMMWORD PTR [rsp+'+(544+i)+']',
      'movdqu XMMWORD PTR [r11+r10+'+(160+i)+'],xmm0');
  }
  a.push('inc QWORD PTR [ordinal]','cmp QWORD PTR [ordinal],'+inputs.length,'jb again',
    'mov ecx,-11','call GetStdHandle','mov rcx,rax','lea rdx,results','mov r8d,'+inputs.length*stride,
    'lea r9,[rsp+48]','mov QWORD PTR [rsp+32],0','call WriteFile','test eax,eax','je failed',
    'cmp DWORD PTR [rsp+48],'+inputs.length*stride,'jne failed','xor ecx,ecx','call ExitProcess',
    'failed:','mov ecx,111','call ExitProcess','start ENDP','END','');
  return a.join('\n');
}
module.exports={probe,inputs,mapInputs,wideProbe,blockProbe,digitProbe,combineProbe,scanProbe,textProbe,statisticsCaller};
