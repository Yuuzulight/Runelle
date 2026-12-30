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
    if(all) assert.equal(require('node:crypto').createHash('sha256').update(obj).digest('hex'),
      s===predicate?'414139f2655ec8b277a06155a6e0ff31680ef006496c6d5a74d0abe460b9eb1f':
        '0a2b42273bccca50c19ba8461d84cc9cdfff884a1f755868a5d4ebcb9bf6c104');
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

const {pairInput2:mapModel}=require('./form-ir');
const {derive}=require('./form-pair-input');
const {compileMap}=require('./form-win64-pair');
const {hostMap}=require('./form-win64-pair-proof');
const maps=require('./form-pair-derived-cases');
const parcel=maps[0].programs[0];
const ticket=maps[1].programs[0];
const longName=parcel.replaceAll('Parcel','CalibratedMeasure');
const mapFrames=[...maps[0].fields,[true,2147483647,true,1],[false,2147483647,false,2147483647],
  [true,-1,true,-2],[true,0,true,2147483647],[true,2147483647,false,2147483647]];
const mapCases=[parcel,ticket,longName].map(s=>({s,emit:compileMap,frames:mapFrames}));
const mapBudgets=[...Array.from({length:143},(_,i)=>i),9999,10000];
const mapCalls=mapBudgets.flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);

function mapRecord(xs,budget,wide=false){
  const out=Buffer.alloc(144),n=xs.length/2,scores=[];
  out.fill(255,88);
  let spent=0,result;
  function charge(visits){
    if(spent+visits>budget){spent=budget;throw 'Limit';}
    spent+=visits;
  }
  function checked(v){
    if(v!==BigInt.asIntN(32,v))throw 'Overflow';
    return v;
  }
  try{
    if(wide){
      charge(7);
      for(let i=0;i<n;i++)charge(xs[i*2+1]<0?53:51);
    }else{
      charge(6); // total call, map, rows call, count byte and its two operands
      charge(4); // first condition
      if(n)charge(4);
      charge(1); // empty constructor
      for(let i=0;i<n;i++)charge(46+(xs[i*2+1]<0?2:0));
    }
    for(let i=0;i<n;i++){
      charge(3);
      const active=xs[i*2];
      charge(active?4:1);
      const score=active?checked(BigInt(xs[i*2+1])+BigInt(i)):0n;
      scores.push(score);
      out.writeInt32LE(Number(score),16+8*i);
      out.writeUInt32LE(scores.length,8);
    }
    let value;
    if(wide){
      charge(1);
      let sum=0n;
      for(const score of scores){charge(3);sum=checked(sum+score);}
      value=Number(sum);
    }else{
      charge(5);
      if(n)charge(5);
      charge([1,3,7][n]);
      value=Number(checked(scores.reduce((a,b)=>a+b,0n)));
    }
    result={value,spent};
    out.writeInt32LE(value);
  }catch(fault){
    assert(['Limit','Overflow'].includes(fault));
    out.writeUInt16LE(fault==='Overflow'?1:3,6);
    result={fault,spent};
  }
  out.writeUInt16LE(spent,4);
  return {out,result};
}

test('PairInput2 indexed map ordered faults, full model and owned destination',()=>{
  let count=0;
  for(const {s,frames} of mapCases){
    const w=mapModel.lower(s),c=derive(s),obj=compileMap(s,w,target),code=objectText(obj);
    assert.equal(require('node:crypto').createHash('sha256').update(obj).digest('hex'),
      s===longName?'59d4c345353b0f9a0037d570122d300e2ea09fae73d725267b3c5c52f49b09b7':
      '5eee52ff2b3d3919a38897a24f84b464a558d0562b7394485c0db991005ebea1');
    assert.equal(code.length,c.tag+20<=127?251:254);
    for(let i=0;i<obj.length;i++){
      const bad=Buffer.from(obj);bad[i]^=1;
      assert.throws(()=>assert.deepEqual(objectText(bad),code));
    }
    for(const xs of frames){
      const raw=Buffer.from(c.pack(...xs)),f=hostMap(s,raw);
      raw.fill(255);
      const evaluate=mapModel.prepare(s,w,f);
      const payload=f.subarray(8,8+f.readUInt32LE(4));
      let actual;
      try{actual={value:require('../../runelle/pure').run(s,payload)};}
      catch(e){actual={fault:e.detail.code};}
      const {spent,...answer}=evaluate();
      assert.deepEqual(actual,answer);
      for(const n of mapBudgets){
        assert.deepEqual(evaluate(n),mapRecord(xs,n).result);
        count++;
      }
    }
  }
  console.log({mapModelRecords:count});
});

