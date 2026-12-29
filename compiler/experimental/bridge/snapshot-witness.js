'use strict';
// Compiler-only traversal. The snapshots are fixed data in a separate
// read-only ELF segment. No caller-supplied code, pointers or file input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const hash=b=>createHash('sha256').update(b).digest('hex');
function tools(cwd) {
  return (cmd,...args)=>execFileSync(cmd,args,{cwd,env,timeout:3000,maxBuffer:131072}).toString();
}
module.exports=function execute(record,expected,wire,result,validateSnapshot,profile=false) {
  const walk=profile==='walk';
  const guard=profile===true, predicate=profile==='predicate';
  const start=walk ? 864 : predicate ? 832 : 816;
  const size=walk ? 557 : predicate ? 303 : guard ? 236 : 299;
  const extent=walk ? '0x0008d5' : predicate ? '0x000598' : guard ? '0x0005b4' : '0x0005f9';
  const dataSize=guard ? '0x00010c' : '0x000108';
  assert.deepEqual(record,expected);
  // Independently bind the shared linker to the closed images.
  // Only the explicit budget immediate varies within each family.
  assert.equal(record.length,start+size);
  const normalized=Buffer.from(record.subarray(start));
  const budget=normalized.readUInt32LE(2);
  assert((walk ? [0,1,4,255,256] : predicate || guard ? [0,256] : [0,1,2,3,254,255,256]).includes(budget));
  normalized.writeUInt32LE(0,2);
  assert.equal(hash(normalized),walk ? 'ecec7756dbb89168a1e71e86cb0ff7ee62147d72b54146222060279c80d5fcf1'
     : predicate ? 'cb991c60f266bcb2b0ce3d1e48aa02b96389b32023d89aafc299576581b013c4' :
    guard ? '599a814a69874e58247159f14a9c6348b4227a848491182ffa2ffed530735a63' :
    '2ad417f6bc8880b835c01fd8eb7bb2f7eceeeb5e937c3cbe34f0ed45de191135');
  validateSnapshot(wire);
  const dir=fs.mkdtempSync('/tmp/runelle-cursor-');
  const run=tools(dir);
  const read=name=>fs.readFileSync(join(dir,name));
  try {
    const runtime=fs.readFileSync(join(__dirname,walk ? 'walk-runtime.S' : predicate ? 'predicate-runtime.S' : guard ? 'guard-runtime.S' : 'cursor-runtime.S'));
    assert.equal(hash(runtime),walk ? '72fedaf2adb53aad40187621972a6b9107af613b81852062735edbbe3cd20935'
       : predicate ? '3959bd8908375b6005f5de22c9fc5df6487caf897f924cb93d16ca6d2ca5511a' :
      guard ? 'beafa1dec8435a34a5d9a4504c74a0504057799871a801e1f552e0dd7777d40c' :
      '758788e8f69b6a2786ed1438df95e1c6262fcbc6a361446a7aacf4ca8b8ac913');
    fs.writeFileSync(join(dir,'runtime.S'),runtime,{flag:'wx'});
    fs.writeFileSync(join(dir,'verified.bin'),record.subarray(start),{flag:'wx'});
    fs.writeFileSync(join(dir,'snapshot.bin'),wire,{flag:'wx'});
    run('as','--64','-o','witness.o','runtime.S');
    run('objcopy','-O','binary','-j','.text','witness.o','object.text');
    run('objcopy','-O','binary','-j','.rodata','witness.o','object.data');
    assert.deepEqual(read('object.data'),wire);
    const text=read('object.text');
    assert.deepEqual(text.subarray(0,size),expected.subarray(start));
    assert.equal(hash(text.subarray(size)),walk ? 'f42debe7619326741f9649a40dbff882bc101f33f233c8d95559105553056bc0'
       : predicate ? '756736df38a0d67f8d94c5ed503af5923920e417240c318b59eb447e4195a570' :
      guard ? 'ea4e40acffd73e3e688d166b2abd13c57024d93db34458bba103bc952788603c' :
      '8e680146e560a0ea1db29efe7f3b5953b34f34f10eeea23b86a644bbb96e8e51');
    run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','witness.o');
    for (const name of ['witness.o','witness']) assert.match(run('readelf','-r',name),/no relocations/);
    const ph=run('readelf','-lW','witness');
    assert.match(ph,walk ? /Entry point 0x40122d/ : predicate ? /Entry point 0x40112f/ : guard ? /Entry point 0x4010ec/ : /Entry point 0x40112b/);
    assert.match(ph,/There are 4 program headers/);
    assert.match(ph,/GNU_STACK.* RW /);
    const loads=ph.split('\n').filter(s=>/^  LOAD /.test(s)).map(s=>s.trim().split(/\s+/));
    assert.deepEqual(loads,[
      ['LOAD','0x000000','0x0000000000400000','0x0000000000400000','0x000120','0x000120','R','0x1000'],
      ['LOAD','0x001000','0x0000000000401000','0x0000000000401000',extent,extent,'R','E','0x1000'],
      ['LOAD','0x002000','0x0000000000402000','0x0000000000402000',dataSize,dataSize,'R','0x1000'],
    ]);
    const elf=read('witness');
    assert.deepEqual(elf.subarray(4096,4096+text.length),text);
    assert.deepEqual(elf.subarray(8192,8192+wire.length),wire);
    const listing=run('objdump','-d','-Mintel','--no-show-raw-insn','witness');
    const ops=new Map();
    for (const [,address,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
      ops.set(parseInt(address,16)-0x401000,op.trim().replace(/\s+/g,' '));
    const sys=[],services=[],control=[];
    for (const [pc,op] of ops) {
      assert(!/\(bad\)|\(null\)/.test(op));
      if (op==='syscall') sys.push(pc);
      if (pc<size && op.includes('[')) {
        const m=/^call QWORD PTR \[r15\+0x(0|10|18|20)\]$/.exec(op);
        assert(m,op);
        services.push([pc,parseInt(m[1],16)]);
        continue;
      }
      if (!/^(?:j|call)/.test(op)) continue;
      const jump=/^(j\w+|call) ([0-9a-f]+) /.exec(op);
      assert(jump,op);
      const dest=parseInt(jump[2],16)-0x401000;
      assert(ops.has(dest));
      if (pc<size) control.push([pc,jump[1],dest]);
      else if (jump[1]==='call') assert.equal(dest,0);
      else assert(dest>=size);
    }
    if (walk) {
      assert.deepEqual(sys,[0x325,0x8d1]);
      assert.deepEqual(services,[[28,32],[48,16],[67,0],[84,24],[109,16],[135,32],[148,24],
        [173,16],[210,32],[243,32],[283,32],[324,32],[339,32],[379,32],[420,32],[436,32],
        [451,32],[473,32],[503,32],[517,32],[544,32]]);
      assert.deepEqual(control,[[12,'jmp',441],[128,'jno',139],[194,'je',227],[203,'jns',214],
        [214,'call',17],[222,'jmp',227],[236,'jns',247],[247,'call',37],[276,'jns',287],
        [287,'call',37],[317,'jno',328],[332,'jns',343],[343,'call',37],[372,'jns',383],
        [383,'call',37],[413,'jno',424],[429,'jno',440],[444,'jns',455],[455,'call',57],
        [466,'jns',477],[477,'call',233],[487,'je',534],[496,'jns',507],[510,'jns',521],
        [521,'call',57],[529,'jmp',463],[537,'jns',548],[548,'call',37]]);
      assert.equal(ops.get(493),'dec r13d');
      assert.equal(ops.get(186),'setl al');
      for (const pc of [266,306,362,402]) assert.equal(ops.get(pc),'sete al');
    } else if (predicate) {
      assert.deepEqual(sys,[0x22a,0x594]);
      assert.deepEqual(services,[[28,16],[47,32],[87,32],[128,32],[143,32],[183,32],
        [224,32],[240,32],[255,0],[272,24],[290,32]]);
      assert.deepEqual(control,[[12,'jmp',245],[40,'jns',51],[51,'call',17],[80,'jns',91],
        [91,'call',17],[121,'jno',132],[136,'jns',147],[147,'call',17],[176,'jns',187],
        [187,'call',17],[217,'jno',228],[233,'jno',244],[283,'jns',294],[294,'call',37]]);
      for (const pc of [70,110,166,206]) {
        assert.equal(ops.get(pc),'sete al');
        assert.equal(ops.get(pc+3),'movzx eax,al');
      }
    } else if (guard) {
      assert.deepEqual(sys,[0x20e,0x5b0]);
      assert.deepEqual(services,[[28,32],[47,0],[64,24],[89,16],[115,32],[128,24],[153,16],[190,32],[223,32]]);
      assert.deepEqual(control,[[12,'jmp',213],[108,'jno',119],[174,'je',207],[183,'jns',194],
        [194,'call',17],[202,'jmp',207],[216,'jns',227],[227,'call',37]]);
      assert.equal(ops.get(166),'setl al');
    } else {
      assert.deepEqual(sys,[0x23c,0x5f5]);
      assert.deepEqual(services,[[27,0],[44,24],[69,16],[95,32],[108,24],[132,32],[155,16],
        [181,32],[203,32],[217,32],[244,32],[267,16],[286,32]]);
      assert.deepEqual(control,[[12,'jmp',276],[88,'jno',99],[125,'jns',136],[136,'call',17],
        [174,'jno',185],[187,'je',234],[196,'jns',207],[210,'jns',221],[221,'call',17],
        [229,'jmp',144],[237,'jns',248],[248,'call',17],[279,'jns',290],[290,'call',122]]);
      assert.equal(ops.get(193),'dec r13d');
    }
    const r=spawnSync('./witness',[],{cwd:dir,env,stdio:['ignore','pipe','pipe'],timeout:2000,maxBuffer:64});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stdout,r.stderr.length],[...result,0]);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
};
