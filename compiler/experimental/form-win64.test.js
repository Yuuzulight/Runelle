'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {prepare,lower}=require('./form-ir');
const {decode}=require('./form-layout');
const {compileProjection,compileTransfer}=require('./form-win64');
const {reference,objectText,masmText,linked}=require('./form-win64-proof');
const {blocks,invalidFrames,budgets,blockReference,blockRecord,checkBlock,block}=require('./form-win64-block');
const {digits,invalidDigits,digitBudgets,digitReference,digitRecord,checkDigits}=require('./form-win64-digits');
const {combines,invalidCombines,combineBudgets,foldReference,combineRecord,checkCombine}=require('./form-win64-combine');
const {scans,invalidScans,scanReference,scanRecord,checkScan}=require('./form-win64-scan');
const {encode,decode:decodeFrame}=require('./form-input');
const {moduleInput,sixteen}=require('./form-ir');
const {wide,wideInputs,wideReference}=require('./form-win64-wide');
const {wideProbe,blockProbe,digitProbe,combineProbe,scanProbe}=require('./form-win64-host');
const {compileBoundedMap,compileWideMap,compileByteBlock,compileDigitMap,compileCombine,compileScan}=require('./form-win64');
const {fixture,mapped}=require('./form-win64-map-cases');
const {mapRecord,mapReference,checkMap}=require('./form-win64-map-proof');
const {probe,inputs,mapInputs}=require('./form-win64-host');
const cases=require('./form-win64-cases');
const transfers=require('./form-win64-transfer-cases');
const all=cases.concat(transfers);
const {texts,invalidTexts,textRecord,checkText,checkTemplate,firstReference,textReference}=require('./form-win64-text');
const {textProbe}=require('./form-win64-host');
const {compileWordScan,compileWordStatistics,compileStatistics,compileFusedStatistics,compileFusedScan}=require('./form-win64');
const {moduleText}=require('./form-ir');
const target='windows-x64';
const {schedule}=require('./form-win64-scan');
const fused=scans.concat(invalidScans,texts.filter(f=>!f.values),invalidTexts)
  .map(f=>({...f,fused:true}));
// Different library constants, callback names, offsets and lengths.
// Include the largest possible per-block delta and both LEA encodings.
for(const [lo,hi,input] of [[0,16,Buffer.alloc(256,15)],[65,81,Buffer.from('A@POQBPA01234567N')],
  [239,255,Buffer.from([0,238,239,240,254,255])],[128,129,Buffer.alloc(16,128)]]){
  const source=scans.find(f=>f.field==='sum').source.replace('c,48,58','c,'+lo+','+hi)
    .replace('sub(s.code,48)','sub(s.code,'+lo+')').replaceAll('readNext','sampleNext');
  const {checkpoints,cuts}=schedule(input,lo,hi);
  fused.push({fused:true,lo,hi,scan:true,field:'sum',input,source,checkpoints,cuts,batch:cuts.map(BigInt)});
}
const words=fused.map(f=>({...f,words:true}));
// Corrupt each byte of a word, then the first peeled byte and last byte.
for(const [n,offset] of [...Array.from({length:8},(_,i)=>[7,8+i]),[249,249],[255,255],[0,255]]){
  const input=Buffer.alloc(n,255),invalidFrame=Buffer.from(encode(input));
  invalidFrame[8+offset]=128;
  words.push({...invalidScans[0],input,invalidFrame,fused:true,words:true,batch:[0n,1n,10000n]});
}


