'use strict';
const {limits,symbol}=require('./offset');

// Inline one guarded call per record. Only the literal copies cross into C.
// The negative control deliberately misses the intermediate overflow at 86.
function caller(arch,{args,expected},negative) {
  const arm=arch==='arm64';
  const out=['.text','.globl _main','_main:'];
  if(arm) out.push('stp x29,x30,[sp,#-16]!','mov x29,sp');
  else out.push('.intel_syntax noprefix','push rbp','mov rbp,rsp');
  function finish() {
    out.push(arm?'ldp x29,x30,[sp],#16':'pop rbp','ret');
  }
  function load(reg,value) {
    out.push('movz x'+reg+',#'+(value&65535n));
    for(let i=1;i<4;i++) out.push('movk x'+reg+',#'+((value>>BigInt(i*16))&65535n)+',lsl #'+(i*16));
  }
  expected.forEach(({result,spent,calls},i)=>{
    const [base,count,stride]=args[Math.floor(i/limits.length)];
    const pair=(BigInt(count>>>0)<<32n)|BigInt(base>>>0);
    const status=result.fault?{Limit:3,Overflow:1}[result.fault]:0;
    const packed=negative && i===85?0n:(BigInt(result.value>>>0)<<32n)|BigInt(status);
    const fuel=limits[i%limits.length],label='Lrow'+i+'_';
    if(arm) {
      out.push('movz w2,#'+fuel,'cmp w2,#5','b.lo '+label+'limit');
      load(0,pair);
      load(1,BigInt(stride>>>0));
      out.push('bl _'+symbol,'movz w2,#5','movz w3,#1','b '+label+'check',
        label+'limit:','movz x0,#3','movz w3,#0',label+'check:');
      load(4,packed);
      out.push('cmp x0,x4','b.ne '+label+'fail','cmp w2,#'+spent,'b.ne '+label+'fail',
        'cmp w3,#'+calls,'b.eq '+label+'next',label+'fail:','movz w0,#'+(i+1));
    } else {
      out.push('mov edx,'+fuel,'cmp edx,5','jb '+label+'limit',
        'movabs rdi,0x'+pair.toString(16),'mov esi,'+stride,'call _'+symbol,
        'mov edx,5','mov ecx,1','jmp '+label+'check',label+'limit:',
        'mov eax,3','xor ecx,ecx',label+'check:',
        'movabs r8,0x'+packed.toString(16),'cmp rax,r8','jne '+label+'fail',
        'cmp edx,'+spent,'jne '+label+'fail','cmp ecx,'+calls,'je '+label+'next',
        label+'fail:','mov eax,'+(i+1));
    }
    finish();
    out.push(label+'next:');
  });
  out.push(arm?'movz w0,#0':'xor eax,eax');
  finish();
  return out.join('\n')+'\n';
}
module.exports=caller;
