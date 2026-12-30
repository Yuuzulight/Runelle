'use strict';
// Trusted, fixed replay only. No supplied source, paths, images or tool options.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const {linked}=require('./win64-linked');
const match=process.argv[2]==='--local-match';
const local=match||process.argv[2]==='--local-forms';
const allocated=process.argv[2]==='--allocated';
const four=process.argv[2]==='--four-sites';
const wide=local||allocated||four||process.argv[2]==='--wide-pairs';
const {budgets}=wide?require('./win64-wide'):require('./pair-traces.json');
const pins=match?require('./win64-match-pins.json'):local?require('./win64-local-pins.json'):allocated?require('./win64-allocated-pins.json'):four?require('./win64-four-pins.json'):wide?require('./win64-wide-pins.json'):require('./win64-abi-pins.json');
const rows=match?require('./local-match-fixtures').profile().rows:local?require('./local-form-fixtures').profile().rows:allocated?require('./allocated-fixtures').allocatedRows():four?require('./four-fixtures').fourRows():wide?require('./wide-pair-fixtures').widePairSources():[...require('./source-fixtures').sourceCases(),...require('./pair-fixtures').pairRows()];
assert.equal(process.cwd(),join(__dirname,'../../..'));
const check=process.argv[wide?3:2]==='--check-only';
assert.deepEqual(process.argv.slice(wide?3:2),check?['--check-only']:[]);
if(!check)assert.equal(process.platform+'-'+process.arch,'win32-x64');
assert.equal(new Set(pins.map(p=>p[0])).size,match?32:(local||four)?28:wide?48:24);
if(wide)assert.deepEqual(pins.map(p=>p[0]),rows.map(r=>r[0]));
assert.equal(budgets.length,wide?160:70);

// ml64 generates the probe only. Preserve the host registers in its own
// unwindable frame and test all meaningful bits of each nonvolatile lane.
function caller(){
  const regs=['rbx','rbp','rsi','rdi','r12','r13','r14','r15',
    ...Array.from({length:10},(_,i)=>'xmm'+(6+i))];
  const save=[],load=[],record=[],restore=[];
  let off=0;
  for(const reg of regs){
    const xmm=reg.startsWith('xmm'),op=xmm?'movdqu':'mov';
    const slot='[rsp+'+(48+off)+']';
    save.push(op+' '+slot+', '+reg,(xmm?'.savexmm128 ':'.savereg ')+reg+', '+(48+off));
    load.push(op+' '+reg+', [rdx+'+off+']');
    record.push(op+' [r8+'+off+'], '+reg);
    restore.push(op+' '+reg+', '+slot);
    off+=xmm?16:8;
  }
  assert.equal(off,224);
  return ['EXTERN rnslots:PROC','PUBLIC abi_probe','.code','abi_probe PROC FRAME',
    'sub rsp, 280','.allocstack 280',...save,'.endprolog',
    'mov [rsp+32], r8','mov [r8+224], rsp',...load,'call rnslots',
    'mov r8, [rsp+32]','mov [r8+232], rsp',...record,...restore,
    'add rsp, 280','ret','abi_probe ENDP','END',''].join('\n');
}

