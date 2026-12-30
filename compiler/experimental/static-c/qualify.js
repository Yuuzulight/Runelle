'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {run}=require('../../../runelle/pure');
const {permit,target,plan,authorize,reference,decode}=require('./contract');
const hash=b=>createHash('sha256').update(b).digest('hex');
function trusted(file,digest) {
  const text=fs.readFileSync(path.join(__dirname,file),'utf8').replaceAll('\r\n','\n');
  assert.equal(hash(text),digest);
  return text;
}
const example=trusted('division.runelle','8fc28b382ff3d2169e8b46949e4d680ef671d4f1b868caaee223cfd1a265354f');
const min=-2147483648,max=2147483647;
const cases=[[-17,5],[17,-5],[-17,-5],[1,2],[0,-1],[0,0],[1,0],[min,0],[max,0],
  [min,-1],[min,1],[min,2],[min,min],[max,min],[max,1],[max,-1],[max,max]];
const budgets=[0,1,2,3,4,10000];
const sources=cases.map(([x,y],i)=>i?'program return div('+x+','+y+')':example);
function oracle(s,budget) {
  if (budget!==10000) {
    const expr=s.slice(s.indexOf('return')+6);
    s='program fn pad(x:Bool,i:Int)->Bool{return x} return if repeat('+
      (9996-budget)+',true,pad){'+expr+'}else{0}';
  }
  try {return {value:run(s)};}
  catch (e) {
    assert(['Overflow','Division','Limit'].includes(e.detail?.code));
    return {fault:e.detail.code};
  }
}
test('one exact contract, target, operation and canonical status protocol',()=>{
  authorize(permit,target);
  assert.throws(()=>run('program return runelle_demo_div(1,2)'),e=>e.detail?.code==='Unknown');
  for (const edit of [
    s=>s.version++,s=>s.target='arm64-apple-darwin',s=>s.name='unknown',
    s=>s.params.reverse(),s=>s.params.pop(),s=>s.params[0].type='Ptr',
    s=>s.params[1].type='UInt32',s=>s.params[0].direction='inout',
    s=>s.returns.fields.reverse(),s=>s.returns.fields[1].type='Bool',
    s=>s.variadic=true,s=>s.maxCallBytes++,s=>s.library='other',s=>s.callback=true
  ]) {
    const spec=JSON.parse(permit); edit(spec);
    assert.throws(()=>plan(example,JSON.stringify(spec),target),/Denied/);
  }
  assert.throws(()=>authorize({toString(){throw Error('unexpected coercion');}},target),/Denied/);
  for (const t of ['win32-x64','arm64-apple-darwin',null]) assert.throws(()=>authorize(permit,t),/Target/);
  for (const expr of ['add(1,2)','div(div(1,0),1)','div(1,add(2,3))','eq(1,2)'])
    assert.throws(()=>plan('program return '+expr,permit,target),/Shape/);
  assert.throws(()=>plan('program fn x()->Int{return 1} return div(1,1)',permit,target),/Shape/);
  for (const n of [max+1,min-1,true,NaN,1.5,0n,null]) assert.throws(()=>reference(n,1),/Range/);
  for (const [s,v] of [[-1,0],[3,0],[1,2],[2,-1],[0,max+1],[0,min-1],[0,false]])
    assert.throws(()=>decode(s,v),/Protocol/);
});
function qualifyData() {
  return sources.map((s,i)=>{
    const args=plan(s,permit,target);
    assert.deepEqual(args,cases[i]);
    const expected=reference(...args);
    for (const fuel of budgets)
      assert.deepEqual(oracle(s,fuel),fuel<3?{fault:'Limit'}:expected);
    return args;
  });
}

