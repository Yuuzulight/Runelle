'use strict';

// Test-only independent encoding oracle. GNU as chooses the instruction
// encodings and resolves symbolic branches. No source strings enter assembly.
function assembly(ir,pair=false) {
  const out = [];
  const emit = (...instructions) => out.push(...instructions);
  emit('.intel_syntax noprefix','.text','push rbp','push r12','sub rsp,8',
    'mov r12,rsp','mov r11d,10000');
  if (pair) {
    const entry = ir.at(-1)[2][2];
    require('node:assert/strict').deepEqual(ir.at(-1),[[],'Int',['call','Int',ir.length-2,
      [['const','Int',0,[]],['const','Int',0,[]]]]]);
    require('node:assert/strict').deepEqual(ir[entry][0],['Int','Int']);
    emit('sub r11d,3','push rdi','push rsi','call F'+entry);
    ir = ir.slice(0,-1);
  } else emit('call F'+(ir.length-1));
  emit('cdqe',
    '{disp32} jmp done',
    'overflow: mov eax,2147483648','{disp32} jmp done',
    'division: mov eax,2147483649','{disp32} jmp done',
    'limit: mov eax,2147483650','{disp32} jmp done',
    'done: mov rsp,r12','add rsp,8','pop r12','pop rbp','ret');
  let serial = 0;
  function visit([op,,value,children],arity) {
    const id = serial++, next = 'N'+id, end = 'E'+id;
    emit('dec r11d','{disp32} js limit');
    if (op === 'const') return emit('mov eax,'+value);
    if (op === 'param') return emit('{disp32} mov eax,[rbp+'+((arity+1-value)*8)+']');
    if (op === 'if') {
      visit(children[0],arity);
      emit('test eax,eax','{disp32} je '+next);
      visit(children[1],arity);
      emit('{disp32} jmp '+end,next+':');
      visit(children[2],arity);
      return emit(end+':');
    }
    for (const child of children) {
      visit(child,arity);
      emit('push rax');
    }
    switch (op) {
      // Explicit imm32 form even when a shorter stack adjustment fits.
      case 'call': return emit('call F'+value,'.byte 0x48,0x81,0xc4','.long '+children.length*8);
      case 'repeat': {
        emit('cmp DWORD PTR [rsp+8],10000','{disp32} ja limit');
        const body = ir[value][2];
        if (body[0] === 'add' && body[3].every(x => x[0] === 'param')) {
          const indices = body[3].map(x => x[2]).join('');
          emit('pop rax','pop rdx','xor ecx,ecx');
          if (indices === '01' || indices === '10') {
            emit('lea r8d,[rdx+rdx*2]','cmp r11d,r8d','{disp32} jb '+next,
              'lea r9d,[rdx-1]','imul r9d,edx','shr r9d,1','add r9d,eax',
              '{disp32} jo '+next,'sub r11d,r8d','mov eax,r9d','{disp32} jmp '+end);
          }
          emit(next+':','cmp ecx,edx',
            '{disp32} je '+end,'sub r11d,3','{disp32} js limit');
          if (indices === '11') emit('mov eax,ecx');
          return emit(indices === '00' ? 'add eax,eax' : 'add eax,ecx',
            '{disp32} jo overflow','inc ecx','{disp32} jmp '+next,end+':');
        }
        return emit(
        'push 0',next+':','mov eax,[rsp]','cmp eax,[rsp+16]','{disp32} je '+end,
        'call F'+value,'mov [rsp+8],eax','inc DWORD PTR [rsp]','{disp32} jmp '+next,
        end+':','pop rcx','pop rax','pop rcx');
      }
      case 'not': return emit('pop rax','xor eax,1');
      case 'div': return emit('pop rcx','pop rax','test ecx,ecx','{disp32} je division',
        'cmp ecx,-1','{disp32} jne '+next,'cmp eax,-2147483648','{disp32} je overflow',
        next+':','cdq','idiv ecx');
      case 'lt': case 'eq': return emit('pop rcx','pop rax','cmp eax,ecx',
        op === 'lt' ? 'setl al' : 'sete al','movzx eax,al');
      case 'mul': case 'add': case 'sub': return emit('pop rcx','pop rax',
        (op === 'mul' ? 'imul' : op)+' eax,ecx','{disp32} jo overflow');
      default: throw new Error('Unknown operation');
    }
  }
  ir.forEach(([params,,body],i) => {
    emit('F'+i+':','push rbp','mov rbp,rsp');
    visit(body,params.length);
    emit('pop rbp','ret');
  });
  return out.join('\n')+'\n';
}

module.exports = { assembly };
