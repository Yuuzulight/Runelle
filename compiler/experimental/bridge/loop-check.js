'use strict';
// Only this closed family reaches the existing ELF gate. No source or
// target is supplied by a caller. The private compiler emits data first.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const program=(budget,arg)=>'system limit '+budget+
  ' art f(a:Int)->Int{while a{bind x=a bind y=x}bind x=a return x}return f('+arg+')';

function frame(text) {
  assert(text.length<=256);
  const input=Buffer.alloc(264);
  input.write('LIV9');
  input.writeUInt32LE(text.length,4);
  input.write(text,8,'ascii');
  return input;
}

function edges(bytes) {
  assert.equal(bytes.length,102);
  assert.equal(bytes[12],0xe9);
  assert.equal(17+bytes.readInt32LE(13),73);
  assert.equal(bytes.readUInt16LE(26),0x840f);
  assert.equal(32+bytes.readInt32LE(28),61);
  assert.equal(bytes[56],0xe9);
  const delta=bytes.readInt32LE(57);
  assert(delta<0 && delta>=17-61);
  assert.equal(61+delta,21);
}

// Independent labels, exact stack slots, no relocations. Only the two
// model-checked integer literals are interpolated into this assembly.
function reference(dir,text) {
  const match=/^system limit ([0-9]+) art f\(a:Int\)->Int\{while a\{bind x=a bind y=x\}bind x=a return x\}return f\((-?\d+)\)$/.exec(text);
  assert(match);
  const budget=Number(match[1]),arg=Number(match[2]);
  assert(Number.isInteger(budget) && budget>=0 && budget<=256);
  assert(Number.isInteger(arg) && arg>=-2147483648 && arg<=2147483647);
  const asm=[
    '.intel_syntax noprefix','.text','mov r13d,'+budget,'mov r14d,512','{disp32} jmp root',
    'fn: push rbp','mov rbp,rsp','head: mov eax,[rbp+16]','test eax,eax','{disp32} je done',
    'dec r13d','jns body','mov ecx,6','call [r15+32]',
    'body: mov eax,[rbp+16]','push rax','mov eax,[rbp-8]','push rax','pop rcx','pop rcx',
    '{disp32} jmp head','done: mov eax,[rbp+16]','push rax','mov eax,[rbp-8]',
    'pop rcx','pop rbp','ret 8','root: mov eax,'+arg,'push rax','dec r14d','jns invoke',
    'mov ecx,5','call [r15+32]','invoke: call fn','inc r14d','ret','',
  ];
  const run=(cmd,args,input)=>execFileSync(cmd,args,{cwd:dir,env,input,timeout:2000});
  run('as',['--64','-o','ref.o'],asm.join('\n'));
  assert.match(run('readelf',['-r','ref.o']).toString(),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const full=fs.readFileSync(join(dir,'ref.bin'));
  edges(full);

  // One live declaration, one top-level argument, no stale cells.
  const report=Buffer.alloc(816);
  for (const [at,n] of [[0,262],[8,17],[16,1],[24,1],[28,4],[40,102],[44,1],[56,17],[60,78]])
    report.writeUInt32LE(n,at);
  report.set([3,1,0,41],48);
  let left=budget,iterations=0;
  const stack=[arg];
  while (arg!==0) {
    if (--left<0) break;
    assert(++iterations<=256);
    stack.push(stack[0]);
    stack.push(stack[1]);
    stack.length=1;
  }
  assert.equal(iterations,arg ? budget : 0);
  assert.deepEqual(stack,[arg]);
  const trap=left<0;
  return {loop:true,tree:true,wide:true,full,bytes:Buffer.concat([report,full]),
    status:trap ? 6 : 0,output:Buffer.alloc(trap ? 0 : 4),site:trap ? 46 : 0,depth:trap ? 40 : 0,
    loads:{budget,root:73,peak:48,refs:[[21,16],[46,16],[50,-8],[61,16],[65,-8]],
      cleanup:[[54,'pop rcx'],[55,'pop rcx'],[68,'pop rcx']],returns:[[70,1]],
      guards:[42,89],targets:[[26,'je',61],[56,'jmp',21],[93,'call',17]]}};
}

module.exports=function fixtures(compile,execute) {
  const dir=fs.mkdtempSync('/tmp/runelle-loop-');
  const rows=[],plans=[];
  const refuse=input=>rows.push({input,status:2,bytes:Buffer.alloc(0)});
  const validate=(bytes,_,i)=>{
    edges(bytes.subarray(816));
    assert.deepEqual(bytes,rows[i].bytes);
  };
  try {
    for (const budget of [0,1,2,255,256]) for (const arg of [0,1,-2147483648]) {
      const text=program(budget,arg);
      const plan=reference(dir,text);
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:plan.full});
      rows.push({input:frame(text),status:0,bytes:plan.bytes});
      plans.push(plan);
    }
    const base=program(1,1);
    const bad=['-1','+1','2147483648','1x',''].map(n=>program(n,1)).concat([
      base.replace('while a','while x'),base.replace('bind y=x','bind x=x'),
      base.replace('bind y=x','bind a=x'),base.replace('return x','return y'),
      base.replace('bind x=a','bind x=x'),base.replace('}bind x=a','bind x=a'),
      base.replace('while a','while'),base.replace('f(1)','f(2147483648)'),
    ]);
    const outside=[program(257,1),program(2147483647,1),base.replace('limit 1 ',''),
      base.replace('while a','while a{}while a'),base.replace('bind y=x','while a{}'),
      base.replace('while a','if a').replace('}bind x=a','}else{}bind x=a'),
      base.replace('while a{bind x=a bind y=x}','')];
    for (const text of [...bad,...outside]) {
      assert.throws(()=>reference(dir,text),assert.AssertionError);
      assert.equal(compile(Buffer.from(text)).status,bad.includes(text) ? 2 : 0,text);
      refuse(frame(text));
    }
    const input=frame(base);
    for (const n of [0,7,263]) refuse(input.subarray(0,n));
    refuse(Buffer.concat([input,Buffer.of(0)]));
    for (const [at,value] of [[0,0x3856494c],[4,0],[4,257],[260,1]]) {
      const copy=Buffer.from(input);
      copy.writeUInt32LE(value,at);
      refuse(copy);
    }
    const sample=plans[0].full;
    for (const [field,end] of [[13,17],[28,32],[57,61]]) {
      for (const target of [-1,0,16,17,20,22,32,56,57,60,62,102,1024]) {
        const copy=Buffer.from(sample);
        copy.writeInt32LE(target-end,field);
        assert.throws(()=>edges(copy),assert.AssertionError);
      }
      for (const delta of [-2147483648,2147483647]) {
        const copy=Buffer.from(sample);
        copy.writeInt32LE(delta,field);
        assert.throws(()=>edges(copy),assert.AssertionError);
      }
    }
    for (let i=0;i<sample.length;i++) {
      const copy=Buffer.from(rows[0].bytes);
      copy[816+i]^=1;
      assert.throws(()=>validate(copy,null,0),assert.AssertionError);
    }
    assert.equal(require('node:crypto').createHash('sha256').update(Buffer.concat(plans.map(p=>p.full))).digest('hex'),
      '5f685b15e76cfe29a41f2f87fcd962d38efa7318c54274c3abdf616593a334ac');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const failures=rows.length-plans.length;
  rows.push(...rows.slice(0,plans.length));
  return {rows,validate,failures,successes:2*plans.length,witness(i,record) {
    if (i>=plans.length) return;
    validate(record,null,i);
    execute(plans[i],record,b=>b.subarray(816));
    if (i===plans.length-1) console.log('Verified 5 loop exits and 10 tick exhaustions, 45 rejected targets and 102 excluded mutations');
  }};
};