test('PairInput2 map refuses wrong nominal, padding, target, width and callbacks',()=>{
  const w=mapModel.lower(parcel),c=derive(parcel),f=Buffer.from(c.pack(true,1));
  assert.throws(()=>compileMap(ticket,w,target));
  assert.throws(()=>compileMap(parcel,w,'linux-x64'));
  assert.throws(()=>compileMap(programs[0],model.lower(programs[0]),target));
  assert.throws(()=>hostMap(ticket,f));
  assert.throws(()=>hostMap(parcel,Buffer.from(variable(programs[0]).pack(true,1))));
  for(const src of [maps[0].programs[1],maps[2].programs[0],maps[3].programs[0],
    parcel.replace('add(r.weight,i)','add(r.weight,1)'),parcel.replace('xs.at(1)','xs.at(0)'),
    parcel.replace('parcel(12)','parcel(4)'),parcel.replace('else{0}','else{1}')]){
    const other=mapModel.lower(src);
    assert.throws(()=>compileMap(src,other,target),/Unsupported Win64/);
  }
  for(const at of [0,4,8,9,10,11,12,15,20,27,28,263]){
    const bad=Buffer.from(f);bad[at]^=128;
    assert.throws(()=>hostMap(parcel,bad));
    assert.throws(()=>c.unpack(bad));
  }
});

function tools(t){
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pair-win-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const file=n=>path.join(cwd,n);
  return {file,write:(n,b)=>fs.writeFileSync(file(n),b),read:n=>fs.readFileSync(file(n)),
    run:(tool,...args)=>execFileSync(tool,args,{cwd,windowsHide:true,timeout:20000})};
}

const map8=require('./form-pair-map8');
const {map8:bind8}=require('./form-pair-input');
const {compileMap8,compileLinux}=require('./form-map8-native');
const batch=require('./form-pair-map8-cases');
const expanded=batch.programs.map(s=>({s,frames:batch.rows,emit:compileMap8}));
const cuts=[...Array.from({length:513},(_,i)=>i),9999,10000];
const calls8=cuts.flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);

test('PairMap8 eager scores before checked fold, every fuel cut and hosted thresholds',()=>{
  compareTransform(expanded,map8,bind8,compileMap8,compileLinux,cuts,(xs,n)=>mapRecord(xs,n,true));
});

const filter8=map8.filter8;
const {filter8:bindFilter}=require('./form-pair-input');
const {filterWindows,filterLinux}=require('./form-map8-native');
const filtered=require('./form-pair-filter8-cases');
const filterCases=filtered.programs.map(s=>({s,frames:filtered.rows,emit:filterWindows}));
const filterCuts=[...Array.from({length:537},(_,i)=>i),9999,10000];
const filterCalls=filterCuts.flatMap(n=>[BigInt(n),0xabcdefff00000000n+BigInt(n)]);

