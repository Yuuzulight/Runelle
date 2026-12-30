'use strict';
// Offline only. There is deliberately no path to execute the linked PE.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {lower,verify}=require('../../scalar');
const {hash,trusted,corpus,programs,cuts,budgets,model}=require('./corpus');

const triple='x86_64-pc-windows-msvc';
const manifest=JSON.stringify({version:1,target:triple,home:32,align:16,leaves:[
  ['div','runelle_demo_div','Int32:ecx','Int32:edx','StatusResult:rax'],
  ['not','runelle_demo_not','Bool:cl','Bool:al']
]});
function check(ticket,arch) {
  assert.equal(arch,triple,'Target');
  assert.equal(ticket,manifest,'Denied');
}
const fixtures=[...corpus.map(({s})=>[s,budgets]),...programs.map(s=>[s,cuts])];
function caller() {
  check(manifest,triple);
  const out=['.intel_syntax noprefix','.text','.globl start'];
  function begin(name,size) {
    assert(size>=32 && size%16===8);
    out.push('.seh_proc '+name,name+':','sub rsp,'+size,'.seh_stackalloc '+size,'.seh_endprologue');
  }
  function end(size) {
    out.push('add rsp,'+size,'ret','.seh_endproc');
  }
  const sites=[];
  let records=0;
  begin('start',40);
  fixtures.forEach(([s,limits],i)=>{
    const expected=model(s,sites,limits);
    expected.forEach(({spent,result,trace},j)=>{
      const status=result.fault?{Overflow:1,Division:2,Limit:3}[result.fault]:0;
      const packed=(BigInt(Number(result.value??0)>>>0)<<32n)+BigInt(status);
      out.push('mov ecx,'+limits[j],'call case'+i,'mov r10,0x'+packed.toString(16),
        'mov r9d,'+(++records),'cmp rax,r10','jne mismatch','cmp edx,'+spent,
        'jne mismatch','cmp r8d,'+(trace|0),'jne mismatch');
    });
  });
  out.push('xor r9d,r9d','mismatch: mov eax,r9d');
  end(40);
  fixtures.forEach(([s],i)=>{
    const ir=lower(s);
    verify(ir);
    assert.equal(ir.length,1);
    const name='case'+i;
    begin(name,104);
    out.push('mov [rsp+32],ecx','mov QWORD PTR [rsp+36],0');
    let nodes=0,calls=0;
    function emit([op,type,value,args]) {
      const id=++nodes;
      assert(id<=15);
      const slot='DWORD PTR [rsp+'+(40+4*id)+']';
      const label=name+'_'+id;
      out.push('cmp DWORD PTR [rsp+32],0','je '+name+'limit',
        'dec DWORD PTR [rsp+32]','inc DWORD PTR [rsp+36]');
      if (op==='const') out.push('mov eax,'+value);
      else if (op==='if') {
        emit(args[0]);
        out.push('test eax,eax','jz '+label+'else');
        emit(args[1]);
        out.push('jmp '+label+'join',label+'else:');
        emit(args[2]);
        out.push(label+'join:');
      } else {
        assert(++calls<=8);
        assert(op==='not' && type==='Bool' && args.length===1 ||
          op==='div' && type==='Int' && args.length===2);
        const [x,y]=args.map(emit);
        out.push('mov ecx,'+x);
        if (op==='div') out.push('mov edx,'+y,'call runelle_demo_div');
        else out.push('call runelle_demo_not');
        out.push('shl DWORD PTR [rsp+40],4','or DWORD PTR [rsp+40],'+id);
        if (op==='div') out.push('test eax,eax','jz '+label+'ok',
          'cmp rax,2','ja '+name+'bad','jmp '+name+'done',label+'ok:','shr rax,32');
        else out.push('movzx eax,al','cmp eax,1','ja '+name+'bad');
      }
      out.push('mov '+slot+',eax');
      return slot;
    }
    emit(ir[0][2]);
    out.push('shl rax,32','jmp '+name+'done',name+'bad: mov eax,7','jmp '+name+'done',
      name+'limit: mov eax,3',name+'done: mov edx,[rsp+36]','mov r8d,[rsp+40]','pxor xmm0,xmm0');
    for (let k=32;k<96;k+=16) out.push('movdqa [rsp+'+k+'],xmm0');
    out.push('mov QWORD PTR [rsp+96],0');
    end(104);
  });
  assert.equal(records,301);
  return {assembly:out.join('\n')+'\n',sites,records};
}

