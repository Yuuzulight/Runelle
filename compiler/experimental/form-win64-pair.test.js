'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {compile,compileAll}=require('./form-win64-pair');
const {assembly,host}=require('./form-win64-pair-proof');
const {objectText,masmText,linked}=require('./form-win64-proof');
const {pairInput3:model}=require('./form-ir');
const {variable}=require('./form-pair-input');
const {scanProbe}=require('./form-win64-host');
const groups=require('./form-pair-variable-cases');
const programs=groups.slice(0,2).map(g=>g.programs[0]);
const target='windows-x64';
const rows=[...groups[0].fields,[true,0,true,2147483647],
  [true,2147483647,true,1],[true,-2147483648,true,-2],Array(8).fill([true,-1]).flat()];
const budgets=[...Array.from({length:504},(_,i)=>i),9999,10000];
const calls=budgets.flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);
const predicate=groups[0].programs[1];
const renamed=predicate.replaceAll('Parcel','Entry').replaceAll('weight','amount');
const prefix=n=>Array(n).fill([true,42]).flat();
const checks=[...Array.from({length:9},(_,i)=>prefix(i)),
  [true,1],[true,0],[false,0],[true,0,false,0],[true,-1,true,0],[true,43,true,0],
  [true,-2147483648,true,0],[true,2147483647,true,0],[...prefix(7),true,0],
  [...prefix(7),true,43],Array(8).fill([false,-1]).flat()];
for(let i=0;i<7;i++) checks.push([...prefix(i),false,0,true,0]);
const fixtures=[
  ...programs.map(s=>({s,emit:compile,frames:rows,all:false})),
  ...[predicate,renamed].map(s=>({s,emit:compileAll,frames:checks,all:true}))
];
function record(xs,budget,all){
  const out=Buffer.alloc(144);
  out.fill(255,88);
  let spent=0,total=0;
  function charge(n){
    if(spent+n>budget){spent=budget;throw 'Limit';}
    spent+=n;
  }
  function add(x,y){
    const z=x+y;
    if((z|0)!==z) throw 'Overflow';
    return z;
  }
  let result;
  try {
    charge(6);
    for(let i=0;i<xs.length;i+=2){
      charge(xs[i+1]<0?53:51);
      out.writeUInt32LE(i/2+1,8);
      out.writeUInt32LE(Number(xs[i]),16+4*i);
      out.writeInt32LE(xs[i+1],20+4*i);
    }
    if(all){
      let value=true;
      for(let i=0;i<xs.length;i+=2){
        charge(3);
        if(!xs[i]){charge(1);value=false;break;}
        charge(6);
        const d=BigInt(xs[i+1]);
        if(!d)throw 'Division';
        if(42n/d<=0n){value=false;break;}
      }
      out.writeInt32LE(Number(value));result={value,spent};
    }else{
      charge(1);
      for(let i=0;i<xs.length;i+=2){
        charge(3);
        if(xs[i]){charge(6);total=add(total,add(xs[i+1],i/2));}
        else charge(1);
      }
      out.writeInt32LE(total);result={value:total,spent};
    }
  }catch(fault){
    assert(['Overflow','Division','Limit'].includes(fault));
    out.writeUInt16LE(fault==='Overflow'?1:fault==='Division'?2:3,6);
    result={fault,spent};
  }
  out.writeUInt16LE(spent,4);
  return {out,result};
}

