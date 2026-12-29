'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync,spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {decode} = require('./hosted');
const stack = require('./stack-check');
const env = {PATH:'/usr/bin:/bin',LC_ALL:'C'};
function pin(data,hash) {
  assert.equal(createHash('sha256').update(data).digest('hex'),hash);
  return data;
}
function tool(cwd,cmd,args,input) {
  return execFileSync(cmd,args,{cwd,env,input,timeout:3000,maxBuffer:1048576}).toString();
}

// Assemble from the original source tree. GNU as derives all displacements
// from labels, independently of the pass's fixed service-site schedule.
function oracle(source,bind=false) {
  const end = bind ? 7685 : 6975;
  const cwd = fs.mkdtempSync('/tmp/runelle-direct-');
  try {
    const original = stack.assembly(source,bind ? 'bind' : true);
    const input = original.slice(0,original.indexOf('.macro trap'))+String.raw`
.macro trap status
    push \status
    pop rcx
    nop
    {disp32} jmp .Lbase+${end+32}
.endm
.macro service slot,cell=0
    call .Lbase+${end}+\slot
    nop
    nop
    nop
.endm
.Lbase:
`+original.slice(original.indexOf('.macro invoke'),original.indexOf('.macro service'))+
      original.slice(original.indexOf('.macro store'));
    tool(cwd,'as',['--64','-o','ref.o'],input);
    assert.match(tool(cwd,'readelf',['-r','ref.o']),/no relocations/);
    tool(cwd,'objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    return fs.readFileSync(join(cwd,'ref.bin'));
  } finally { fs.rmSync(cwd,{force:true,recursive:true}); }
}

function prepare(mixed,compilerBytes) {
  const source = pin(fs.readFileSync(join(__dirname,'mixed-lower.runelle')),
    '01149000586acbab3ee68c74ff00399f9f9c347db155de9297493d46c676fe9c');
  const pass = decode(compilerBytes,true)(source);
  assert.equal(pass.status,0);
  pin(pass.bytes,'8979aee414a0deaf621702f76c77eeebb1f7c86dc7bbaeed703320ac31f4a57e');
  stack.checkAssembly(source,pass.bytes,null,true);
  const direct = decode(pass.bytes,true)(mixed.bytes);
  assert.equal(direct.status,0);
  pin(direct.bytes,'0373d3d6b988dd8c5f81d1d7f6bc673bc5826d002fafe7ed553d3e5745deeb4a');
  assert.deepEqual(direct.bytes,oracle(mixed.source));
  return {source,pass:pass.bytes,direct:direct.bytes};
}

function verify(dir,special,mixed,bind=false) {
  const end = bind ? 7685 : 6975;
  const read = name=>fs.readFileSync(join(dir,name));
  for (const stage of ['stage2','stage3']) {
    assert.deepEqual(read('special.'+stage),special.pass);
    assert.deepEqual(read('direct.'+stage),special.direct);
  }
  const text = pin(read('direct.text'),bind ? '046b90eddadaa28c546adc1b742a5cb71234277e2c6a4667ad4dacafeaa011ec' : 'f8b09ed5d902a7ffa14eecccf5e951322dbafbee99ff4d65bb57e87cf98db063');
  assert.deepEqual(text.subarray(0,end),special.direct);
  assert.deepEqual(read('direct.object'),text);
  for (const name of ['direct.o','direct'])
    assert.match(tool(dir,'readelf',['-r',name]),/no relocations/);
  const elf = read('direct');
  const segments = tool(dir,'readelf',['-lW','direct']);
  assert.match(segments,bind ? /Entry point 0x4030f5/ : /Entry point 0x402da8/);
  assert.match(segments,/GNU_STACK.* RW /);
  const loads = segments.split('\n').filter(line=>/^  LOAD /.test(line));
  assert.equal(loads.length,2);
  assert.match(loads[0],/ R +0x1000$/);
  assert.match(loads[1],bind ? /0x001000 +0x0+401000 +0x0+401000 +0x0022a4 +0x0022a4 R E +0x1000$/ : /0x001000 +0x0+401000 +0x0+401000 +0x001f46 +0x001f46 R E +0x1000$/);
  assert.deepEqual(elf.subarray(4096,4096+text.length),text);
  const listing = tool(dir,'objdump',['-d','-Mintel','--no-show-raw-insn','direct']);
  const ops = new Map();
  for (const [,addr,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
    ops.set(parseInt(addr,16)-0x401000,op.trim().replace(/\s+/g,' '));
  const calls = [], syscalls = [];
  let depth = 0, arithmetic = 0;
  assert.equal(text.subarray(0,6).toString('hex'),'41be00020000');
  for (const [pc,op] of ops) {
    assert(!/\(bad\)|\(null\)/.test(op));
    if (pc<end) assert(!op.includes('['));
    if (op==='syscall') syscalls.push(pc);
    if (!/^(?:j|call)/.test(op)) continue;
    const m = /^(call|j\w+) ([a-f0-9]+) /.exec(op);
    assert(m,op);
    const target = parseInt(m[2],16)-0x401000;
    assert(ops.has(target));
    if (pc<end && target>=end) {
      assert([0,8,16,24,32].includes(target-end));
      assert(m[1]==='call' || (m[1]==='jmp' && target===end+32));
      if (m[1]==='jmp') {
        // Short guard branches must still skip exactly nine bytes.
        const start = pc-4;
        if (text[start+1]===5) {
          assert.equal(text.subarray(start-5,start).toString('hex'),'41ffce7909');
          assert.equal(text[start+9],0xe8);
          assert.equal(text.subarray(start+14,start+17).toString('hex'),'41ffc6');
          depth++;
        } else {
          assert.equal(text[start+1],3);
          assert.equal(text.subarray(start-2,start).toString('hex'),'7109');
          arithmetic++;
        }
      }
      calls.push(m[1]==='jmp' ? pc-4 : pc);
    }
  }
  assert.deepEqual(syscalls,bind ? [0x2126,0x2284,0x22a0] : [0x1dd9,0x1f26,0x1f42]);
  assert.deepEqual([calls.length,depth,arithmetic],bind ? [305,142,47] : [278,142,42]);

  // Reject a damaged template at every independently recovered site.
  const controls = [mixed.bytes.subarray(1),mixed.bytes.subarray(0,-1),Buffer.concat([mixed.bytes,Buffer.of(0)])];
  for (const pc of calls) {
    const copy = Buffer.from(mixed.bytes);
    copy[pc+(copy[pc]===185 ? 1 : 5)] ^= 1;
    controls.push(copy);
  }
  for (const input of controls) {
    const r = spawnSync('./special',[],{cwd:dir,env,input,timeout:2000,maxBuffer:8192});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stdout.length,r.stderr.length],[2,0,0]);
  }
  console.log(calls.length,'direct service sites,',controls.length,'invalid lowerings rejected');
}
module.exports = {prepare,verify,oracle};