// Independent ordered BigInt oracle including the entire private destination.
function filterRecord(xs,budget){
  const out=Buffer.alloc(144),kept=[];
  out.fill(255,88);
  let spent=0,result;
  function visit(k){
    spent+=k;
    if(spent>budget){spent=budget;throw 'Limit';}
  }
  function checked(x){
    if(x!==BigInt.asIntN(32,x))throw 'Overflow';
    return x;
  }
  try{
    visit(7);
    for(let j=1;j<xs.length;j+=2)visit(xs[j]<0?53:51);
    for(let j=0;j<xs.length;j+=2){
      visit(3);
      if(!xs[j]){visit(1);continue;}
      visit(6);
      if(checked(BigInt(xs[j+1])+BigInt(j/2))<=0n)continue;
      const dst=16+kept.length*8;
      out.writeUInt32LE(1,dst);
      out.writeInt32LE(xs[j+1],dst+4);
      kept.push(BigInt(xs[j+1]));
      out.writeUInt32LE(kept.length,8);
    }
    visit(1);
    let sum=0n;
    for(const x of kept){visit(4);sum=checked(sum+x);}
    result={value:Number(sum),spent};
    out.writeInt32LE(result.value);
  }catch(fault){
    assert(['Limit','Overflow'].includes(fault));
    out.writeUInt16LE(fault==='Overflow'?1:3,6);
    result={fault,spent};
  }
  out.writeUInt16LE(spent,4);
  return {out,result};
}

test('PairFilter8 refuses changed operation, type, envelope and nominal substitutions',()=>{
  const [s,other]=filtered.programs,w=filter8.lower(s),c=bindFilter(s);
  for(const [a,b] of [['add(r.weight,i)','add(r.weight,1)'],['add(a,r.weight)','add(a,i)'],
    ['lt(0','lt(1'],['else{false}','else{true}'],['fold(0','fold(1'],['mul(i,8)','mul(i,7)'],
    ['Parcel,8','Parcel,7'],['active:Bool,weight:Int','weight:Int,active:Bool']]){
    assert.throws(()=>filter8.lower(s.replace(a,b)));
  }
  assert.throws(()=>map8.lower(s));
  assert.throws(()=>filter8.lower(batch.programs[0]));
  for(const bad of [w+' ',filter8.lower(other),map8.lower(batch.programs[0]),
    w.replace('"filter",4','"filter",5'),w.replace('"field",1','"field",0')]){
    assert.throws(()=>filterWindows(s,bad,target));
    assert.throws(()=>filterLinux(s,bad,'linux-x64'));
  }
  assert.throws(()=>filterWindows(s,w,'linux-x64'));
  assert.throws(()=>filterLinux(s,w,target));
  assert.throws(()=>c.pack(...Array(9).fill([true,1]).flat()));
  for(const xs of filtered.rows){
    const frame=Buffer.from(c.pack(...xs));
    assert.deepEqual(c.pack(...xs),bind8(batch.programs[0]).pack(...xs));
    const reject=f=>{
      assert.throws(()=>host(s,f));
      assert.throws(()=>filter8.prepare(s,w,f));
    };
    reject(Buffer.from(bindFilter(other).pack(...xs)));
    reject(frame.subarray(0,263));
    for(const i of [0,4,8,9,10,11,12+4*xs.length,263,...Array.from({length:xs.length/2},(_,j)=>12+8*j)]){
      const bad=Buffer.from(frame);bad[i]^=128;reject(bad);
    }
  }
  const evaluate=filter8.prepare(s,w,c.pack(true,2147483647,true,1,true,2147483647));
  assert.deepEqual(evaluate(),{fault:'Overflow',spent:187});
  assert.deepEqual(evaluate(186),{fault:'Limit',spent:186});
  for(const n of [-1,1.5,10001])assert.throws(()=>evaluate(n));
});

test('PairFilter8 eager stable selection and checked total through all fuel cuts',()=>{
  compareTransform(filterCases,filter8,bindFilter,filterWindows,filterLinux,filterCuts,filterRecord);
});

