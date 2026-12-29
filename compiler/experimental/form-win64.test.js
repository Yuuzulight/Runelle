'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {prepare,lower}=require('./form-ir');
const {decode}=require('./form-layout');
const {compileProjection}=require('./form-win64');
const {reference,objectText,masmText,linked}=require('./form-win64-proof');
const {probe,inputs}=require('./form-win64-host');
const cases=require('./form-win64-cases');
const target='windows-x64';

function slots(f,budget){
  // Independent mathematical values including partially built slots.
  const lanes=[0,0,0,0],out=Buffer.alloc(24);
  let visits=2,tag=0;
  for(const [i,v] of f.values.entries()){
    visits+=Array.isArray(v)?3:1;
    if(visits>budget){tag=3;visits=budget;break;}
    let x;
    if(Array.isArray(v)){
      const a=BigInt(v[1]),b=BigInt(v[2]);
      if(v[0]==='div'&&!b){tag=2;break;}
      x=({add:()=>a+b,sub:()=>a-b,mul:()=>a*b,div:()=>a/b})[v[0]]();
      if(BigInt.asIntN(32,x)!==x){tag=1;break;}
    }else x=BigInt(v);
    lanes[i]=Number(x);
  }
  for(const [i,n] of lanes.entries())out.writeInt32LE(n,8+4*i);
  if(!tag)out.writeInt32LE(lanes[f.lane]);
  out.writeUInt16LE(visits,4);out.writeUInt16LE(tag,6);
  return out;
}
function checkRecord(f,record,fuel,model){
  assert.deepEqual(record,slots(f,fuel));
  const values=decode(f.source,f.name,f.name,record.subarray(8));
  const spent=record.readUInt16LE(4),tag=record.readUInt16LE(6);
  const got=tag?{fault:['','Overflow','Division','Limit'][tag],spent}:{value:values[f.lane],spent};
  assert.deepEqual(got,model(fuel));
}
test('Win64 projection binds Slots1, result, field order, source and fuel',()=>{
  assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-catalyst.runelle'),'utf8'),
    cases[0].source+'\n');
  assert.equal(cases.length,20);
  for(const f of cases){
    const s=f.source,w=lower(s),model=prepare(s,w);
    const obj=compileProjection(s,w,target);
    assert.deepEqual(obj,compileProjection(s,w,target));
    assert.equal(obj.type,typeof f.values[f.lane]==='boolean'?'Bool':'Int');
    const text=objectText(obj.object);
    for(const p of [0,2,4,8,12,16,20,36,40,44,52,56,60+text.length,obj.object.length-1]){
      const bad=Buffer.from(obj.object);bad[p]^=1;
      assert.throws(()=>objectText(bad),assert.AssertionError);
    }
    for(const b of inputs){
      const fuel=Number(BigInt.asUintN(32,b));
      checkRecord(f,slots(f,fuel),fuel,model);
    }
    const {spent,...outcome}=model(10000);
    const {run}=require('../../runelle/pure');
    if(outcome.fault)assert.throws(()=>run(s),e=>e.detail?.code===outcome.fault);
    else assert.equal(run(s),outcome.value);
    assert.equal(model(spent-1).fault,'Limit');
    assert.deepEqual(model(spent),model(10000));
    assert.throws(()=>require('../scalar').lower(s),e=>e.detail?.code==='UnsupportedData');
    assert.throws(()=>require('./linux-x64').compile(s,'linux-x64'),e=>e.detail?.code==='UnsupportedData');
    assert.throws(()=>require('./form-native').compile(s,w,target),/Unsupported target/);
  }
});