function slots(f,budget){
  // Independent mathematical values including partially built slots.
  const lanes=[0,0,0,0],out=Buffer.alloc(24);
  let visits=2,tag=0;
  let argument;
  const nodes=f.transfer?f.values.concat([f.transfer.arg]):f.values;
  for(const [i,v] of nodes.entries()){
    visits+=Array.isArray(v)?3:1;
    if(visits>budget){tag=3;visits=budget;break;}
    let x;
    if(Array.isArray(v)){
      const a=BigInt(v[1]),b=BigInt(v[2]);
      if(v[0]==='div'&&!b){tag=2;break;}
      x=({add:()=>a+b,sub:()=>a-b,mul:()=>a*b,div:()=>a/b})[v[0]]();
      if(BigInt.asIntN(32,x)!==x){tag=1;break;}
    }else x=BigInt(v);
    if(i<f.values.length)lanes[i]=Number(x);
    else argument=x;
  }
  for(const [i,n] of lanes.entries())out.writeInt32LE(n,8+4*i);
  let value=BigInt(lanes[f.lane]);
  if(!tag&&f.transfer){
    visits+=4;
    if(visits>budget){tag=3;visits=budget;}
    else{
      value-=f.transfer.rhs==='index'?argument:BigInt(f.transfer.rhs);
      if(BigInt.asIntN(32,value)!==value)tag=1;
    }
  }
  if(!tag)out.writeInt32LE(Number(value));
  out.writeUInt16LE(visits,4);out.writeUInt16LE(tag,6);
  return out;
}
function checkRecord(f,record,fuel,model){
  assert.deepEqual(record,slots(f,fuel));
  const values=decode(f.source,f.name,f.name,record.subarray(8));
  const spent=record.readUInt16LE(4),tag=record.readUInt16LE(6);
  if(!tag&&!f.transfer)assert.equal(record.readInt32LE(),Number(values[f.lane]));
  const got=tag?{fault:['','Overflow','Division','Limit'][tag],spent}:{value:f.transfer?record.readInt32LE():values[f.lane],spent};
  assert.deepEqual(got,model(fuel));
}
test('Win64 projection binds Slots1, result, field order, source and fuel',()=>{
  assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-catalyst.runelle'),'utf8'),
    cases[0].source+'\n');
  assert.equal(cases.length,20);
  assert.equal(transfers.length,28);
  for(const f of all){
    const compile=f.transfer?compileTransfer:compileProjection;
    const s=f.source,w=lower(s),model=prepare(s,w);
    const obj=compile(s,w,target);
    assert.deepEqual(obj,compile(s,w,target));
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
    assemble('maphost',probe(true));
    const invalid=[17,0xffffffff].map(length=>({...wide[0],invalid:length}));
    for(const [i,f] of all.concat(mapped,wide,invalid,blocks,invalidFrames,digits,invalidDigits,combines,invalidCombines,scans,invalidScans,texts,invalidTexts,fused,words).entries()){
      const reader=f.input!==undefined;
      const full=i>=all.length+mapped.length;
      const mapping=i>=all.length;
      const compile=f.words?(f.text?compileWordStatistics:compileWordScan):f.fused?(f.text?compileFusedStatistics:compileFusedScan):f.text?compileStatistics:f.scan?compileScan:f.combine?compileCombine:reader?(f.digits?compileDigitMap:compileByteBlock):
        full?compileWideMap:mapping?compileBoundedMap:f.transfer?compileTransfer:compileProjection;
      const s=f.source,w=f.text?moduleText.lower(s):reader?moduleInput.lower(s):mapping?sixteen.lower(s):lower(s);
      const model=f.text?moduleText.prepare(s,w,encode(f.input)):reader?moduleInput.prepare(s,w,encode(f.input)):mapping?sixteen.prepare(s,w):prepare(s,w);
      const compiled=compile(s,w,target),{object,argument,foldObject}=compiled,code=objectText(object);
      if(f.text){
        checkTemplate(f,compiled);
        assemble('widehost',textProbe(f.invalidFrame??Buffer.from(encode(f.input)),f.batch,compiled,f.fused));
      }else if(reader){
        const caller=f.scan?scanProbe:f.combine?combineProbe:f.digits?digitProbe:blockProbe;
        assemble('widehost',caller(f.invalidFrame??Buffer.from(encode(f.input)),f.batch,f.fused));
      }else if(full){
        checkArgument(f,argument);
        if(f.invalid)argument.writeUInt32LE(f.invalid);
        assemble('widehost',wideProbe(argument));
      }
      assemble('ref',f.text?firstReference(f):f.scan?scanReference(f):reader?(f.digits?digitReference(f.combine):blockReference(f)):full?wideReference(f):mapping?mapReference(f):reference(f));
      const witness=masmText(read('ref.obj'));
      assert.deepEqual(code,witness,'independent ML64 bytes '+s);
      for(const offset of [5,22,code.length-1]){
        const damaged=Buffer.from(object);damaged[60+offset]^=1;
        assert.throws(()=>assert.deepEqual(objectText(damaged),witness),assert.AssertionError);
      }
      const extraObjects=[];
      if(f.combine||f.text){
        assemble('foldref',f.text?textReference(f):foldReference(f));
        const expected=masmText(read('foldref.obj'));
        assert.deepEqual(objectText(foldObject,true),expected);
        assert.throws(()=>objectText(foldObject),assert.AssertionError);
        for(const offset of [0,22,expected.length-1]){
          const damaged=Buffer.from(foldObject);damaged[60+offset]^=1;
          assert.throws(()=>assert.deepEqual(objectText(damaged,true),expected),assert.AssertionError);
        }
        fs.writeFileSync(path.join(cwd,'fold.obj'),foldObject);
        extraObjects.push('fold.obj');
      }
      const name='case'+i;
      fs.writeFileSync(path.join(cwd,name+'.obj'),object);
      tool(link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64',
        '/incremental:no','/Brepro','/WX','/map:'+name+'.map','/out:'+name+'.exe',name+'.obj',...extraObjects,full?'widehost.obj':mapping?'maphost.obj':'host.obj',lib]);
      const pe=read(name+'.exe'),map=read(name+'.map').toString('utf8');
      const pos=linked(pe,map,code);
      const bad=Buffer.from(pe);bad[pos]^=1;
      assert.throws(()=>linked(bad,map,code),assert.AssertionError);
      assert.throws(()=>linked(pe,map+map,code),assert.AssertionError);
      if(f.combine||f.text){
        const foldCode=objectText(foldObject,true);
        const start=linked(pe,map,foldCode,true);
        assert(start>=pos+code.length||pos>=start+foldCode.length);
        const broken=Buffer.from(pe);broken[start]^=1;
        assert.throws(()=>linked(broken,map,foldCode,true),assert.AssertionError);
        assert.throws(()=>linked(pe,map+map,foldCode,true),assert.AssertionError);
      }
      // Only the original, verified executable from this fixed fixture.
      const out=tool(path.join(cwd,name+'.exe'),[]);
      const batch=f.text||f.scan?f.batch:f.combine?combineBudgets:reader?(f.digits?digitBudgets:budgets):full?wideInputs:mapping?mapInputs:inputs;
      const compare=f.text?checkText:f.scan?checkScan:f.combine?checkCombine:reader?(f.digits?checkDigits:checkBlock):mapping?checkMap:checkRecord;
      const stride=f.text?240:f.scan?144:f.digits?168:full?88:24;
      assert.equal(out.length,stride*batch.length);
      for(const [j,b] of batch.entries()){
        const record=out.subarray(stride*j,stride*(j+1));
        if(f.invalid){
          const refusal=Buffer.alloc(88);
          refusal.writeUInt32LE(0xffffffff);
          assert.deepEqual(record,refusal);
        }else compare(f,record,Number(BigInt.asUintN(32,b)),model,full);
      }
    }
    const records=cases=>cases.reduce((n,f)=>n+f.batch.length,0);
    console.log(words.length,'Win64 word padding fixtures,',records(words.filter(f=>!f.invalidFrame)),'records,',
      records(words.filter(f=>f.invalidFrame)),'malformed frame refusals');
    console.log(fused.length,'Win64 fused fixtures,',records(fused.filter(f=>!f.invalidFrame)),'records,',
      records(fused.filter(f=>f.invalidFrame)),'malformed frame refusals');
    console.log(texts.length,'Win64 Text1 fixtures,',records(texts),'records,',records(invalidTexts),'malformed frame refusals');
    console.log(scans.length,'Win64 scan inputs,',records(scans),'records,',
      records(invalidScans),'malformed frame refusals');
    console.log(combines.length,'Win64 combine inputs,',combines.length*combineBudgets.length,'records,',
      invalidCombines.length*combineBudgets.length,'malformed frame refusals');
    console.log(digits.length,'Win64 filter/map inputs,',digits.length*digitBudgets.length,'records,',
      invalidDigits.length*digitBudgets.length,'malformed frame refusals');
    console.log(blocks.length,'Win64 readNext blocks,',blocks.length*budgets.length,'records,',
      invalidFrames.length*budgets.length,'malformed frame refusals');
    console.log(wide.length,'Win64 full slots,',wide.length*wideInputs.length,'records,',
      invalid.length*wideInputs.length,'malformed-length refusals');
    console.log(mapped.length,'Win64 verified maps,',mapped.length*mapInputs.length,'native ABI records');
    console.log(transfers.length,'Win64 verified transfers,',transfers.length*inputs.length,'native ABI records');
    console.log(cases.length,'Win64 verified projections,',cases.length*inputs.length,'native ABI records');
  }finally{fs.rmSync(cwd,{recursive:true,force:true});}
});