test('PairInput3 Win64 exact source, host identity, shape and malformed transport',()=>{
  const [s,other]=programs,w=model.lower(s),codec=variable(s);
  assert.throws(()=>compile(s,w,'linux-x64'));
  assert.throws(()=>compile(other,w,target));
  for(const src of [...groups[0].programs.slice(1),...groups.slice(2).map(g=>g.programs[0]),
    s.replace('add(r.weight,i)','sub(r.weight,i)'),s.replace('16777216','16777215'),
    s.replace('fold(0','fold(1')])assert.throws(()=>compile(src,model.lower(src),target));
  const original=Buffer.from(codec.pack(true,-8)),copy=host(s,original);
  original.fill(0);
  assert.equal(copy.readInt32LE(16),-8);
  assert.throws(()=>host(other,copy));
  for(const at of [0,4,8,9,10,11,12,13,14,15,20,263]){
    const bad=Buffer.from(copy);bad[at]^=128;
    assert.throws(()=>host(s,bad));
    assert.throws(()=>codec.unpack(bad));
  }
  for(const n of [0,3,257,0xffffffff]){
    const bad=Buffer.from(copy);bad.writeUInt32LE(n,4);
    assert.throws(()=>host(s,bad));assert.throws(()=>codec.unpack(bad));
  }
  assert.throws(()=>host(s,copy.subarray(1)));
  assert.throws(()=>host(s,Buffer.from(new SharedArrayBuffer(264))));
});

test('PairInput3 all rejects alternate branches, aliases, layouts and substituted source',()=>{
  const file=fs.readFileSync(path.join(__dirname,'variable-all.runelle'),'utf8');
  assert.equal(file.replaceAll('\r\n','\n'),predicate+'\n');
  const w=model.lower(predicate);
  assert.throws(()=>compileAll(renamed,w,target));
  assert.throws(()=>compileAll(predicate,w,'linux-x64'));
  assert.throws(()=>host(renamed,Buffer.from(variable(predicate).pack(true,42))));
  for(const s of [programs[0],...groups[0].programs.slice(2),...groups.slice(2).map(g=>g.programs[0]),
    predicate.replace('div(42','div(41'),predicate.replace('else{false}','else{true}'),
    predicate.replace('lt(0','lt(1'),predicate.replace('r.weight','i')]){
    const other=model.lower(s);
    assert.throws(()=>compileAll(s,other,target),/Unsupported Win64/);
  }
  const bad=JSON.parse(w);bad[2].at(-1)[2][2][1]=3;
  assert.throws(()=>compileAll(predicate,JSON.stringify(bad),target));
});

test('PairInput3 Win64 all fuel cuts, ordered signed add and COFF mutations',()=>{
  let count=0;
  for(const {s,emit,frames,all} of fixtures){
    const w=model.lower(s),obj=emit(s,w,target),code=objectText(obj);
    assert.equal(code.length,all?251:252);
    if(!all) assert.equal(require('node:crypto').createHash('sha256').update(obj).digest('hex'),
      s===programs[0]?'88c631321fe656ec7e302607071060b5b281b4b5e8f120e719f1d78da841f464':
        '685bdf2ee7b52bc58a8471d29cbff38050455ac83920827977ffcb0fe3351c2c');
    for(let i=0;i<obj.length;i++){
      const bad=Buffer.from(obj);bad[i]^=1;
      assert.throws(()=>assert.deepEqual(objectText(bad),code));
    }
    for(const xs of frames){
      const f=host(s,Buffer.from(variable(s).pack(...xs))),evaluate=model.prepare(s,w,f);
      if(all){
        const {spent,...answer}=evaluate();
        const payload=f.subarray(8,8+f.readUInt32LE(4));
        let actual;
        try{actual={value:require('../../runelle/pure').run(s,payload)};}
        catch(e){actual={fault:e.detail.code};}
        assert.deepEqual(actual,answer);
      }
      for(const n of budgets){
        assert.deepEqual(evaluate(n),record(xs,n,all).result);
        count++;
      }
    }
  }
  console.log({modelRecords:count});
});

function tools(t){
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pair-win-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const file=n=>path.join(cwd,n);
  return {file,write:(n,b)=>fs.writeFileSync(file(n),b),read:n=>fs.readFileSync(file(n)),
    run:(tool,...args)=>execFileSync(tool,args,{cwd,windowsHide:true,timeout:20000})};
}