test('Windows leaf rejects other profiles and malformed or unbound wire',()=>{
  const s=cases[0].source,w=lower(s);
  for(const t of [undefined,'linux-x64','win32-x64','windows-arm64','darwin-x64'])
    assert.throws(()=>compileProjection(s,w,t),/Unsupported target/);
  for(const bad of [w+' ',w.replace('250','249'),w.replace('"Catalyst",0','"Catalyst",2'),{},null])
    assert.throws(()=>compileProjection(s,bad,target));
  for(const body of ['if true {S(1)} else {S(2)}.x','S(add(add(1,2),3)).x',
      'S(1).x']){
    const source='program struct S(x:Int) '+(body==='S(1).x'?
      'fn f(x:Int,i:Int)->Int{return add(x,i)} ':'')+'return '+body;
    const wire=lower(source);
    assert.throws(()=>compileProjection(source,wire,target),/Unsupported Win64 projection/);
  }
  const repeat='program struct S(x:Int) fn f(x:Int,i:Int)->Int{return add(x,i)} return S(repeat(2,0,f)).x';
  assert.throws(()=>lower(repeat),/UnsupportedFormProfile/);
  const tail='program struct P(x:Int,y:Int) return P(div(7,0),add(2,add(3,4))).x';
  assert.throws(()=>compileProjection(tail,lower(tail),target),/Unsupported Win64 projection/);
  const wide='program struct P(a:Int,b:Int,c:Int,d:Int,e:Int) return P(1,2,3,4,5).e';
  assert.throws(()=>compileProjection(wide,lower(wide),target),/Invalid form layout/);
  const {full}=require('./form-text-cases');
  const wire=require('./form-ir').moduleText.lower(full);
  assert.throws(()=>compileProjection(full,wire,target));
  assert.throws(()=>require('./form-native').compileText(full,wire,target),/Unsupported target/);
});

if(process.platform==='win32'&&process.arch==='x64')test('Win64 fixed projection MASM, linked PE, slots and ABI',()=>{
  const {link,lib}=require('../windows-toolchain').resolveWindowsToolchain();
  const ml=path.join(path.dirname(link),'ml64.exe');
  for(const p of [link,lib,ml])assert(path.isAbsolute(p)&&fs.statSync(p).isFile());
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'slots-win-'));
  const tool=(file,args)=>execFileSync(file,args,{cwd,windowsHide:true,timeout:20000,maxBuffer:1024*1024});
  const read=n=>fs.readFileSync(path.join(cwd,n));
  function assemble(name,source){
    fs.writeFileSync(path.join(cwd,name+'.asm'),source);
    tool(ml,['/nologo','/c','/Fo'+name+'.obj',name+'.asm']);
  }
  try{
    assemble('host',probe());
    for(const [i,f] of cases.entries()){
      const s=f.source,w=lower(s),model=prepare(s,w);
      const {object}=compileProjection(s,w,target),code=objectText(object);
      assemble('ref',reference(f));
      const witness=masmText(read('ref.obj'));
      assert.deepEqual(code,witness,'independent ML64 bytes '+s);
      for(const offset of [5,22,code.length-1]){
        const damaged=Buffer.from(object);damaged[60+offset]^=1;
        assert.throws(()=>assert.deepEqual(objectText(damaged),witness),assert.AssertionError);
      }
      const name='case'+i;
      fs.writeFileSync(path.join(cwd,name+'.obj'),object);
      tool(link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64',
        '/incremental:no','/Brepro','/WX','/map:'+name+'.map','/out:'+name+'.exe',name+'.obj','host.obj',lib]);
      const pe=read(name+'.exe'),map=read(name+'.map').toString('utf8');
      const pos=linked(pe,map,code);
      const bad=Buffer.from(pe);bad[pos]^=1;
      assert.throws(()=>linked(bad,map,code),assert.AssertionError);
      assert.throws(()=>linked(pe,map+map,code),assert.AssertionError);
      // Only the original, verified executable from this fixed fixture.
      const out=tool(path.join(cwd,name+'.exe'),[]);
      assert.equal(out.length,24*inputs.length);
      for(const [j,b] of inputs.entries())
        checkRecord(f,out.subarray(24*j,24*j+24),Number(BigInt.asUintN(32,b)),model);
    }
    console.log(cases.length,'Win64 verified projections,',cases.length*inputs.length,'native ABI records');
  }finally{fs.rmSync(cwd,{recursive:true,force:true});}
});