function compareTransform(cases,ir,codecFor,windows,linux,budgets,oracle){
  let count=0;
  for(const {s,frames} of cases){
    const w=ir.lower(s),codec=codecFor(s),obj=windows(s,w,target),code=objectText(obj);
    const elf=linux(s,w,'linux-x64');
    if(ir===map8){
      const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
      assert.equal(hash(obj),'888888fc9e65d194dadebfa2f03afb00529534623a8ea3c53783889c0d91f7e7');
      assert.equal(hash(elf),'51379a87a06a2e3240afce3d45ab8a0409576722131e6550962b230c1a05cef7');
    }
    assert.equal(code.length,ir===map8?255:254);
    assert.deepEqual(elf.subarray(480+66),code);
    for(let i=0;i<obj.length;i++){
      const bad=Buffer.from(obj);bad[i]^=1;
      assert.throws(()=>assert.deepEqual(objectText(bad),code));
    }
    for(const xs of frames){
      const raw=Buffer.from(codec.pack(...xs)),f=host(s,raw);
      const evaluate=ir.prepare(s,w,f),payload=Buffer.from(f.subarray(8,8+f.readUInt32LE(4)));
      raw.fill(255);f.fill(255);
      const {spent,...answer}=evaluate();
      for(const fuel of [spent-1,spent,10000]){
        const offset=s.lastIndexOf('return');
        const entry=fuel===10000?s:s.slice(0,offset)+'fn pad(x:Bool,i:Int)->Bool{return x}\n'+
          'return if repeat('+(9996-fuel)+',true,pad){'+s.slice(offset+6)+'}else{0}';
        let actual;
        try{actual={value:require('../../runelle/pure').run(entry,payload)};}
        catch(e){actual={fault:e.detail.code};}
        assert.deepEqual(actual,fuel<spent?{fault:'Limit'}:answer);
      }
      for(const n of budgets){
        assert.deepEqual(evaluate(n),oracle(xs,n).result);
        count++;
      }
    }
  }
  assert.equal(count,cases.length*cases[0].frames.length*budgets.length);
  console.log(ir===map8?{map8ModelRecords:count}:{filter8ModelRecords:count});
}

test('PairMap8 rejects changed indices, callbacks, bindings, lengths and nominal substitutions',()=>{
  const [s,other]=batch.programs,w=map8.lower(s),c=bind8(s);
  for(const [a,b] of [['add(r.weight,i)','add(r.weight,1)'],['add(a,v)','add(a,i)'],
    ['fold(0','fold(1'],['mul(i,8)','mul(i,7)'],['Parcel,8','Parcel,7'],['Int,8','Int,7'],
    ['byte(input(),3)','byte(input(),2)'],['else{0}','else{1}'],['add(atByte,3)','add(atByte,2)'],
    ['active:Bool,weight:Int','weight:Int,active:Bool']]){
    assert.throws(()=>map8.lower(s.replace(a,b)));
  }
  for(const bad of [w+' ',map8.lower(other),w.replace('"fold",5','"fold",4'),w.replace('"field",1','"field",0')]){
    assert.throws(()=>compileMap8(s,bad,target));
    assert.throws(()=>compileLinux(s,bad,'linux-x64'));
  }
  assert.throws(()=>compileMap8(s,w,'linux-x64'));
  assert.throws(()=>compileLinux(s,w,target));
  assert.throws(()=>c.pack(...Array(9).fill([true,0]).flat()));
  for(const xs of batch.rows){
    const f=Buffer.from(c.pack(...xs)),end=12+4*xs.length;
    const reject=b=>{
      assert.throws(()=>host(s,b));
      assert.throws(()=>map8.prepare(s,w,b));
    };
    reject(Buffer.from(bind8(other).pack(...xs)));
    reject(f.subarray(0,263));
    for(const i of [0,4,8,9,10,11,end,263,...Array.from({length:xs.length/2},(_,j)=>12+8*j)]){
      const bad=Buffer.from(f);bad[i]^=128;reject(bad);
    }
  }
  const evaluate=map8.prepare(s,w,c.pack(true,2147483647,true,1,true,2147483647));
  assert.deepEqual(evaluate(),{fault:'Overflow',spent:181});
  assert.deepEqual(evaluate(180),{fault:'Limit',spent:180});
  for(const n of [-1,1.5,10001])assert.throws(()=>evaluate(n));
});

