'use strict';

// Version 4 test oracles only. The assembler sees numeric immediates,
// checked frame indices and fixed instruction strings, never source text.
const assert = require('node:assert/strict');
const { assembly } = require('../reference');
const { compile } = require('../linux-x64');
const { inspect } = require('./scope');

function reference(source) {
  const {tree:prefix,frames,root,measure,loop,statements} = inspect(source,true);
  const wrapper = assembly([[[],'Int',['const','Int',0,[]]]]).split('F0:')[0];
  const lines = [wrapper.replace('call F0','call F'+frames.length)];
  let serial = 0;
  function visit({tag,value,args,yes,no},arity) {
    lines.push('dec r11d','{disp32} js limit');
    if (tag === 0) return lines.push('mov eax,'+value);
    if (tag === 5) return lines.push('{disp32} mov eax,[rbp+'+8*(arity+1-value)+']');
    if (tag === 9) return lines.push('mov eax,[rbp-'+8*(value+1)+']');
    for (const arg of args) {
      visit(arg,arity);
      lines.push('push rax');
    }
    if (tag === 11 || tag === 12) {
      const id = serial++;
      lines.push('pop rcx','pop rax','cmp eax,ecx',tag === 11 ? 'setl al' : 'sete al',
        'movzx eax,al','test eax,eax','{disp32} je alt'+id);
      if (!yes.length) lines.push('nop');
      for (const statement of yes) visit(statement,arity);
      lines.push('{disp32} jmp join'+id,'alt'+id+':');
      if (!no.length) lines.push('nop');
      for (const statement of no) visit(statement,arity);
      lines.push('join'+id+':');
      return;
    }
    if (tag === 10) {
      lines.push('cmp DWORD PTR [rsp+8],10000','{disp32} ja limit','push 0',
        'again: mov eax,[rsp]','cmp eax,[rsp+16]','{disp32} je finished',
        'call F'+value,'mov [rsp+8],eax','inc DWORD PTR [rsp]',
        '{disp32} jmp again','finished: pop rcx','pop rax','pop rcx');
      return;
    }
    if (tag === 4) {
      lines.push('call F'+value,'.byte 0x48,0x81,0xc4','.long '+8*args.length);
      return;
    }
    assert([1,2,3].includes(tag));
    lines.push('pop rcx','pop rax',['','add','sub','imul'][tag]+' eax,ecx','{disp32} jo overflow');
  }
  [...frames,{params:[],inits:[],result:root}].forEach(({params,inits,result},id) => {
    lines.push('F'+id+':','push rbp','mov rbp,rsp');
    for (const init of inits) {
      visit(init,params.length);
      lines.push('push rax');
    }
    visit(result,params.length);
    lines.push(inits.length ? 'leave' : 'pop rbp','ret');
  });
  return {prefix,measure,loop,statements,asm:lines.join('\n')+'\n'};
}

// The existing ELF writer establishes all constant metadata. Only sizes
// and the wrapper's call displacement vary across closed Int objects.
function envelope(body,start) {
  const head = compile('program return 0','linux-x64').object.subarray(0,549);
  head.writeBigUInt64LE(BigInt(body.length+69),160);
  head.writeBigUInt64LE(BigInt(body.length+69),424);
  head.writeInt32LE(48+start,497);
  return Buffer.concat([head,body]);
}

module.exports = {reference,envelope};
