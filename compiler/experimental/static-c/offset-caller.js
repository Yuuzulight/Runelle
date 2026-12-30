'use strict';
const driver=require('./driver');
const {symbol,limits}=require('./offset');

// Only literal operands. Both checked operations run after the fifth visit.
module.exports=function caller(args) {
  const out=driver(args,limits);
  args.forEach(([base,count,stride],i)=>{
    const pair=(BigInt(count>>>0)<<32n)|BigInt(base>>>0);
    out.push('.Lcase'+i+':','cmp edi,5','jb .Llimit','sub rsp,8',
      'movabs rdi,0x'+pair.toString(16),'mov esi,'+stride,'call '+symbol,
      'add rsp,8','mov edx,5','mov ecx,1','ret');
  });
  out.push('.Llimit:','mov edx,edi','mov eax,3','xor ecx,ecx','ret',
    '.section .note.GNU-stack,"",@progbits');
  return out.join('\n')+'\n';
};