for(const profile of [
  {name:'PairFilter8',cases:filterCases,ir:filter8,codecFor:bindFilter,admit:host,inputs:filterCalls,
    oracle:filterRecord,asm:require('./form-win64-pair-proof').filterAssembly},
  {name:'PairMap8',cases:expanded,ir:map8,codecFor:bind8,admit:host,inputs:calls8,
    oracle:(xs,b)=>mapRecord(xs,b,true),asm:require('./form-win64-pair-proof').map8Assembly},
  {name:'PairInput3',cases:fixtures,ir:model,codecFor:variable,admit:host,inputs:calls,oracle:record},
  {name:'PairInput2 map',cases:mapCases,ir:mapModel,codecFor:derive,admit:hostMap,inputs:mapCalls,oracle:mapRecord}
]) register(profile);

function register({name:profile,cases,ir,codecFor,admit,inputs,oracle,asm=assembly}){
if(process.platform==='linux'&&process.arch==='x64')test('offline '+profile+' GNU assembly and PE32+ leaf, no Windows launch',t=>{
  const {write,read,run}=tools(t);
  for(const {s,emit} of cases){
    const obj=emit(s,ir.lower(s),target),code=objectText(obj);
    write('ref.s',asm(s,true));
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

if(process.platform==='win32'&&process.arch==='x64')test('native Windows '+profile+' ML64 LINK ABI and exact records',t=>{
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
  for(const {s,emit,frames,all} of cases){
    const obj=emit(s,ir.lower(s),target),code=objectText(obj);
    assemble('ref',asm(s));
    assert.deepEqual(masmText(read('ref.obj')),code);
    write('pair.obj',obj);
    for(const xs of frames){
      const codec=codecFor(s),f=admit(s,Buffer.from(codec.pack(...xs)));
      assert.deepEqual(codec.unpack(f).rows.flatMap(r=>Object.values(r)),xs);
      assemble('caller',scanProbe(f,inputs,true));
      const name='leaf'+serial++;
      run(link,'/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64',
        '/incremental:no','/Brepro','/WX','/map:'+name+'.map','/out:'+name+'.exe','pair.obj','caller.obj',lib);
      const pe=read(name+'.exe'),map=String(read(name+'.map')),pos=linked(pe,map,code);
      const bad=Buffer.from(pe);bad[pos]^=1;
      assert.throws(()=>linked(bad,map,code));
      assert.throws(()=>linked(pe,map+map,code));
      const out=run(file(name+'.exe'));
      assert.equal(out.length,144*inputs.length);
      for(const [i,b] of inputs.entries()){
        assert.deepEqual(out.subarray(i*144,i*144+144),oracle(xs,Number(b&0xffffffffn),all).out);
        count++;
        if(all)allRecords++;
      }
    }
  }
  if(ir===filter8){
    assert.equal(count,filterCases.length*filtered.rows.length*filterCalls.length);
    console.log({nativeFilter8Records:count,linkedImages:serial});
    return;
  }
  if(ir===map8){
    assert.equal(count,expanded.length*batch.rows.length*calls8.length);
    console.log({nativeMap8Records:count,linkedImages:serial});
    return;
  }
  if(ir===mapModel){
    assert.equal(count,mapCases.length*mapFrames.length*mapCalls.length);
    console.log({nativeMapRecords:count,linkedImages:serial});
    return;
  }
  assert.equal(count-allRecords,38456);
  assert.equal(allRecords,2*checks.length*calls.length);
  console.log({nativeWindowsRecords:count,allRecords,linkedImages:serial});
});
}