// No source or native object parameter on the executable path. Only signed
// literals from the closed corpus are interpolated into immediate operands.
function caller() {
  const args=qualifyData();
  const out=['.intel_syntax noprefix','.text','.globl _start','_start:',
    'test rsp,15','jnz .Lbad','sub rsp,16'];
  for (const i of args.keys()) for (const fuel of budgets) {
    // Private probe only. Record = status, value, spent, completed C calls.
    out.push('mov edi,'+fuel,'call .Lcase'+i,'mov [rsp],rax','mov [rsp+8],edx','mov [rsp+12],ecx',
      'mov eax,1','mov edi,1','mov rsi,rsp','mov edx,16','syscall','cmp rax,16','jne .Lbad');
  }
  out.push('pxor xmm0,xmm0','movdqa [rsp],xmm0','xor edi,edi','jmp .Lexit',
    '.Lbad: mov edi,1','.Lexit: mov eax,60','syscall','ud2');
  args.forEach(([x,y],i)=>{
    // The only accepted expression has three visits and no other effects.
    // Insufficient fuel consumes the available prefix without crossing into C.
    out.push('.Lcase'+i+':','cmp edi,3','jb .Llimit','sub rsp,8',
      'mov edi,'+x,'mov esi,'+y,'call runelle_demo_div','add rsp,8',
      'mov edx,3','mov ecx,1','ret');
  });
  out.push('.Llimit: mov edx,edi','xor ecx,ecx','mov eax,3','ret',
    '.section .note.GNU-stack,"",@progbits');
  return out.join('\n')+'\n';
}
const pins={
  'caller.o':'2ad0344882eecf62062de9598e08f6f086531c75123e36c36491ec7e5fce7971',
  'leaf.o':'a876606cef9957bc4f43d7bd428574e030355d33354560d373b24c664e9f8867',
  'probe':'f7e81074cf022c4b44281b49351a657a189300ae260debff8853eff4f5526817'
};
function gate(name,bytes) {
  assert.equal(hash(bytes),pins[name],'unqualified '+name);
}
test('static SysV C arithmetic leaf against the checked scalar source',()=>{
  const assembly=caller();
  if (process.platform!=='linux'||process.arch!=='x64') {
    assert.throws(()=>authorize(permit,process.platform+'-'+process.arch),/Target/);
    console.log('Host refused. Data checks only.');
    return;
  }
  const source=trusted('leaf.c','ded8e3c2189cbef47e6dc89dfd6bdd4953eeabf35987d5fa45228751b7ccd510');
  const ref=trusted('reference.s','c47d657703cfdf55e9dbd3907087ff1cb16b6bdbf446785ec05152df08f2d05c');
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'static-div-'));
  const tool=(file,args,input)=>execFileSync('/usr/bin/'+file,args,{cwd,input,timeout:5000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd}});
  const read=f=>fs.readFileSync(path.join(cwd,f));
  try {
    assert.equal(String(tool('gcc',['-dumpmachine'])).trim(),'x86_64-linux-gnu');
    tool('gcc',['-std=c11','-O2','-Wall','-Werror','-ffreestanding','-fno-ident',
      '-fno-asynchronous-unwind-tables','-fno-stack-protector','-fno-pie',
      '-fcf-protection=none','-x','c','-c','-','-o','leaf.o'],source);
    tool('as',['--64','-o','ref.o'],ref);
    tool('as',['--64','-o','caller.o'],assembly);
    for (const name of ['leaf.o','ref.o']) {
      assert.match(String(tool('readelf',['-r',name])),/There are no relocations/);
      assert.equal(String(tool('nm',['-g',name])).trim(),'0000000000000000 T runelle_demo_div');
      tool('objcopy',['-O','binary','-j','.text',name,name+'.bin']);
    }
    assert.deepEqual(read('leaf.o.bin'),read('ref.o.bin'));
    assert.equal(String(tool('nm',['-u','caller.o'])).trim(),'U runelle_demo_div');
    const reloc=String(tool('readelf',['-Wr','caller.o'])).split('\n').filter(s=>s.includes('R_X86_64'));
    assert.equal(reloc.length,cases.length);
    assert(reloc.every(s=>/R_X86_64_PLT32\s+0+ runelle_demo_div - 4$/.test(s)));
    for (const name of ['caller.o','leaf.o']) gate(name,read(name));
    for (const [name,obj] of [['probe','leaf.o'],['control','ref.o']]) {
      tool('ld',['-static','-s','--build-id=none','-z','noexecstack','-e','_start','-o',name,'caller.o',obj]);
      const headers=String(tool('readelf',['-Wl',name]));
      assert.doesNotMatch(headers,/INTERP|DYNAMIC|RWE/);
      assert.match(headers,/GNU_STACK.*RW /);
      assert.match(String(tool('readelf',['-r',name])),/There are no relocations/);
    }
    assert.deepEqual(read('probe'),read('control'));
    for (const name of Object.keys(pins)) {
      const bytes=read(name);
      gate(name,bytes);
      for (const i of [0,18,24,bytes.length-1]) {
        const bad=Buffer.from(bytes); bad[i]^=1;
        assert.throws(()=>gate(name,bad),/unqualified/);
      }
    }
    // Resolve all direct calls in the stripped image. The C leaf is the
    // exact final instruction sequence of .text in this fixed link.
    tool('objcopy',['-O','binary','-j','.text','probe','linked.bin']);
    const body=read('ref.o.bin');
    assert.deepEqual(read('linked.bin').subarray(-body.length),body);
    const listing=String(tool('objdump',['-d','-Mintel','probe']));
    const callsTo=listing.split('\n').filter(line=>/\bcall\b/.test(line));
    assert.equal(callsTo.length,cases.length*(budgets.length+1));
    assert(callsTo.every(line=>/call\s+0x[0-9a-f]+$/.test(line)));
    assert.equal(callsTo.filter(line=>line.endsWith('0x4027c0')).length,cases.length);
    const records=execFileSync('./probe',[],{cwd,env:{},timeout:2000,maxBuffer:4096});
    assert.equal(records.length,cases.length*budgets.length*16);
    let at=0,calls=0;
    for (const args of cases) for (const fuel of budgets) {
      const status=records.readInt32LE(at),value=records.readInt32LE(at+4);
      assert.equal(records.readUInt32LE(at+8),Math.min(3,fuel));
      const count=records.readUInt32LE(at+12);
      assert.equal(count,Number(fuel>=3));
      if (fuel<3) assert.deepEqual([status,value],[3,0]);
      else assert.deepEqual(decode(status,value),reference(...args));
      calls+=count; at+=16;
    }
    console.log({programs:cases.length,records:at/16,calls,limited:at/16-calls});
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
