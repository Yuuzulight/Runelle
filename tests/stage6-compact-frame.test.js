'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { bootstrapHostRc6 } = require('../tools/ci/package-stage6-release');

const source = `
module frame
extern fn check_stack() -> i64
export fn nested(a:i64,b:i64,c:i64,d:i64,e:i64,f:i64,g:i64,h:i64)->i64 {
  let x = check_stack()
  if a == 0i64 { return x }
  return x+a+b+c+d+e+f+g+h
}
`;

// Six saves and an extra word align the caller. Check both exits, the
// two stack arguments, the alignment at the nested call and all six
// SysV nonvolatile integer registers from an independent assembly caller.
const regs = ['rbp', 'rbx', 'r12', 'r13', 'r14', 'r15'];
const caller = `
.text
.globl check_stack
check_stack:
  mov %rsp, %rax
  and $15, %rax
  ret
.globl main
main:
  ${regs.map(r => 'push %' + r).join('\n')}
  sub $8, %rsp
  ${regs.map((r,i) => 'mov $' + (100+i) + ', %' + r).join('\n')}
  ${[0,1].map(first => `
  push $8
  push $7
  mov $6, %r9
  mov $5, %r8
  mov $4, %rcx
  mov $3, %rdx
  mov $2, %rsi
  mov $${first}, %rdi
  call nested
  add $16, %rsp
  cmp $${first ? 44 : 8}, %rax
  jne fail
  ${regs.map((r,i) => 'cmp $' + (100+i) + ', %' + r + '\n jne fail').join('\n')}
  `).join('\n')}
  xor %eax, %eax
  jmp done
fail:
  mov $1, %eax
done:
  add $8, %rsp
  ${[...regs].reverse().map(r => 'pop %' + r).join('\n')}
  ret
.section .note.GNU-stack,"",@progbits
`;

test('Stage 6 compact SysV saves preserve stack arguments and nonvolatile registers', {
  skip: process.platform !== 'linux' || process.arch !== 'x64', timeout: 180000
}, () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'rc6-frames-'));
  try {
    const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
    const rc6 = bootstrapHostRc6(cwd, env, env);
    const opts = { cwd, env, timeout: 15000, encoding: 'utf8' };
    fs.writeFileSync(path.join(cwd, 'frame.runelle'), source);
    fs.writeFileSync(path.join(cwd, 'caller.s'), caller);
    execFileSync(rc6, ['frame.runelle', '--lib', '-o', 'frame.o'], opts);
    execFileSync('cc', ['caller.s', 'frame.o', '-Wl,-z,noexecstack', '-o', 'probe'], opts);
    execFileSync('./probe', [], opts);
    const asm = execFileSync('objdump', ['-d', '--disassemble=nested', 'frame.o'], opts);
    assert.deepEqual([...asm.matchAll(/push\s+%(\w+)/g)].map(x => x[1]), regs);
    assert.equal((asm.match(/\bleave\b/g) || []).length, 2);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
