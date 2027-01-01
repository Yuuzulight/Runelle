'use strict';
// Exercise the direct compiler and Khronos validator, independently of ICD availability.
const {spawnSync,execFileSync}=require('node:child_process');
const {join}=require('node:path');
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
assert.equal(process.argv.length,3,'Usage: node check-flow.js /path/to/direct-compiler');
function compile(input,ok) {
  const r=spawnSync(process.argv[2],['--target','spirv'],{input});
  if (r.error) throw r.error;
  assert.equal(r.status,ok?0:2,input.toString());
  if (!ok) return assert.equal(r.stdout.length,0);
  execFileSync('spirv-val',['--target-env','vulkan1.0','-'],{input:r.stdout});
  return r.stdout;
}
const loop=readFileSync(join(__dirname,'loop.runelle'));
const bytes=compile(loop,true);
assert.deepEqual(bytes,compile(loop,true));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '4c52d1dfdb304677ee6ba42388ba38a4b88eeb6fb17b4a763450e380522dce7b');
const source=s=>'export fn f(a:i64,b:i64)->i64 { let mut t=0 '+s+' return t }';
for (const stmt of [
  'if a > b { return b }',
  'while a > b { if a > 1 { break } }','while a > b { if a > 1 { continue } }',
  'while t < b { if a > 1 { break } else { continue } }',
  'while t < b { if a > t { if a > b { break } t=t+1 } }',
  'while t < b { t=t+1 if t < b { geis t < 2 continue } if t == b { break } }',
  'while t < b { if t > a { return t } t = t + 1 }',
  'if a > b { t = b }',
  'if a > b { t = b } else if a < b { t = a } else { t = b }',
  'while a > b { t = b }',
  'while t < 10 { let mut i = 0 while i < a { t = t + 1 i = i + 1 } }',
  'while a > t { if a > b { t = t + 1 } }',
  'while t < b { geis a > t t = t + 1 }',
  'while t < b { if a < b { t = a } else { t = t + 1 } }',
  'if a < b { t = 4 } else { t = 5 }',
  'while a > t { if b > t { t = t + 1 } else { t = t + 2 } }'
]) compile(source(stmt),true);
for (const stmt of [
  'while a > b { break }','while a > b { continue }',
  'while a > b { if a > 1 { break t = a } }','while a > b { if a > 1 { continue t = a } }',
  'while a > b { return b }','if a > b && t < a { t = b }'
]) compile(source(stmt),false);
console.log('Vulkan 1.0 validation passed for the pinned loop and sixteen flow cases. Six unsupported shapes refused.');
for (const op of ['+','-','*','&','|','^']) {
  const leaf='fn pair(x:i64,y:i64)->i64 { return x '+op+' y } ';
  const body=source('while t < 2 { t=pair(t,ptr_get64(0u64,t,2)) if t < 0 { break } }');
  compile(leaf+body,true);
  compile(body+leaf,false);
}
for (const n of [1,16,17]) {
  const args=Array.from({length:n},(_,i)=>'x'+i+':i64').join(',');
  compile('export fn at('+args+')->i64 { return ptr_get64(0u64,x0,'+n+') }',n<=16);
}
console.log('Validated six row helper loops and row arity limits. Forward calls refused.');
const norm=readFileSync(join(__dirname,'../ptx-kit/tensor.runelle'));
assert.deepEqual(compile(norm,true),compile(norm,true));
for (const op of ['+','-','*','/','%','&','|','^']) {
  // A branch may bypass a faulting helper. Nested calls must expand at
  // the call site, not be speculated into the preceding block.
  const pair='fn pair(a:i64,b:i64)->i64 { return a '+op+' b } ';
  const h='fn step(a:i64,b:i64,c:i64)->i64 { return pair(a,b)+c } ';
  const f='export fn k(a:i64,b:i64,c:i64)->i64 { if c<0 { return a } else { return step(a,b,c) } }';
  compile(pair+h+f,true);
}
console.log('Validated the squared norm and eight conditional typed calls.');
// Last legal word at every entry width. Invalid lengths are dynamic
// faults. The literal displacement itself must fit before emission.
for (let n=1;n<=16;n++) {
  const args=Array.from({length:n},(_,i)=>'x'+i+':i64').join(',');
  const read=off=>'export fn edge('+args+')->i64 { return ptr_get64('+off+'u64,x0,x'+(n-1)+') }';
  compile(read(8*(n-1)),true);
  compile(read(8*n),false);
}
console.log('Validated final word and one-past-row refusal for all 16 arities.');