test('Windows transfers preserve the original projection objects and bind the statistics callback',()=>{
  const sha=require('node:crypto').createHash('sha256');
  for(const f of cases){
    const w=lower(f.source);
    sha.update(compileProjection(f.source,w,target).object);
    assert.throws(()=>compileTransfer(f.source,w,target),/Unsupported Win64 transfer/);
  }
  assert.equal(sha.digest('hex'),'df79afbf900b7402cef9d7c60f3dfcca9a557c8d8938bc7e12528bad622e885f');
  const s=transfers[0].source,w=lower(s);
  assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-value.runelle'),'utf8'),s);
  const statistics=fs.readFileSync(path.join(__dirname,'../../examples/statistics/digits.runelle'),'utf8').split(/\r?\n/);
  for(const line of s.split('\n').slice(1,3))assert(statistics.includes(line));
  assert.deepEqual(prepare(s,w)(7),{fault:'Limit',spent:7});
  assert.deepEqual(prepare(s,w)(8),{value:7,spent:8});
  assert.throws(()=>compileProjection(s,w,target),/Unsupported Win64 projection/);
  for(const t of [undefined,'linux-x64','win32-x64','windows-arm64'])
    assert.throws(()=>compileTransfer(s,w,t),/Unsupported target/);
  for(const bad of [w+' ',w.replace('55','54'),w.replace('"Sample",0','"Sample",1'),null,{}])
    assert.throws(()=>compileTransfer(s,bad,target));
  for(const src of [
    s.replace('code:Int','code:Int,a:Int,b:Int').replace('55','55,1,2'),
    s.replace('sub(s.code,48)','add(s.code,48)'),
    s.replace('sub(s.code,48)','sub(i,s.code)'),
    s.replace('sub(s.code,48)','sub(s.code,add(i,48))'),
    s.replace('Sample(55),0','Sample(div(1,0)),sub(1,add(1,2))'),
    s.replace('55','add(1,add(1,2))'),
    s.replace('return value(Sample(55),0)','return add(value(Sample(55),0),1)')
  ]){
    const wire=lower(src);
    assert.throws(()=>compileTransfer(src,wire,target),/Unsupported Win64 transfer/);
  }
  const {full}=require('./form-text-cases');
  assert.throws(()=>compileTransfer(full,require('./form-ir').moduleText.lower(full),target));
});

