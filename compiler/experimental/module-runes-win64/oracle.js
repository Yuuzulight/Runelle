'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {assembly} = require('../reference');
const {lower} = require('../../scalar');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

// Reuse only the private scalar frames of the GNU assembly oracle.
// Calls to the next instruction reserve zero REL32 fields for COFF.
function oracle(cwd, inline) {
  const ir = lower(inline);
  const frames = assembly(ir).split('\nF0:\n');
  assert.equal(frames.length,2);
  const input = `.intel_syntax noprefix
.text
mov r12,rsp
mov r11d,10000
call F${ir.length-1}
cdqe
{disp32} jmp done
overflow: mov eax,2147483648
{disp32} jmp done
division: mov eax,2147483649
{disp32} jmp done
limit: mov eax,2147483650
{disp32} jmp done
done: mov rsp,r12
and rsp,-16
sub rsp,64
mov [rsp+40],rax
mov ecx,-11
call 1f
1: mov rcx,rax
lea rdx,[rsp+40]
mov r8d,8
lea r9,[rsp+48]
mov QWORD PTR [rsp+32],0
call 2f
2: xor ecx,ecx
test eax,eax
sete cl
call 3f
3: ud2
F0:
${frames[1]}`;
  const opts = {cwd, timeout:5000, env:{LC_ALL:'C'}};
  execFileSync('/usr/bin/as',['--64','-o','ref.o'],{...opts,input});
  execFileSync('/usr/bin/objcopy',['-O','binary','-j','.text','ref.o','ref.bin'],opts);
  return readFileSync(join(cwd,'ref.bin'));
}
module.exports = {oracle};
