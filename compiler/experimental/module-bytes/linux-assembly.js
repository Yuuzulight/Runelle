'use strict';

// Independent GNU `as` symbolic assembly generator derived straight from
// validated Typed Bytes IR v1 (never reads the slot planner).
const assert = require('node:assert/strict');
const { validateBytesModule } = require('../../../ir/validator');
const { MAX_FUEL, MAX_REPEAT } = require('../../../ir/schema');
const { SYMBOL_NAME, frameSizeFor } = require('./linux-x64');

function assembly(mod) {
  validateBytesModule(mod);
  assert.equal(mod.entry, mod.functions.length - 1);
  const lines = [
    '.intel_syntax noprefix',
    '.text',
    '.global ' + SYMBOL_NAME,
    '.type ' + SYMBOL_NAME + ',@function',
    SYMBOL_NAME + ':',
    'push rbp',
    'mov rbp,rsp',
    'sub rsp,16',
    'mov QWORD PTR [rbp-8],r13',
    'mov r13,rsi',
    'cmp edi,' + MAX_FUEL,
    '{disp32} ja outer_limit',
    'call F' + mod.entry,
    '{disp32} jc outer_done',
    'cdqe',
    '{disp32} jmp outer_done',
    'outer_limit:',
    'xor edi,edi',
    'mov eax,2147483650',
    'outer_done:',
    'mov edx,edi',
    'mov r13,QWORD PTR [rbp-8]',
    'leave',
    'ret',
    'overflow: mov eax,2147483648',
    '{disp32} jmp fault_done',
    'division: mov eax,2147483649',
    '{disp32} jmp fault_done',
    'bounds: mov eax,2147483651',
    '{disp32} jmp fault_done',
    'limit: xor edi,edi',
    'badCount: mov eax,2147483650',
    'fault_done:',
    'stc',
    'leave',
    'ret',
  ];
  const emit = (...ops) => lines.push(...ops);
  const offsets = new Map();
  let seq = 0;

  function addr(name) {
    const offset = offsets.get(name);
    assert(offset >= 4 && offset <= 1024);
    return 'DWORD PTR [rbp-' + offset + ']';
  }

  function countSlots(block) {
    let n = 0;
    for (const v of block.instructions) {
      if (v.op === 'charge') continue;
      if (v.op === 'if') { n += countSlots(v.then) + countSlots(v.else); }
      n += 1;
    }
    return n;
  }

  function visit(block) {
    for (const v of block.instructions) {
      const n = ++seq;
      if (v.cost) emit('sub edi,' + v.cost, '{disp32} jb limit');
      if (v.op === 'charge') continue;
      if (v.op === 'const') emit('mov eax,' + v.value);
      else if (v.op === 'input') emit('mov eax,0');
      else if (v.op === 'length') emit('mov eax,DWORD PTR [r13+4]');
      else if (v.op === 'byte') {
        emit(
          'mov eax,' + addr(v.index),
          'test eax,eax',
          '{disp32} js bounds',
          'cmp eax,DWORD PTR [r13+4]',
          '{disp32} jge bounds',
          'movzx eax,BYTE PTR [r13+rax+8]'
        );
      } else if (v.op === 'param') emit('mov eax,DWORD PTR [rbp+' + (16 + 8 * v.index) + ']');
      else if (v.op === 'repeat') {
        emit(
          'mov ecx,' + addr(v.count),
          'cmp ecx,' + MAX_REPEAT,
          '{disp32} ja badCount',
          'mov eax,' + addr(v.seed),
          'push 0',
          'push rax',
          'iterate' + n + ':',
          'mov ecx,' + addr(v.count),
          'cmp DWORD PTR [rsp+8],ecx',
          '{disp32} jae finish' + n,
          'call F' + v.callee,
          '{disp32} jc fault_done',
          'mov DWORD PTR [rsp],eax',
          'inc DWORD PTR [rsp+8]',
          '{disp32} jmp iterate' + n,
          'finish' + n + ':',
          'pop rax',
          'add rsp,8'
        );
      } else if (v.op === 'call') {
        const words = Math.ceil(v.args.length / 2) * 2;
        if (words > v.args.length) emit('push 0');
        for (const name of [...v.args].reverse()) emit('mov eax,' + addr(name), 'push rax');
        emit('call F' + v.callee, '{disp32} jc fault_done');
        if (words) emit('add rsp,' + 8 * words);
      } else if (v.op === 'copy') emit('mov eax,' + addr(v.src));
      else if (v.op === 'not') emit('mov eax,' + addr(v.operand), 'xor eax,1');
      else if (v.op === 'if') {
        emit('mov eax,' + addr(v.cond), 'test eax,eax', '{disp32} je false' + n);
        visit(v.then);
        emit('{disp32} jmp join' + n, 'false' + n + ':');
        visit(v.else);
        emit('join' + n + ':');
      } else {
        emit('mov eax,' + addr(v.lhs), 'mov ecx,' + addr(v.rhs));
        switch (v.op) {
          case 'eq': case 'lt':
            emit('cmp eax,ecx', v.op === 'eq' ? 'sete al' : 'setl al', 'movzx eax,al');
            break;
          case 'div':
            emit(
              'test ecx,ecx', '{disp32} je division',
              'cmp ecx,-1', '{disp32} jne ok' + n,
              'cmp eax,-2147483648', '{disp32} je overflow',
              'ok' + n + ':', 'cdq', 'idiv ecx'
            );
            break;
          case 'add': case 'sub': case 'mul':
            emit((v.op === 'mul' ? 'imul' : v.op) + ' eax,ecx', '{disp32} jo overflow');
            break;
          default: assert.fail('Unsupported bytes oracle op: ' + v.op);
        }
      }
      assert(!offsets.has(v.id));
      offsets.set(v.id, 4 * (offsets.size + 1));
      emit('mov ' + addr(v.id) + ',eax');
    }
    emit('mov eax,' + addr(block.terminator.value));
  }

  for (let i = 0; i < mod.functions.length; i++) {
    offsets.clear();
    const fsize = frameSizeFor(countSlots(mod.functions[i].body));
    emit('F' + i + ':', 'push rbp', 'mov rbp,rsp', 'sub rsp,' + fsize);
    visit(mod.functions[i].body);
    emit('clc', 'leave', 'ret');
  }
  emit('.size ' + SYMBOL_NAME + ',.-' + SYMBOL_NAME, '.section .note.GNU-stack,"",@progbits');
  return lines.join('\n') + '\n';
}

module.exports = { assembly };