test('Win64 mapping preserves transfer bytes and checks each prefix against Sixteen1',()=>{
  const sha=require('node:crypto').createHash('sha256');
  for(const f of transfers)sha.update(compileTransfer(f.source,lower(f.source),target).object);
  assert.equal(sha.digest('hex'),'fb42f334cdc3af37fca89a5003a21c47758b64a4ec75a9eff403cd93ea9804f7');
  const {run}=require('../../runelle/pure');
  for(const f of mapped){
    const s=f.source,w=sixteen.lower(s),model=sixteen.prepare(s,w);
    objectText(compileBoundedMap(s,w,target).object);
    const outcome=model(10000);
    if(outcome.fault)assert.throws(()=>run(s),e=>e.detail?.code===outcome.fault);
    else assert.equal(run(s),outcome.value);
    for(const b of mapInputs){
      const budget=Number(BigInt.asUintN(32,b));
      checkMap(f,mapRecord(f,budget),budget,model);
    }
  }
});

test('Win64 map binds statistics source, fuel, first fault and private layout',()=>{
  const s=mapped[0].source,w=sixteen.lower(s);
  assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-map.runelle'),'utf8'),s);
  const statistics=fs.readFileSync(path.join(__dirname,'../../examples/statistics/digits.runelle'),'utf8').split(/\r?\n/);
  for(const line of s.split('\n').slice(1,5))assert(statistics.includes(line));
  const model=sixteen.prepare(s,w);
  assert.deepEqual(model(24),{fault:'Limit',spent:24});
  assert.deepEqual(model(25),{value:3,spent:25});
  const bad=fixture([55,51,-2147483648],-1).source;
  const fault=sixteen.prepare(bad,sixteen.lower(bad));
  assert.deepEqual(fault(23),{fault:'Limit',spent:23});
  assert.deepEqual(fault(24),{fault:'Overflow',spent:24});
  assert.throws(()=>lower(s));
  assert.throws(()=>compileProjection(s,w,target));
  assert.throws(()=>compileTransfer(s,w,target));
  assert.throws(()=>require('./form-native').compileSixteen(s,w,target),/Unsupported target/);
  for(const t of [undefined,'linux-x64','win32-x64','windows-arm64'])
    assert.throws(()=>compileBoundedMap(s,w,t),/Unsupported target/);
  for(const wire of [null,{},w+' ',w.replace('55','56'),w.replace('16','15')])
    assert.throws(()=>compileBoundedMap(s,wire,target));
  for(const src of [fixture([1,2,3,4],0).source,fixture(Array(17).fill(1),0).source,
    s.replace('sub(','add('),s.replace('s.code,48','i,s.code'),
    s.replace('at(1)','at(add(1,0))'),s.replace('55','sub(55,1)'),
    s.replace('Int,16','Int,15'),s.replace('Sample,16','Sample,15'),
    s.replace('code:Int','code:Int,x:Int').replace(/Sample\((\d+)\)/g,'Sample($1,0)'),
    s.replace('.map(Values,value).at(1)','.size()')])
    assert.throws(()=>compileBoundedMap(src,sixteen.lower(src),target));
});

function checkArgument(f,argument){
  const expected=Buffer.alloc(80);
  expected.writeUInt32LE(f.codes.length);
  f.codes.forEach((v,i)=>expected.writeInt32LE(v,4*i+4));
  assert.deepEqual(argument,expected);
  assert.equal(require('./form-wide-layout').decodeSixteen(f.source,'Samples','Samples',argument).items.length,f.codes.length);
}

test('Win64 full slots reuse one loop across all lengths and preserve bounded objects',()=>{
  const sha=require('node:crypto').createHash('sha256');
  for(const {source:s} of mapped)sha.update(compileBoundedMap(s,sixteen.lower(s),target).object);
  assert.equal(sha.digest('hex'),'b2a3652409176bb3783847406b8c80df2fa69c214b187b09ac20e4d4edc0f9f0');
  const {run}=require('../../runelle/pure');
  assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-wide.runelle'),'utf8'),wide[0].source);
  const lengths=new Set();
  let common;
  for(const f of wide){
    const s=f.source,w=sixteen.lower(s),model=sixteen.prepare(s,w);
    const {object,argument}=compileWideMap(s,w,target);
    objectText(object);
    checkArgument(f,argument);
    if(f.at===15&&f.delta===48){
      lengths.add(f.codes.length);
      common??=object;
      assert.deepEqual(object,common);
    }
    const outcome=model(10000);
    if(outcome.fault)assert.throws(()=>run(s),e=>e.detail?.code===outcome.fault);
    else assert.equal(run(s),outcome.value);
    for(const b of wideInputs){
      if(b>10000n)continue;
      const budget=Number(b);
      checkMap(f,mapRecord(f,budget,true),budget,model,true);
    }
  }
  assert.equal(lengths.size,17);
});

