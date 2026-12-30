'use strict';
const assert=require('node:assert/strict');
const {validateModule}=require('../../../ir/validator');

// Independent of the slot planner. Derive frame positions from definition
// order in the validated IR. No IR identifiers enter the assembly source.
function assembly(mod,allowRepeat,expectedMulti) {
  validateModule(mod);
  assert.equal(mod.entry,mod.functions.length-1);
  const multi = mod.entry>0;
  if (expectedMulti!==undefined) assert.equal(multi,expectedMulti);
  const lines = ['.intel_syntax noprefix','.text','.global runelle_slots',
    '.type runelle_slots,@function','runelle_slots:','push rbp','mov rbp,rsp',
    'sub rsp,128','cmp edi,10000','{disp32} ja exhausted'];
  const emit = (...ops) => lines.push(...ops);
  const offsets = new Map();
  let seq = 0;
  function addr(name) {
    const offset=offsets.get(name);
    assert(offset>=4 && offset<=128);
    return 'DWORD PTR [rbp-'+offset+']';
  }
  function visit(block) {
    for (const v of block.instructions) {
      const n = ++seq;
      if (v.cost) emit('sub edi,'+v.cost,'{disp32} jb exhausted');
      if (v.op==='charge') continue;
      if (v.op==='const') emit('mov eax,'+v.value);
      else if (v.op==='param') emit('mov eax,DWORD PTR [rbp+'+(16+8*v.index)+']');
      else if (v.op==='repeat') {
        assert(allowRepeat);
        emit('mov ecx,'+addr(v.count),'cmp ecx,10000','{disp32} ja invalid_count',
          'mov eax,'+addr(v.seed),'push 0','push rax','iterate'+n+':',
          'mov ecx,'+addr(v.count),'cmp DWORD PTR [rsp+8],ecx','{disp32} jae finish'+n,
          'call F'+v.callee,'{disp32} jc done','mov DWORD PTR [rsp],eax',
          'inc DWORD PTR [rsp+8]','{disp32} jmp iterate'+n,'finish'+n+':','pop rax','add rsp,8');
      } else if (v.op==='call') {
        const words = Math.ceil(v.args.length/2)*2;
        if (words>v.args.length) emit('push 0');
        for (const name of [...v.args].reverse()) emit('mov eax,'+addr(name),'push rax');
        emit('call F'+v.callee,'{disp32} jc done');
        if (words) emit('add rsp,'+8*words);
      } else if (v.op==='copy') emit('mov eax,'+addr(v.src));
      else if (v.op==='not') emit('mov eax,'+addr(v.operand),'xor eax,1');
      else if (v.op==='if') {
        emit('mov eax,'+addr(v.cond),'test eax,eax','{disp32} je false'+n);
        visit(v.then);
        emit('{disp32} jmp join'+n,'false'+n+':');
        visit(v.else);
        emit('join'+n+':');
      } else {
        emit('mov eax,'+addr(v.lhs),'mov ecx,'+addr(v.rhs));
        switch(v.op) {
          case 'eq': case 'lt':
            emit('cmp eax,ecx',v.op==='eq'?'sete al':'setl al','movzx eax,al');
            break;
          case 'div':
            emit('test ecx,ecx','{disp32} je division','cmp ecx,-1','{disp32} jne ok'+n,
              'cmp eax,-2147483648','{disp32} je overflow','ok'+n+':','cdq','idiv ecx');
            break;
          case 'add': case 'sub': case 'mul':
            emit((v.op==='mul'?'imul':v.op)+' eax,ecx','{disp32} jo overflow');
            break;
          default: assert.fail('Unsupported slot oracle');
        }
      }
      assert(!offsets.has(v.id));
      offsets.set(v.id,4*(offsets.size+1));
      emit('mov '+addr(v.id)+',eax');
    }
    emit('mov eax,'+addr(block.terminator.value));
  }
  visit(mod.functions[mod.entry].body);
  emit('cdqe','{disp32} jmp done','overflow: mov eax,2147483648','{disp32} jmp done',
    'division: mov eax,2147483649','{disp32} jmp done','exhausted: xor edi,edi',
    'invalid_count: mov eax,2147483650','done:',...(multi ? ['stc'] : []),'mov edx,edi','leave','ret');
  for (let i=0; i<mod.entry; ++i) {
    offsets.clear();
    emit('F'+i+':','push rbp','mov rbp,rsp','sub rsp,128');
    visit(mod.functions[i].body);
    emit('clc','leave','ret');
  }
  emit('.size runelle_slots,.-runelle_slots','.section .note.GNU-stack,"",@progbits');
  return lines.join('\n')+'\n';
}
module.exports={assembly};
