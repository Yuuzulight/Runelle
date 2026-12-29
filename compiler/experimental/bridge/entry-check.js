'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');

// Only the independent assembler's object enters ld. Its entry is a
// bootstrap routine with a private return stack, never a process entry.
function inspect(cwd,full,target) {
  function run(tool,...args) {
    return execFileSync(tool,args,{cwd,timeout:2000,maxBuffer:65536,
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}}).toString();
  }
  run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-e','0x401000',
    '-o','reference.elf','fixture.o');
  fs.chmodSync(join(cwd,'reference.elf'),0o600);
  const elf=fs.readFileSync(join(cwd,'reference.elf'));
  assert.match(run('readelf','-r','reference.elf'),/no relocations/);
  const headers=run('readelf','-lW','reference.elf');
  assert.match(headers,/Entry point 0x401000/);
  assert.match(headers,/GNU_STACK.* RW /);
  const loads=headers.split('\n').filter(line=>/^  LOAD /.test(line));
  assert.equal(loads.length,2);
  assert.match(loads[0],/ R +0x1000$/);
  const size='0x'+full.length.toString(16).padStart(6,'0');
  assert.deepEqual(loads[1].trim().split(/\s+/),['LOAD','0x001000','0x0000000000401000',
    '0x0000000000401000',size,size,'R','E','0x1000']);
  assert.deepEqual(elf.subarray(4096,4096+full.length),full);
  const listing=run('objdump','-d','-Mintel','--no-show-raw-insn','reference.elf');
  const ops=new Map();
  for (const [,address,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
    ops.set(parseInt(address,16)-0x401000,op.trim().replace(/\s+/g,' '));
  assert.equal(ops.get(0),'mov r14d,0x200');
  assert.equal(ops.get(11),'push rbp');
  assert.equal(ops.get(19),'ret 0x10');
  assert.equal(ops.get(22),'push rbp');
  assert.equal(ops.get(target-3),'ret 0x8');
  assert.equal(ops.get(target),'mov eax,0x0');
  assert.equal(ops.get(target+5),'ret');
  let traps=0;
  for (const [pc,op] of ops) {
    assert(!/syscall|\(bad\)|\(null\)/.test(op));
    if (!/^(?:j|call)/.test(op)) continue;
    if (op==='call QWORD PTR [r15+0x20]') { traps++; continue; }
    const m=/^(jmp|call|jno|jns) ([0-9a-f]+) /.exec(op);
    assert(m,op);
    const dest=parseInt(m[2],16)-0x401000;
    assert(ops.has(dest));
    if (pc===6) assert.deepEqual([m[1],dest],['jmp',target]);
    else if (pc===target-13) assert.deepEqual([m[1],dest],['call',11]);
    else {
      assert.equal(m[1],pc===target-24 ? 'jns' : 'jno');
      assert.equal(dest,pc+11);
      assert.equal(ops.get(dest-4),'call QWORD PTR [r15+0x20]');
    }
  }
  assert.equal(traps,1+(target-65)/22);
}

function image(cwd,text,full,decl) {
  const target=full.length-6;
  inspect(cwd,full,target);
  const record=Buffer.alloc(211);
  record.set(full);
  decl.copy(record,115,98);
  // Four stores at PC 7..10 after scan has fetched the terminal digit.
  [target,target-11,4,text.lastIndexOf('0')+1].forEach((v,i)=>record.writeInt32LE(v,195+4*i));
  return record;
}

function validate(record,base,checkDecl) {
  assert.equal(record.length,211);
  assert.equal(record.subarray(0,7).toString('hex'),'41be00020000e9');
  const target=11+record.readInt32LE(7);
  assert([65,87,109].includes(target));
  assert.equal(record.readInt32LE(195),target);
  assert.equal(record.readInt32LE(199),target-11);
  assert.equal(record.readInt32LE(203),4);
  assert.equal(record.readInt32LE(191)+4,target);
  assert(record.readInt32LE(207)>record.readInt32LE(151) && record.readInt32LE(207)<=8193);
  assert.equal(record.subarray(target,target+6).toString('hex'),'b800000000c3');
  assert(record.subarray(target+6,115).every(v=>v===0));
  const decl=Buffer.alloc(178);
  record.copy(decl,0,11,target);
  record.copy(decl,98,115,195);
  checkDecl(decl,base);
}

function corrupt(rows,verify) {
  for (const row of rows) verify(row.bytes,row.input[0]);
  for (const [at,v] of [[0,0],[2,0],[6,0],[7,-11],[7,0],[7,11],[7,53],[7,55],
    [7,2147483647],[7,-2147483648],[7,76],[17,0],[30,0],[52,0],[65,0],[66,1],[70,0],
    [76,1],[191,0],[195,87],[199,53],[203,3],[203,5],[207,0],[207,8194]]) {
    const copy=Buffer.from(rows[0].bytes);
    copy.writeInt32LE(v,at);
    assert.throws(()=>verify(copy,0),assert.AssertionError);
  }
}

function boundaries(sample,frame,reject) {
  // With no trailing whitespace the terminal read precedes even MOV.
  // With one space it occurs after the MOV and before the final RET.
  for (const [suffix,cap,status] of [['',108,2],['',109,3],[' ',109,2],
    [' ',113,2],[' ',114,3],[' ',115,3]]) reject(frame(sample+suffix,0,cap,true),status);
  for (const cap of [65,70]) reject(frame(sample.replace('add(x,1),add(y,-2)','x,y'),0,cap));
  for (const cap of [87,92]) reject(frame(sample.replace('add(y,-2)','y'),0,cap));
}

module.exports=(compile,interpret)=>require('./decl-check')(compile,interpret,
  {image,validate,corrupt,boundaries});