test('Win64 full slots reject unsupported construction, layout, wire and target',()=>{
  const s=wide[0].source,w=sixteen.lower(s),model=sixteen.prepare(s,w);
  assert.deepEqual(model(115),{fault:'Limit',spent:115});
  assert.deepEqual(model(116),{value:3,spent:116});
  assert.throws(()=>compileBoundedMap(s,w,target));
  assert.throws(()=>compileWideMap(s,w,'linux-x64'));
  assert.throws(()=>compileWideMap(s,sixteen.lower(wide[1].source),target));
  assert.throws(()=>wideProbe(Buffer.alloc(79)));
  for(const src of [fixture(Array(17).fill(1),0).source,s.replace('sub(','add('),
    s.replace('at(15)','at(add(1,1))'),s.replace('Sample,16','Sample,15'),
    s.replace('Sample(51)','Sample(div(1,0))'),s.replace('Int,16','Int,15')])
    assert.throws(()=>compileWideMap(src,sixteen.lower(src),target));
  const {argument}=compileWideMap(s,w,target);
  for(const pos of [0,68,79]){
    const bad=Buffer.from(argument);bad[pos]^=1;
    assert.throws(()=>require('./form-wide-layout').decodeSixteen(s,'Samples','Samples',bad));
  }
});

test('Win64 readNext matches runtime input, all visit cuts, partial copies and source calls',()=>{
  const sha=require('node:crypto').createHash('sha256');
  for(const {source:s} of wide)sha.update(compileWideMap(s,sixteen.lower(s),target).object);
  assert.equal(sha.digest('hex'),'7947b35fe16236445af80871ff2e8bcb45c20ef549b138de991ebb2784b05eb9');
  const {run}=require('../../runelle/pure');
  const [main]=JSON.parse(blocks[0].source);
  assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-block.runelle'),'utf8'),main);
  let common;
  for(const f of blocks){
    const s=f.source,w=moduleInput.lower(s),frame=encode(f.input);
    const model=moduleInput.prepare(s,w,frame);
    const {object}=compileByteBlock(s,w,target);
    objectText(object);
    if(f.start===0&&f.count===null){
      common??=object;
      assert.deepEqual(object,common);
    }
    const [source,units]=JSON.parse(s);
    const {spent,...want}=model(10000);
    for(const budget of [0,spent-1,spent,10000]){
      const at=source.lastIndexOf('return');
      const padded=budget===10000?source:source.slice(0,at)+
        'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+(9996-budget)+
        ',true,pad){'+source.slice(at+6)+'}else{0}';
      const expected=budget<spent?{fault:'Limit'}:want;
      if(expected.fault)assert.throws(()=>run(padded,f.input,units),e=>e.detail?.code===expected.fault);
      else assert.equal(run(padded,f.input,units),expected.value);
    }
    for(const n of budgets)if(n<=10000n){
      const b=Number(n);
      checkBlock(f,blockRecord(f,b),b,model);
    }
  }
});

test('Win64 readNext rejects malformed frames, changed callbacks, unsupported targets and counts',()=>{
  const s=blocks[0].source,w=moduleInput.lower(s);
  for(const {invalidFrame} of invalidFrames)assert.throws(()=>decodeFrame(invalidFrame));
  for(const n of [263,265])assert.throws(()=>blockProbe(Buffer.alloc(n)));
  assert.throws(()=>encode(Buffer.alloc(257)));
  assert.throws(()=>encode(undefined));
  assert.throws(()=>compileByteBlock(s,w,'linux-x64'),/Unsupported target/);
  assert.throws(()=>compileByteBlock(s,w+' ',target));
  assert.throws(()=>compileByteBlock(s,moduleInput.lower(blocks[7].source),target));
  for(const bad of [block(Buffer.alloc(0),0,18).source,block(Buffer.alloc(0),0,-1).source,
    s.replace('add(b.pos,1)','add(b.pos,2)'),s.replace('byte(input(),b.pos)','byte(input(),i)'),
    s.replace('repeat(length(input()),','repeat(add(length(input()),0),'),
    s.replace('Sample,16','Sample,15'),s.replace('Batch(0,Samples())','Batch(0,Samples().push(Sample(1)))')]){
    assert.notEqual(s,bad);
    assert.throws(()=>compileByteBlock(bad,moduleInput.lower(bad),target));
  }
});

test('Win64 runtime filter then map preserves readNext objects, callback order and fuel',()=>{
  const sha=require('node:crypto').createHash('sha256');
  for(const {source:s} of blocks)sha.update(compileByteBlock(s,moduleInput.lower(s),target).object);
  assert.equal(sha.digest('hex'),'c4958330a14a5a6335dc63cc7d02bd060e9cb31f0e6f971996d55d0287bf9c4c');
  const {run}=require('../../runelle/pure');
  const s=digits[0].source,w=moduleInput.lower(s),[main,units]=JSON.parse(s);
  assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-digits.runelle'),'utf8'),main);
  objectText(compileDigitMap(s,w,target).object);
  for(const f of digits){
    const frame=encode(f.input),model=moduleInput.prepare(s,w,frame);
    const {spent,...want}=model(10000);
    for(const b of [0,spent-1,spent,10000]){
      const at=main.lastIndexOf('return');
      const padded=b===10000?main:main.slice(0,at)+
        'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+(9996-b)+
        ',true,pad){'+main.slice(at+6)+'}else{0}';
      const expected=b<spent?{fault:'Limit'}:want;
      if(expected.fault)assert.throws(()=>run(padded,f.input,units),e=>e.detail?.code===expected.fault);
      else assert.equal(run(padded,f.input,units),expected.value);
    }
    for(let b=0;b<=507;b++)checkDigits(f,digitRecord(f,b),b,model);
  }
  const f=digits.find(f=>f.input.equals(Buffer.alloc(16,57)));
  // Last filter completes at 442. Mapping only then starts with four visits per item.
  for(const [fuel,kept,mapped] of [[441,15,0],[442,16,0],[445,16,0],[446,16,1],[506,16,16]]){
    const r=digitRecord(f,fuel);
    assert.equal(r.readUInt32LE(88),kept);
    assert.equal(r.readUInt32LE(8),mapped);
  }
});