if(allocated)require('./allocated-x64-check').verify(rows,'windows-x64');
if(four)require('./four-x64-check').refusals(rows,'windows-x64');
const fixtures=pins.map(([name,digest,starts,output,sourceHash])=>{
  const [,mod,{source,opt,want,used}]=rows.find(row=>row[0]===name);
  if(wide){
    assert.equal(hash(source),sourceHash);
    assert.equal(require('./win64-wide').expected(mod,budgets),output,name);
  }
  if(match){
    // Independent of the typed evaluator and instruction model. Encode
    // expected observations from hand-counted visits and hosted outcomes.
    const expected=Buffer.alloc(8*budgets.length);
    for(const [i,fuel] of budgets.entries()){
      const outcome=fuel<used?'Limit':want;
      const fault=typeof outcome==='string';
      expected.writeInt32LE(fault?0:Number(outcome),8*i);
      expected.writeUInt16LE(Math.min(used,fuel),8*i+4);
      expected.writeUInt16LE(fault?{Overflow:1,Division:2,Limit:3}[outcome]:0,8*i+6);
    }
    assert.equal(hash(expected),output,name);
  }
  const args=[join(__dirname,'win64-source.js'),'windows-x64',match?'--local-match':local?'--local-forms':allocated?'--allocated':four?'--four-sites':wide?'--wide-pairs':'--two-repeats'];
  if(opt)args.push('--optimize');
  const object=execFileSync(process.execPath,args,{input:source,timeout:10000});
  assert.equal(hash(object),digest,name);
  if(match)assert.deepEqual(object,require('./win64-source').compileMatch(source,'windows-x64',opt).object);
  else if(local)assert.deepEqual(object,require('./win64-source').compileLocal(source,'windows-x64',opt).object);
  if(allocated)assert.deepEqual(object,require('./win64-source').compileAllocated(source,'windows-x64',opt).object);
  if(four)assert.deepEqual(object,require('./win64-source').compileFour(source,'windows-x64',opt).object);
  const code=object.subarray(140,140+object.readUInt32LE(36));
  assert.equal(starts.length,mod.functions.length);
  assert.equal(starts[0],0);
  const bounds=[...starts,code.length];
  for(const [i,start] of starts.entries()){
    assert.equal(object.readUInt32LE(140+code.length+12*i),start);
    assert.equal(code.toString('hex',start,start+16),wide?'554881ec20010000488dac2420010000':'554881ece0000000488dac24e0000000');
    assert.equal(code.toString('hex',bounds[i+1]-9,bounds[i+1]),wide?'4881c4200100005dc3':'4881c4e00000005dc3');
  }
  return {name,object,code,starts,bounds,output};
});
const frames=fixtures.reduce((n,f)=>n+f.starts.length,0);
const asm=caller();
console.log(fixtures.length,'pinned objects,',frames,'frames, probe source',hash(asm));
if(!check)replay();

function replay(){
  const cwd=fs.mkdtempSync(join(require('node:os').tmpdir(),'rnabi-'));
  const env={...process.env};
  for(const key of Object.keys(env))if(/^(CL|_CL_|LINK|_LINK_)$/i.test(key))delete env[key];
  const run=(file,args)=>{
    try{return execFileSync(file,args,{cwd,env,timeout:15000});}
    catch(e){if(e.stdout&&!file.endsWith('probe.exe'))console.error(e.stdout.toString());throw e;}
  };
  const write=(file,b)=>fs.writeFileSync(join(cwd,file),b);
  try{
    write('host.c',fs.readFileSync(join(__dirname,'win64-abi.c')));
    write('caller.asm',asm);
    run('ml64.exe',['/nologo','/c','caller.asm']);
    const path=join(cwd,'probe.exe');
    for(const {name,object,code,starts,bounds,output} of fixtures){
      write('cases.h',(wide?'#define WIDE_FRAME 1\n':'')+'static const uint32_t fuels[]={'+budgets.join(',')+'};\n'+
        'static const uint32_t bounds[]={'+bounds.join(',')+'};\n');
      write('slots.obj',object);
      run('cl.exe',['/nologo','/W3','/WX','/O2','/MD','/c','host.c']);
      const link=()=>run('link.exe',['/nologo','/WX','/Brepro','/incremental:no','/opt:noref,noicf',
        '/machine:x64','/subsystem:console','/out:probe.exe','host.obj','caller.obj','slots.obj','kernel32.lib']);
      link();
      const pe=fs.readFileSync(path);
      linked(pe,code,starts,wide);
      if(wide)link();
      assert.deepEqual(fs.readFileSync(path),pe);
      const result=run(path,[]);
      assert.equal(result.length,8*budgets.length);
      assert.equal(hash(result),output,name);
      console.log(JSON.stringify({name,object:hash(object),pe:hash(pe),output,frames:starts.length}));
    }
    console.log(fixtures.length*budgets.length,'native canary calls,',7*frames,'Windows virtual unwinds matched');
  } finally {fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3});}
}
