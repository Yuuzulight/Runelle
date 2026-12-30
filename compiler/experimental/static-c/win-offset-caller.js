'use strict';
const {limits,symbol}=require('./offset');

// Win64 passes a 12-byte struct through an aligned caller-owned copy.
// No address can be supplied from Runelle. The leaf returns a packed RAX.
module.exports=function caller({args,expected},negative) {
  const out=['.intel_syntax noprefix','.text','.globl start'];
  function begin(name,n) {
    out.push('.seh_proc '+name,name+':','sub rsp,'+n,'.seh_stackalloc '+n,'.seh_endprologue');
  }
  function end(n) {
    out.push('add rsp,'+n,'ret','.seh_endproc');
  }
  begin('start',40);
  expected.forEach(({result,spent,calls},i)=>{
    const status=result.fault?{Limit:3,Overflow:1}[result.fault]:0;
    // The negative control expects success at the first product overflow
    // cancelled by the base. The program must report record 86.
    const packed=negative && i===85?0n:(BigInt(result.value>>>0)<<32n)|BigInt(status);
    out.push('mov ecx,'+limits[i%limits.length],'call case'+Math.floor(i/limits.length),
      'movabs r10,0x'+packed.toString(16),'mov r9d,'+(i+1),
      'cmp rax,r10','jne mismatch','cmp edx,'+spent,'jne mismatch',
      'cmp r8d,'+calls,'jne mismatch');
  });
  out.push('xor r9d,r9d','mismatch: mov eax,r9d');
  end(40);
  args.forEach((row,i)=>{
    begin('case'+i,56);
    out.push('cmp ecx,5','jb limit'+i);
    row.forEach((n,j)=>out.push('mov DWORD PTR [rsp+'+(32+4*j)+'],'+n));
    out.push('lea rcx,[rsp+32]','call '+symbol,'mov edx,5','mov r8d,1','jmp done'+i,
      'limit'+i+':','mov eax,3','mov edx,ecx','xor r8d,r8d',
      'done'+i+':','pxor xmm0,xmm0','movdqa [rsp+32],xmm0');
    end(56);
  });
  return out.join('\n')+'\n';
};