test('Win64 digit map binds both library calls and refuses other block shapes',()=>{
  const s=digits[0].source,w=moduleInput.lower(s);
  for(const {invalidFrame} of invalidDigits)assert.throws(()=>decodeFrame(invalidFrame));
  for(const n of [263,265])assert.throws(()=>digitProbe(Buffer.alloc(n)));
  assert.throws(()=>compileByteBlock(s,w,target));
  assert.throws(()=>compileDigitMap(s,w,'linux-x64'));
  assert.throws(()=>compileDigitMap(s,w+' ',target));
  for(const bad of [s.replace('c,48,58','c,48,59'),s.replace('lt(x,low)','lt(x,high)'),
    s.replace('sub(s.code,48)','sub(s.code,47)'),s.replace('isDigit(s.code)','isDigit(i)'),
    s.replace('Batch(0,Samples())','Batch(1,Samples())'),s.replace('repeat(length(input()),','repeat(16,'),
    s.replace('add(b.pos,1)','add(b.pos,2)'),s.replace('.items.filter(digit).map(Values,value).size()',
      '.items.map(Values,value).size()')]){
    assert.notEqual(s,bad);
    assert.throws(()=>compileDigitMap(bad,w,target));
    const other=moduleInput.lower(bad);
    assert.throws(()=>compileDigitMap(bad,other,target));
  }
});

test('Win64 checked combine preserves prior objects and evaluates both fields before projection',()=>{
  const sha=require('node:crypto').createHash('sha256');
  for(const {source:s} of digits)sha.update(compileDigitMap(s,moduleInput.lower(s),target).object);
  assert.equal(sha.digest('hex'),'49af6da07386fbdb9157f8393a906fd655f100625a6bbf2c13c23f445b2428f5');
  const {run}=require('../../runelle/pure');
  for(const f of combines.slice(0,2))
    assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-'+f.field+'.runelle'),'utf8'),JSON.parse(f.source)[0]);
  for(const f of combines){
    const s=f.source,w=moduleInput.lower(s),model=moduleInput.prepare(s,w,encode(f.input));
    const {object,foldObject}=compileCombine(s,w,target);
    objectText(object);objectText(foldObject,true);
    assert.throws(()=>objectText(object,true));
    assert.throws(()=>objectText(foldObject));
    const [main,units]=JSON.parse(s),{spent,...answer}=model(10000);
    for(const b of [0,spent-1,spent,10000]){
      const at=main.lastIndexOf('return');
      const padded=b===10000?main:main.slice(0,at)+
        'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+(9996-b)+
        ',true,pad){'+main.slice(at+6)+'}else{0}';
      const expected=b<spent?{fault:'Limit'}:answer;
      if(expected.fault)assert.throws(()=>run(padded,f.input,units),e=>e.detail?.code===expected.fault);
      else assert.equal(run(padded,f.input,units),expected.value);
    }
    for(let b=0;b<=569;b++)checkCombine(f,combineRecord(f,b),b,model);
  }
  for(const [count,field,spent] of [[2147483647,'sum',51],[0,'count',58]]){
    const f=combines.find(f=>f.input.toString()==='9'&&f.sum===2147483647&&f.count===count&&f.field===field);
    const model=moduleInput.prepare(f.source,moduleInput.lower(f.source),encode(f.input));
    assert.deepEqual(model(spent-1),{fault:'Limit',spent:spent-1});
    assert.deepEqual(model(spent),{fault:'Overflow',spent});
  }
});

test('Win64 combine requires the original count and plus expressions',()=>{
  const s=combines[0].source,w=moduleInput.lower(s);
  for(const {invalidFrame} of invalidCombines)assert.throws(()=>decodeFrame(invalidFrame));
  for(const n of [263,265])assert.throws(()=>combineProbe(Buffer.alloc(n)));
  assert.throws(()=>compileDigitMap(s,w,target));
  assert.throws(()=>compileCombine(s,w,'linux-x64'));
  assert.throws(()=>compileCombine(s,w+' ',target));
  for(const other of [s.replace('add(total,v)','add(total,i)'),s.replace('add(total,v)','sub(total,v)'),
    s.replace('add(old.count,vs.size())','add(old.sum,vs.size())'),s.replace('fold(old.sum','fold(old.count'),
    s.replace('combine(Stats(0,0)','combine(Stats(0,div(1,0))'),s.replace('c,48,58','c,48,59')]){
    assert.notEqual(s,other);
    assert.throws(()=>compileCombine(other,w,target));
    const changed=moduleInput.lower(other);
    assert.throws(()=>compileCombine(other,changed,target));
  }
});

