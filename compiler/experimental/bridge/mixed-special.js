'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync} = require('node:child_process');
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

// Separate immutable layouts. Keep the two original images pinned.
function layout(profile) {
  if (profile === 'tokcell') return {
    end:22323,entry:'409c98',extent:'008f23',sites:[890,462,101],
    syscalls:[0x8cc2,0x8efc,0x8f1f],
    hash:'59cd084fa5f8dd08d12a2a30ada21aaf5d27637311de32faf1ff4fe0005e9e16',
  };
  if (profile === 'classify') return {
    end:22323,entry:'409c98',extent:'008f30',sites:[890,462,101],
    syscalls:[0x8cc2,0x8f09,0x8f2c],
    hash:'50147769586f3f4c5a936faaabffd57743e028fd250bc3fd2061a2b34ff3df81',
  };
  if (profile === 'walk') return {
    end:22123,entry:'409b6a',extent:'008dd6',sites:[883,458,100],
    syscalls:[0x8b94,0x8daf,0x8dd2],
    hash:'106dc85eb004c9c10ce394c8f10b86bbe53be26f2300f59ef2b3fa6d5f23411e',
  };
  if (profile === 'predicate') return {
    end:22017,entry:'4093dd',extent:'00858e',sites:[874,459,100],
    syscalls:[0x8407,0x8567,0x858a],
    hash:'6a73dc639dd8aa85b03eba80835643885925f8ab8457b425eb22492bf711bef8',
  };
  if (profile === 'guard') return {
    end:22260,entry:'4093a7',extent:'008558',sites:[883,467,100],
    syscalls:[0x83d1,0x8531,0x8554],
    hash:'231f4f1aeb5b47d0e9eb25a3e28da35b7d84008aad9f8e9eebfcc00b2fab4c06',
  };
  if (profile === 'cursor') return {
    end:22018,entry:'40967e',extent:'00883d',sites:[879,458,102],
    syscalls:[0x86a8,0x8816,0x8839],
    hash:'0ae20ba713ec866f4fe4192e305635d3b4ca7ce32eb86706dd3b68ddb75c8f88',
  };
  if (profile === 'state') return {
    end:21714,entry:'40946c',extent:'00862b',sites:[867,451,102],
    syscalls:[0x8496,0x8604,0x8627],
    hash:'55ceca60ebcd620f29effff1bf8b7f0ad69cf776b9d97aa84a02e69653b4feca',
  };
  if (profile === 'loop') return {
    end:18649,entry:'40831a',extent:'0074d9',sites:[748,382,99],
    syscalls:[0x7344,0x74b2,0x74d5],
    hash:'ee615dd8d4b83d01ae043f230ca00ec65d3a77a884310d0c02a4a3aee3407a6c',
  };
  if (profile === 'header') return {
    end:18284,entry:'407d84',extent:'006f35',sites:[730,380,95],
    syscalls:[0x6dae,0x6f0e,0x6f31],
    hash:'bacfecfb7bd6d45c6d16d7dbdee2516904a121a584adb474e2ef2522ac2c67d7',
  };
  if (profile === 'deep') return {
    end:17830,entry:'407a3b',extent:'006bec',sites:[713,367,95],
    syscalls:[0x6a65,0x6bc5,0x6be8],
    hash:'844a69188495c01b47ba442d71122103e85efb4dceafb60ecb0b2da2bef77137',
  };
  if (profile === 'series') return {
    end:17830,entry:'40782c',extent:'0069dd',sites:[713,367,95],
    syscalls:[0x6856,0x69b6,0x69d9],
    hash:'70023fb1e2bcf68787c81dd95455892ca69b4c6f3a2741adf8e2c098f2691aca',
  };
  if (profile === 'pair') return {
    end:17830,entry:'4077b4',extent:'006965',sites:[713,367,95],
    syscalls:[0x67de,0x693e,0x6961],
    hash:'72a138c230e485e646e2000b9d7d704fb3807625c33c24170e8e341067d146ae',
  };
  if (profile === 'block') return {
    end:17830,entry:'4076cf',extent:'006880',sites:[713,367,95],
    syscalls:[0x66f9,0x6859,0x687c],
    hash:'a529a5b5a0419cc5e8230799ee5dfec65fab3be95ba8c105ab7dbad7b0d2382e',
  };
  if (profile === 'scoped') return {
    end:16160,entry:'406b88',extent:'005d39',sites:[644,318,91],
    syscalls:[0x5bb2,0x5d12,0x5d35],
    hash:'8a44023d4f1dec3f6eec0ce9d796a3e8ff0f23f2dfa2c45694e4be3c8119db20',
  };
  if (profile === 'loads') return {
    end:13632,entry:'405b67',extent:'004cfc',sites:[541,271,76],
    syscalls:[0x4b91,0x4cd5,0x4cf8],
    hash:'9a21a17b2ba1c1936789904353f4e929ea09e5ddde15f891aff423ac59500a06',
  };
  if (profile === 'live') return {
    end:13228,entry:'40578e',extent:'004923',sites:[522,265,72],
    syscalls:[0x47b8,0x48fc,0x491f],
    hash:'b127cea831c0d9542eaa8d062e39a6d16822a5d8e8dec061299c4d7bc579fcbb',
  };
  if (profile === 'recur') return {
    end:7078,entry:'403723',extent:'00291b',sites:[283,136,39],
    syscalls:[0x274d,0x28f4,0x2917],
    hash:'aabd1ddbfec893170dbf6410363e445b8bbe55f0da8bb6fb765ccf1821968e53',
  };
  if (profile === 'pushes') return {
    end:1107,entry:'401ae9',extent:'000c64',sites:[53,12,8],
    syscalls:[0xb1b,0xc34,0xc60],
    hash:'cb150ba44045dabfe45336eec34929ef17ff3509d32173588049a901391e43f8',
  };
  if (profile === 'signature') return {
    end:784,entry:'4017aa',extent:'0008b7',sites:[38,6,6],
    syscalls:[0x7dc,0x897,0x8b3],
    hash:'e6f4c0985bcb1ca969b8e80dad600e659b9c70b5796995ec6ed55a746e028e9c',
  };
  if (profile === 'shift') return {
    end:19422,entry:'406550',extent:'00573e',sites:[779,387,92],
    syscalls:[0x5581,0x571e,0x573a],
    hash:'8dcd7cfd271239748743492d9daa1698f6ce1fad7f2ab36977481639303d9ada',
  };
  if (profile === 'wide') return {
    end:19130,entry:'406420',extent:'00560e',sites:[768,381,91],
    syscalls:[0x5451,0x55ee,0x560a],
    hash:'5a64760ff7826a0e4b491313eab1457765f6baa002faf3e880ea689bbb01d19e',
  };
  if (profile === 'math') return {
    end:19130,entry:'40640f',extent:'0055fd',sites:[768,381,91],
    syscalls:[0x5440,0x55dd,0x55f9],
    hash:'03d5b488b57f7e960de2659ac099c22e2d57a90eeb8b5d7dd737f4fa96c343f0',
  };
  if (profile === 'tree') return {
    end:18974,entry:'40635b',extent:'005549',sites:[761,380,89],
    syscalls:[0x538c,0x5529,0x5545],
    hash:'8250dd255f399e51dadeee69507a9c4c8ec301ff3879ab1e85bdc1d2be8826fc',
  };
  if (profile === 'nest') return {
    end:20642,entry:'406af4',extent:'005ce5',sites:[822,430,92],
    syscalls:[0x5b25,0x5cc5,0x5ce1],
    hash:'24f496c2bf257bec16ec0996338563a717ff956db791327891326e8d6f8f03b5',
  };
  if (profile === 'graph') return {
    end:18741,entry:'4062c8',extent:'0054b9',sites:[747,386,85],
    syscalls:[0x52f9,0x5499,0x54b5],
    hash:'cab5dec9d843008f25628ddb9f54b2d6cb0fae89128ab4f5502a80f1fcc27ee1',
  };
  if (profile === 'top') return {
    end:18456,entry:'406071',extent:'005262',sites:[736,377,84],
    syscalls:[0x50a2,0x5242,0x525e],
    hash:'f571147e18a0d38e2be266cd810e1c09c7be792ff89345ce9864da3d3d08ba59',
  };
  if (profile === 'entry') return {
    end:18409,entry:'405fc3',extent:'0051a1',sites:[735,377,83],
    syscalls:[0x4ff4,0x5181,0x519d],
    hash:'2eccf7831536d055ca21b798003be586d9dc15e9fe175c2dddefb4466f4476b2',
  };
  if (profile === 'decl') return {
    end:17696,entry:'405bb1',extent:'004d62',sites:[703,362,81],
    syscalls:[0x4be2,0x4d42,0x4d5e],
    hash:'a5fbfb428432fb09e3316e443bca9f55c3981563f9621a903402cef8304543be',
  };
  if (profile === 'args') return {
    end:12416,entry:'4044be',extent:'00366f',sites:[505,232,60],
    syscalls:[0x34ef,0x364f,0x366b],
    hash:'fde238a6acc904ef97c4dec5e815a1a60267dc8a3964f445782591bac145b570',
  };
  if (profile === 'call') return {
    end:15265,entry:'405259',extent:'0044a3',sites:[617,303,78],
    syscalls:[0x428a,0x4483,0x449f],
    hash:'49165365658731846ccae0b52db50074d4968b44d826e63b1d69dfcd7ce7b3b5',
  };
  if (profile === 'param') return {
    end:11138,entry:'404051',extent:'003262',sites:[446,214,63],
    syscalls:[0x3082,0x3242,0x325e],
    hash:'34964e584a60607afe36dc043ad9231ab425fb7d090a32d2657633ffb82bdb2a',
  };
  if (profile === 'value') return {
    end:8635,entry:'403526',extent:'002703',sites:[339,167,50],
    syscalls:[0x2557,0x26e3,0x26ff],
    hash:'309e43d2007b9f5ee126020a566a9fddd3e1a6351f042f172163ba4e729dfdb1',
  };
  if (profile === true) return {
    end:7685,entry:'4030f5',extent:'0022a4',sites:[305,142,47],
    syscalls:[0x2126,0x2284,0x22a0],
    hash:'046b90eddadaa28c546adc1b742a5cb71234277e2c6a4667ad4dacafeaa011ec',
  };
  assert.equal(profile,false);
  return {
    end:6975,entry:'402da8',extent:'001f46',sites:[278,142,42],
    syscalls:[0x1dd9,0x1f26,0x1f42],
    hash:'f8b09ed5d902a7ffa14eecccf5e951322dbafbee99ff4d65bb57e87cf98db063',
  };
}