function section(b,offset) {
  const name=b.toString('ascii',offset,offset+8).replace(/\0+$/,'');
  const at=b.readUInt32LE(offset+20),size=b.readUInt32LE(offset+16);
  assert(at+size<=b.length);
  return {name,data:b.subarray(at,at+size),rva:b.readUInt32LE(offset+12),
    length:b.readUInt32LE(offset+8),flags:b.readUInt32LE(offset+36)};
}
function coff(b) {
  assert.equal(b.readUInt16LE(0),0x8664);
  assert.equal(b.readUInt16LE(16),0);
  const text=section(b,20);
  assert.equal(text.name,'.text');
  return text.data;
}
function inspect(pe,ref,records) {
  const p=pe.readUInt32LE(60);
  assert.equal(pe.readUInt32LE(p),0x4550);
  assert.equal(pe.readUInt16LE(p+4),0x8664);
  assert.equal(pe.readUInt16LE(p+6),3);
  assert.equal(pe.readUInt16LE(p+20),240);
  const opt=p+24;
  assert.equal(pe.readUInt16LE(opt),0x20b);
  assert(pe.readUInt16LE(opt+70)&256); // NX
  assert.equal(pe.readUInt32LE(opt+108),16);
  for (let i=0;i<16;i++) if (i!==3) assert.equal(pe.readBigUInt64LE(opt+112+i*8),0n);
  const sections=[0,1,2].map(i=>section(pe,opt+240+i*40));
  assert.deepEqual(sections.map(s=>s.name),['.text','.rdata','.pdata']);
  const [text,unwind,table]=sections;
  assert.equal(text.flags,0x60000020);
  assert.equal(unwind.flags,0x40000040);
  assert.equal(table.flags,0x40000040);
  assert.equal(pe.readUInt32LE(opt+16),text.rva);
  assert.equal(pe.readUInt32LE(opt+136),table.rva);
  assert.equal(pe.readUInt32LE(opt+140),31*12);
  const code=text.data.subarray(0,text.length);
  assert.deepEqual(code.subarray(-ref.length),ref);
  const calls=[];
  let previous=0;
  for (let i=0;i<=30;i++) {
    const a=table.data.readUInt32LE(i*12)-text.rva;
    const b=table.data.readUInt32LE(i*12+4)-text.rva;
    const u=table.data.readUInt32LE(i*12+8)-unwind.rva;
    const frame=i?104:40;
    assert(a===previous && b>a && b<=code.length-ref.length && u>=0 && u+8<=unwind.length);
    assert.deepEqual([...unwind.data.subarray(u,u+8)],[1,4,1,0,4,((frame/8-1)<<4)|2,0,0]);
    assert.deepEqual([...code.subarray(a,a+4)],[0x48,0x83,0xec,frame]);
    assert.deepEqual([...code.subarray(b-5,b)],[0x48,0x83,0xc4,frame,0xc3]);
    if (i) for (const fuel of fixtures[i-1][1]) calls.push({target:a,fuel});
    previous=b;
  }
  assert.equal(calls.length,records);
  return {code,calls,base:text.rva+0x140000000,leaf:code.length-ref.length};
}
function routes({code,calls,base,leaf},sites,listing) {
  const lines=listing.split('\n').filter(line=>/\bcall\b/.test(line));
  assert.equal(lines.length,calls.length+sites.length);
  lines.forEach((line,i)=>{
    const pos=parseInt(line.trim(),16)-base;
    assert(pos>=0 && pos+5<=leaf);
    assert.equal(code[pos],0xe8);
    const expected=i<calls.length?calls[i].target:
      leaf+({runelle_demo_div:0,runelle_demo_not:48}[sites[i-calls.length].symbol]);
    assert.equal(pos+5+code.readInt32LE(pos+1),expected);
    if (i>=calls.length) {
      // Each load is mov ecx/edx,[rsp+disp8], above the 32-byte home area.
      let at=pos;
      if (expected===leaf) {
        at-=4;
        assert.deepEqual([...code.subarray(at,at+3)],[0x8b,0x54,0x24]);
        assert(validSlot(code[at+3]));
      }
      at-=4;
      assert.deepEqual([...code.subarray(at,at+3)],[0x8b,0x4c,0x24]);
      assert(validSlot(code[at+3]));
      if (expected===leaf) assert(code[at+3]<code[at+7]);
    } else {
      assert.equal(code[pos-5],0xb9);
      assert.equal(code.readUInt32LE(pos-4),calls[i].fuel);
    }
  });
}