if(process.platform==='linux'&&process.arch==='x64')test('offline PairInput3 GNU assembly and PE32+ leaf, no Windows launch',t=>{
  const {write,read,run}=tools(t);
  for(const {s,emit} of fixtures){
    const obj=emit(s,model.lower(s),target),code=objectText(obj);
    write('ref.s',assembly(s,true));
    run('/usr/bin/as','--64','-o','ref.o','ref.s');
    assert.match(String(run('/usr/bin/readelf','-r','ref.o')),/There are no relocations/);
    run('/usr/bin/objcopy','-O','binary','-j','.text','ref.o','ref.bin');
    assert.deepEqual(code,read('ref.bin'));
    write('pair.obj',obj);
    run('/usr/bin/ld','-m','i386pep','--no-insert-timestamp','--disable-reloc-section',
      '--entry','formleaf','-Map','pair.map','-o','pair.exe','pair.obj');
    const pe=read('pair.exe'),map=String(read('pair.map'));
    const sym=[...map.matchAll(/^\s+0x([a-f0-9]{16})\s+formleaf\s*$/gm)];
    assert.equal(sym.length,1);
    const header=pe.readUInt32LE(60),opt=header+24;
    const entry=pe.readBigUInt64LE(opt+24)+BigInt(pe.readUInt32LE(opt+16));
    assert.equal(entry,BigInt('0x'+sym[0][1]));
    // GNU ld puts the only object at offset zero in section one.
    const row=' 0001:00000000 formleaf '+sym[0][1]+' f pair.obj\n';
    const pos=linked(pe,row,code);
    const bad=Buffer.from(pe);bad[pos+code.length-1]^=1;
    assert.throws(()=>linked(bad,row,code));
  }
});

if(process.platform==='win32'&&process.arch==='x64')test('native Windows PairInput3 ML64 LINK ABI and exact records',t=>{
  assert(!process.env.RUNELLE_LINK&&!process.env.RUNELLE_KERNEL32);
  const {link,lib}=require('../windows-toolchain').resolveWindowsToolchain();
  const ml=path.join(path.dirname(link),'ml64.exe');
  for(const p of [ml,link,lib])assert(path.isAbsolute(p)&&fs.statSync(p).isFile());
  const {file,write,read,run}=tools(t);
  const assemble=(name,src)=>{
    write(name+'.asm',src);
    run(ml,'/nologo','/c','/Fo'+name+'.obj',name+'.asm');
  };
  let count=0,serial=0,allRecords=0;
  for(const {s,emit,frames,all} of fixtures){
    const obj=emit(s,model.lower(s),target),code=objectText(obj);
    assemble('ref',assembly(s));
    assert.deepEqual(masmText(read('ref.obj')),code);
    write('pair.obj',obj);
    for(const xs of frames){
      const codec=variable(s),f=host(s,Buffer.from(codec.pack(...xs)));
      assert.deepEqual(codec.unpack(f).rows.flatMap(r=>Object.values(r)),xs);
      assemble('caller',scanProbe(f,calls,true));
      const name='leaf'+serial++;
      run(link,'/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64',
        '/incremental:no','/Brepro','/WX','/map:'+name+'.map','/out:'+name+'.exe','pair.obj','caller.obj',lib);
      const pe=read(name+'.exe'),map=String(read(name+'.map')),pos=linked(pe,map,code);
      const bad=Buffer.from(pe);bad[pos]^=1;
      assert.throws(()=>linked(bad,map,code));
      assert.throws(()=>linked(pe,map+map,code));
      const out=run(file(name+'.exe'));
      assert.equal(out.length,144*calls.length);
      for(const [i,b] of calls.entries()){
        assert.deepEqual(out.subarray(i*144,i*144+144),record(xs,Number(b&0xffffffffn),all).out);
        count++;
        if(all)allRecords++;
      }
    }
  }
  assert.equal(count-allRecords,38456);
  assert.equal(allRecords,2*checks.length*calls.length);
  console.log({nativeWindowsRecords:count,allRecords,linkedImages:serial});
});