// Assemble from the original source tree. GNU as derives all displacements
// from labels, independently of the pass's fixed service-site schedule.
function oracle(source,bind=false) {
  const {end} = layout(bind);
  const cwd = fs.mkdtempSync('/tmp/runelle-direct-');
  try {
    const original = stack.assembly(source,typeof bind === 'string' ? bind : bind ? 'bind' : true);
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
  const read = name=>fs.readFileSync(join(dir,name));
  for (const stage of ['stage2','stage3']) {
    assert.deepEqual(read('special.'+stage),special.pass);
    assert.deepEqual(read('direct.'+stage),special.direct);
  }
  const calls=verifyImage(dir,special,bind);
  if (bind==='block') {
    // All linked adapters must recover exactly the same pass sites.
    for (const name of ['pair','series','deep'])
      assert.deepEqual(verifyImage(join(dir,'..',name),special,name),calls);
  }
  rejectLowerings(dir,mixed,calls);
}
function verifyImage(dir,special,bind) {
  const {end,entry,extent,hash,sites,syscalls:allowed} = layout(bind);
  const read = name=>fs.readFileSync(join(dir,name));
  const text = pin(read('direct.text'),hash);
  assert.deepEqual(text.subarray(0,end),special.direct);
  assert.deepEqual(read('direct.object'),text);
  for (const name of ['direct.o','direct'])
    assert.match(tool(dir,'readelf',['-r',name]),/no relocations/);
  const elf = read('direct');
  const segments = tool(dir,'readelf',['-lW','direct']);
  assert.equal(segments.match(/Entry point 0x([0-9a-f]+)/)[1],entry);
  assert.match(segments,/GNU_STACK.* RW /);
  const loads = segments.split('\n').filter(line=>/^  LOAD /.test(line));
  assert.equal(loads.length,2);
  assert.match(loads[0],/ R +0x1000$/);
  assert.deepEqual(loads[1].trim().split(/\s+/),['LOAD','0x001000','0x0000000000401000',
    '0x0000000000401000','0x'+extent,'0x'+extent,'R','E','0x1000']);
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
  assert.deepEqual(syscalls,allowed);
  assert.deepEqual([calls.length,depth,arithmetic],sites);

  return calls;
}
// One bounded process per verified profile. Stream one damaged input
// at a time. Only the already verified special program is launched.
function rejectLowerings(dir,mixed,calls) {
  const input=JSON.stringify({hex:mixed.bytes.toString('hex'),calls});
  const {count,cpu,rss}=JSON.parse(execFileSync(process.execPath,['--max-old-space-size=48','-e','('+rejectBatch.toString()+')()'],{
    cwd:dir,env,input,timeout:45000,maxBuffer:2048,
  }));
  assert.equal(count,calls.length+3);
  console.log(calls.length,'direct service sites,',count,'invalid lowerings rejected, batch CPU us',cpu,'peak KiB',rss);
}
function rejectBatch() {
  const fs=require('node:fs');
  const assert=require('node:assert/strict');
  const {spawnSync}=require('node:child_process');
  const {hex,calls}=JSON.parse(fs.readFileSync(0,'utf8'));
  const bytes=Buffer.from(hex,'hex');
  assert(bytes.length<=65536 && calls.length<1024);
  let count=0;
  function reject(input) {
    const r=spawnSync('./special',[],{input,timeout:2000,maxBuffer:8192});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stdout.length,r.stderr.length],[2,0,0]);
    count++;
  }
  reject(bytes.subarray(1));
  reject(bytes.subarray(0,-1));
  reject(Buffer.concat([bytes,Buffer.of(0)]));
  for (const pc of calls) {
    const copy=Buffer.from(bytes);
    const at=pc+(copy[pc]===185 ? 1 : 5);
    assert(Number.isInteger(pc) && pc>=0 && at<copy.length);
    copy[at]^=1;
    reject(copy);
  }
  const {userCPUTime,systemCPUTime,maxRSS}=process.resourceUsage();
  process.stdout.write(JSON.stringify({count,cpu:userCPUTime+systemCPUTime,rss:maxRSS}));
}
module.exports = {prepare,verify,oracle};