function validSlot(n) {return n>=44 && n<=100 && n%4===0;}
const pins=Object.freeze({
  assembly:'83b5851022ad7c5fa0db60fff71fd8b5b64924517915a7dc5deef698502eae22',
  'div.obj':'b6495960f9a401e34c53336d4a336d2d51238d1cd2bb9ca217084a4a550d003f',
  'not.obj':'cdd61d034d834f2e8c22d296eb3ab91a09e7953e44525f3e9dde063d91fbacaf',
  'ref.obj':'81e26e45e64e547572d4c09895255ad3e6dd40e7987a4dee4bde057e0aa42fda',
  'caller.obj':'0d86f1fa076345aedb5c152627cee976ba582353c1651815fc11c6d23f0cea4a',
  image:'2ef6bb56e85107ea666e42c56b692adcb5a9840d51579ee459590d0fd5b320b1'
});
function gate(file,bytes) { assert.equal(hash(bytes),pins[file],'unqualified '+file); }

test('Win64 descriptor refuses other targets, ABI changes and extra authority',()=>{
  assert.throws(()=>check(manifest,'x86_64-unknown-linux-gnu'),/Target/);
  for (const edit of [m=>m.home=0,m=>m.align=8,m=>m.leaves.reverse(),
    m=>m.leaves[0][1]='other',m=>m.leaves[0][2]='Int32:edi',
    m=>m.leaves[1][2]='Ptr:rcx',m=>m.leaves[1][3]='Bool:eax',m=>m.library='extra']) {
    const bad=JSON.parse(manifest); edit(bad);
    assert.throws(()=>check(JSON.stringify(bad),triple),/Denied/);
  }
});

test('offline Win64 static objects and PE only',()=>{
  const {assembly,sites,records}=caller();
  gate('assembly',assembly);
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'offline-coff-'));
  const tool=(exe,args,input)=>execFileSync(exe,args,{cwd,input,timeout:10000,
    env:{PATH:process.env.PATH,LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH,LC_ALL:'C',TMPDIR:cwd}});
  const read=f=>fs.readFileSync(path.join(cwd,f));
  try {
    const div=trusted('leaf.c','ded8e3c2189cbef47e6dc89dfd6bdd4953eeabf35987d5fa45228751b7ccd510');
    const neg=trusted('negate.c','a39fa33fc2d311c63dec5b875349f995f66b393434b53627872be61649d3f03e');
    const ref=trusted('win-reference.s','7d0eaec65e7519a81051fca0bfd6bd1e1f2bf6df4c57e9e97792de14651f387b');
    for (const [file,input,c] of [['div.obj',div,true],['not.obj',neg,true],
      ['ref.obj',ref,false],['caller.obj',assembly,false]]) {
      tool('clang',['--target='+triple,'-c','-o',file,...(c?
        ['-std=c11','-ffreestanding','-Wall','-Werror','-O2','-x','c']:['-x','assembler']),'-'],input);
      const bytes=read(file);
      coff(bytes);
      bytes.writeUInt32LE(0,4); // Only COFF TimeDateStamp varies.
      gate(file,bytes);
      const bad=Buffer.from(bytes);
      coff(bad)[0]^=1;
      assert.throws(()=>gate(file,bad),/unqualified/);
      fs.writeFileSync(path.join(cwd,file),bytes);
    }
    const body=coff(read('ref.obj'));
    assert.deepEqual(body,Buffer.concat([coff(read('div.obj')),Buffer.alloc(3,0xcc),coff(read('not.obj'))]));
    for (const [file,...objects] of [['probe.exe','div.obj','not.obj'],['ref.exe','ref.obj']]) {
      tool('lld-link',['/entry:start','/nodefaultlib','/machine:x64','/subsystem:console','/timestamp:0',
        '/nxcompat','/out:'+file,'caller.obj',...objects]);
    }
    const pe=read('probe.exe');
    gate('image',pe);
    assert.deepEqual(pe,read('ref.exe'));
    const image=inspect(pe,body,records);
    const listing=String(tool('objdump',['-d','-Mintel','probe.exe']));
    routes(image,sites,listing);
    const opt=pe.readUInt32LE(60)+24;
    const text=pe.readUInt32LE(opt+240+20);
    const xdata=pe.readUInt32LE(opt+280+20);
    for (const at of [opt+120,text+3,xdata+5,text+image.leaf]) {
      const bad=Buffer.from(pe); bad[at]^=1;
      assert.throws(()=>gate('image',bad),/unqualified/);
      assert.throws(()=>inspect(bad,body,records));
    }
    const code=Buffer.from(image.code);
    code[10]^=1; // displacement of the first direct call after sub and mov
    assert.throws(()=>routes({...image,code},sites,listing));
    console.log({records,sites:sites.length,windowsRuns:0});
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