test('Win64 scan preserves combine objects and every committed pair through the final tail',()=>{
  const sha=require('node:crypto').createHash('sha256');
  for(const {source:s} of combines){
    const {object,foldObject}=compileCombine(s,moduleInput.lower(s),target);
    sha.update(object);sha.update(foldObject);
  }
  assert.equal(sha.digest('hex'),'b1a27bfd104b1bad72580896611c5a21b51c748ebd1a13ab9d4ebbb74ec87c1f');
  const {run}=require('../../runelle/pure');
  const objects=new Map();
  for(const f of scans){
    const s=f.source,w=moduleInput.lower(s),model=moduleInput.prepare(s,w,encode(f.input));
    const [main,units]=JSON.parse(s);
    const code=objectText(compileScan(s,w,target).object);
    if(!objects.has(f.field)){
      assert.equal(fs.readFileSync(path.join(__dirname,'form-win64-scan-'+f.field+'.runelle'),'utf8'),main);
      objects.set(f.field,code);
    }
    assert.deepEqual(code,objects.get(f.field));
    const digits=f.input.filter(x=>x>=48&&x<=57);
    const want=f.field==='count'?digits.length:digits.reduce((n,x)=>n+x-48,0);
    assert.equal(run(main,f.input,units),want);
    const {spent}=model(10000);
    assert.equal(f.checkpoints.length,1+Math.floor(f.input.length/16));
    assert.deepEqual(model(10000),{value:want,spent:f.checkpoints.at(-1).spent});
    for(const b of [spent-1,spent]){
      const at=main.lastIndexOf('return');
      const padded=main.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+main.slice(at+6)+'}else{0}';
      if(b<spent)assert.throws(()=>run(padded,f.input,units),e=>e.detail?.code==='Limit');
      else assert.equal(run(padded,f.input,units),want);
    }
    for(const b of f.cuts)checkScan(f,scanRecord(f,b),b,model);
  }
  const max=scans.find(f=>f.field==='sum'&&f.input.equals(Buffer.alloc(256,57)));
  assert.deepEqual(max.checkpoints.at(-1),{count:256,sum:2304,spent:9165});
  assert.equal(scanRecord(max,9164).readUInt32LE(136),0xffffffff);
  assert.equal(scanRecord(max,9165).readUInt32LE(136),256);
});

test('Win64 scan binds block stride, state seed, tail, callbacks, length and projection',()=>{
  const s=scans[0].source,w=moduleInput.lower(s);
  for(const {invalidFrame} of invalidScans)assert.throws(()=>decodeFrame(invalidFrame));
  for(const n of [263,265])assert.throws(()=>scanProbe(Buffer.alloc(n),[]));
  assert.throws(()=>compileCombine(s,w,target));
  assert.throws(()=>compileScan(s,w,'linux-x64'));
  assert.throws(()=>compileScan(s,w+' ',target));
  for(const bad of [s.replace('mul(i,16)','mul(i,15)'),s.replace('Stats(0,0)','Stats(0,1)'),
    s.replace('sub(n,start)','sub(start,n)'),s.replace('mul(blocks,16)','mul(blocks,15)'),
    s.replace('div(n,16)','div(n,15)'),s.replace('add(total,v)','add(total,i)'),
    s.replace('c,48,58','c,47,58'),s.replace('add(b.pos,1)','add(b.pos,2)'),
    s.replace('length(input())','byte(input(),0)'),s.replace('fold(old.sum','fold(old.count')]){
    assert.notEqual(bad,s);
    assert.throws(()=>compileScan(bad,w,target));
    const changed=moduleInput.lower(bad);
    assert.throws(()=>compileScan(bad,changed,target));
    assert.throws(()=>compileFusedScan(bad,changed,target));
  }
});

test('scan caller guards the untouched suffix of all 16 home-space lanes',()=>{
  for(const n of [0,1,8,9,15,16]){
    const frame=Buffer.from(encode(Buffer.alloc(n,57)));
    const host=scanProbe(frame,[10000n]);
    assert(!host.includes('cmp QWORD PTR [rsp+24],r10'));
    for(let i=0;i<16;i++)
      assert.equal(host.includes('cmp BYTE PTR [rsp+'+(16+i)+'],'),i>=n);
    for(const offset of [32,40,48,56,328,336,344,488,496,504])
      assert(host.includes('cmp QWORD PTR [rsp+'+offset+'],r10'));
  }
  assert(probe().includes('cmp QWORD PTR [rsp+24],r10'));
  for(const {invalidFrame} of invalidScans){
    const host=scanProbe(invalidFrame,[10000n]);
    for(let i=16;i<32;i++)assert(host.includes('cmp BYTE PTR [rsp+'+i+'],'));
  }
});

test('Win64 Text1 retains scanner identities and matches exact interpreter fuel and bytes',()=>{
  const h=require('node:crypto').createHash('sha256');
  for(const f of scans)h.update(compileScan(f.source,moduleInput.lower(f.source),target).object);
  assert.equal(h.digest('hex'),'636adaba5c945261c95e6c5e2c226c311777cf9cbb5b21ab58d867ad59835702');
  const {run}=require('../../runelle/pure');
  let pair;
  for(const f of texts.concat(invalidTexts)){
    const s=f.source,w=moduleText.lower(s),c=compileStatistics(s,w,target);
    checkTemplate(f,c);
    objectText(c.object);objectText(c.foldObject,true);
    assert.equal(c.type,'String');
    if(!f.values){
      pair??=c;
      assert.deepEqual(c,pair);
    }
    if(f.invalidFrame){assert.throws(()=>decodeFrame(f.invalidFrame));continue;}
    const model=moduleText.prepare(s,w,encode(f.input));
    const [main,units]=JSON.parse(s);
    if(!f.tag)assert.equal(run(main,f.input,units),f.value);
    for(const b of f.batch)if(b<=10000n)checkText(f,textRecord(f,Number(b)),Number(b),model);
    for(const b of new Set([f.before-1,f.before,f.spent-1,f.spent])){
      const at=main.lastIndexOf('return');
      const padded=main.slice(0,at)+'fn pad(v:Bool,i:Int)->Bool{return v} return if repeat('+
        (9996-b)+',true,pad){'+main.slice(at+6)+'}else{""}';
      const expected=model(b);
      if(expected.fault)assert.throws(()=>run(padded,f.input,units),e=>e.detail?.code===expected.fault);
      else assert.equal(run(padded,f.input,units),expected.value);
    }
  }
  assert.equal(texts.find(f=>f.input.length===35).value,'bytes=35 digits=23 digitSum=93');
  assert.equal(texts.find(f=>f.input.equals(Buffer.alloc(256,57))).value,'bytes=256 digits=256 digitSum=2304');
});

test('Win64 Text1 refuses changed graphs, mismatched wire and unsupported arguments',()=>{
  const {full,controls,format}=require('./form-text-cases');
  const wire=moduleText.lower(full);
  assert.throws(()=>compileStatistics(full,wire,'linux-x64'));
  assert.throws(()=>compileStatistics(full,moduleText.lower(controls[0][0]),target));
  for(const s of [full.replace('digitSum=','digitSam='),full.replace('mul(i,16)','mul(i,15)'),
    controls[8][0],format('x'.repeat(54)+'${c}')]){
    assert.notEqual(s,full);
    assert.throws(()=>compileStatistics(s,moduleText.lower(s),target));
  }
  assert.throws(()=>encode(Buffer.alloc(257)));
});

test('fused block eligibility binds normalization, width and all publication cuts',()=>{
  const {run}=require('../../runelle/pure');
  for(const f of fused){
    const {source:s,input}=f,ir=f.text?moduleText:moduleInput,w=ir.lower(s);
    const c=(f.text?compileFusedStatistics:compileFusedScan)(s,w,target);
    objectText(c.object);
    if(f.text){
      const old=compileStatistics(s,w,target);
      assert.deepEqual(c.foldObject,old.foldObject);
      assert.deepEqual(c.template,old.template);
    }
    if(f.invalidFrame)continue;
    const model=ir.prepare(s,w,encode(input));
    const [main,units]=JSON.parse(s);
    assert.equal(run(main,input,units),model(10000).value);
    for(const fuel of f.batch)if(fuel<=10000n){
      const b=Number(fuel);
      if(f.text)checkText(f,textRecord(f,b),b,model);
      else checkScan(f,scanRecord(f,b),b,model);
    }
  }
  const s=scans[0].source,w=moduleInput.lower(s);
  assert.throws(()=>compileFusedScan(s,w,'linux-x64'));
  for(const bad of [s.replace('c,48,58','c,48,65'),s.replace('c,48,58','c,48,48'),
    s.replace('sub(s.code,48)','sub(s.code,47)'),s.replace('add(total,v)','div(total,v)'),
    s.replace('add(total,v)','add(total,2147483647)')]){
    assert.notEqual(bad,s);
    assert.throws(()=>compileFusedScan(bad,w,target));
    const changed=moduleInput.lower(bad);
    assert.throws(()=>compileFusedScan(bad,changed,target));
  }
  const {controls}=require('./form-text-cases');
  for(const [source] of controls.slice(0,7))
    assert.throws(()=>compileFusedStatistics(source,moduleText.lower(source),target));
});

test('word validation preserves both fused scan bodies and all refusal paths',()=>{
  for(const f of words){
    const s=f.source,w=(f.text?moduleText:moduleInput).lower(s);
    const base=(f.text?compileFusedStatistics:compileFusedScan)(s,w,target);
    const next=(f.text?compileWordStatistics:compileWordScan)(s,w,target);
    const before=objectText(base.object),after=objectText(next.object);
    assert.deepEqual(after.subarray(after.length-(before.length-34)),before.subarray(34));
    assert.deepEqual(next.foldObject,base.foldObject);
    assert.deepEqual(next.template,base.template);
    if(f.invalidFrame)assert.throws(()=>decodeFrame(f.invalidFrame));
  }
  const s=scans[0].source,w=moduleInput.lower(s);
  assert.throws(()=>compileWordScan(s,w,'linux-x64'));
  const bad=s.replace('mul(i,16)','mul(i,15)');
  assert.throws(()=>compileWordScan(bad,moduleInput.lower(bad),target));
});
