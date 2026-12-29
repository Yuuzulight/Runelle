'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {lower}=require('../scalar');
const {object:closedObject}=require('../x64');
const {cases:closedCases}=require('../scalar-cases');
const {compilePair}=require('./windows-pair');
const {validateObject,referenceText,decode,verifyLinked}=require('./windows-pair-validate');
const {fixtures,baseFixtures,extraFixtures,compoundFixtures,adjustmentFixtures,adjustmentEligible,expected,interpreted,reference,caller}=require('./windows-pair-fixtures');
const {rangeFixtures,reduced}=require('./windows-pair-fixtures');
const previous134=require('./windows-pair-range-previous.json');
const historic=require('./windows-pair-closed.json');
const previous=require('./windows-pair-previous.json');
const previous131=require('./windows-pair-compound-previous.json');
const previous132=require('./windows-pair-adjust-previous.json');
const hash=x=>createHash('sha256').update(x).digest('hex');
const mode='windows-x64';
test('Windows private pair: preserved closed COFF bytes from #63 native log',()=>{
  assert.equal(historic.compilerBlob,'069991533bbb9d0a53536130cad70ce7518406f8');
  assert.equal(historic.hashes.length,closedCases.length);
  for(const [i,[s]] of closedCases.entries()){
    const source=s.startsWith('program')?s:'program '+s;
    assert.equal(hash(closedObject(lower(source))),historic.hashes[i],'historical closed COFF case '+(i+1));
  }
  console.log('Windows pair historical closed COFF parity:',closedCases.length+'/'+closedCases.length);
});
test('Windows private pair: narrow leaf gate, independent decoder and interpreter',()=>{
  let pairs=0,unchanged=0,unchanged131=0,unchanged132=0,changed132=0,selected=0;
  assert.equal(previous.head,'2f8e0252929ba1f2734b7401eec9a1ddf160f699');
  assert.equal(previous131.head,'be263b6e22ccd5ae75d52fcba93efa421e136fb2');
  assert.equal(previous132.head,'78343140c43cd5a33df013b165dd7cc74688de08');
  for(const f of fixtures){
    const result=compilePair(f.source,mode);assert.equal(result.type,'Int');
    assert.deepEqual(compilePair(f.source,mode),result,'deterministic private COFF');
    const bytes=validateObject(result.object),ops=decode(bytes);
    assert.equal(ops.at(-1),'ret');
    if(baseFixtures.includes(f)){
      const prior=previous.rows.find(r=>r.name===f.name);assert.ok(prior);
      assert.equal(hash(result.object),prior.coff,'previous native COFF '+f.name);
      assert.equal(hash(bytes),prior.text,'previous native instruction bytes '+f.name);unchanged++;
    }
    const [,coff134,text134,size]=previous134.rows.find(([name])=>name===f.name);
    if(reduced.has(f.name)){
      assert.ok(bytes.length>size);
      // Strip only the prefix inserted after the two register loads.
      const replay=Buffer.concat([bytes.subarray(0,6),bytes.subarray(6+bytes.length-size)]);
      assert.equal(hash(replay),text134,'exact #134 replay '+f.name);
      assert.equal(ops[2],'cmp r8d,1427');
      const slow=ops.indexOf('cmp r8d,10000');
      assert.equal(ops[3],'ja '+slow);
      assert.equal(ops[slow-3],'jo '+slow);
      assert.deepEqual(ops.slice(slow-2,slow),['cdqe','ret']);
    }else{
      assert.equal(hash(result.object),coff134,'exact #134 fallback '+f.name);
      assert.equal(hash(bytes),text134);
    }
    if(!adjustmentFixtures.includes(f)&&!rangeFixtures.includes(f)){
      const prior=previous132.rows.find(r=>r.name===f.name);assert.ok(prior);
      if(adjustmentEligible(f)){
        assert.notEqual(hash(result.object),prior.coff,'#132 selected adjustment COFF must change '+f.name);
        assert.notEqual(hash(bytes),prior.text,'#132 selected adjustment text must change '+f.name);changed132++;
      }else{
        assert.equal(hash(result.object),prior.coff,'#132 exact fallback COFF '+f.name);
        assert.equal(hash(bytes),prior.text,'#132 exact fallback text '+f.name);unchanged132++;
      }
    }
    if(f.kind!=='compound'){
      const prior=previous131.rows.find(r=>r.name===f.name);assert.ok(prior);
      assert.equal(hash(result.object),prior.coff,'#131 prior native COFF '+f.name);
      assert.equal(hash(bytes),prior.text,'#131 prior native text '+f.name);unchanged131++;
    }else{
      // Independent typed-IR path cost calculation. Count the condition
      // and only one selected arm, with no call/subloop/other effects.
      const ir=lower(f.source),step=ir[0][2],repeat=ir[1][2],root=ir[2][2];
      function costs(node){
        const [op,,,xs]=node;
        if(op==='param'||op==='const')return [1];
        if(op==='if'){
          const all=[];for(const c of costs(xs[0]))for(const arm of xs.slice(1))
            for(const a of costs(arm))all.push(1+c+a);
          return all;
        }
        assert.ok(['lt','eq','add','sub','mul'].includes(op),'unsupported step cost op');
        const out=[];for(const a of costs(xs[0]))for(const b of costs(xs[1]))out.push(1+a+b);
        return out;
      }
      assert.equal(root[0],'call');assert.equal(repeat[0],'repeat');
      assert.deepEqual(costs(step),[7,7],'all selected paths exact fuel charge');
      assert.deepEqual(root[3].map(costs),[[1],[1]]);
      assert.deepEqual(repeat[3].map(costs),[[1],[1]]);
      // Independent algebraic proof over all signed inputs, not sampled
      // values: expand each arm as coefficients of (acc,index,constant).
      // Subtract the private accumulator coefficient. A remaining single
      // acc/index or representable Int32 constant is exactly one addend.
      // No possible overflow behavior differs if the mathematical
      // integer expression and final checked operation are identical.
      function affine(n){
        if(n[0]==='const')return [0n,0n,BigInt(n[2])];
        if(n[0]==='param')return n[2]===0?[1n,0n,0n]:[0n,1n,0n];
        if(n[0]!=='add'&&n[0]!=='sub')return null;
        const a=affine(n[3][0]),b=affine(n[3][1]);
        if(!a||!b)return null;
        return a.map((v,i)=>n[0]==='add'?v+b[i]:v-b[i]);
      }
      function singleAddend(n){
        const row=affine(n);if(!row)return false;
        const [x,i,k]=[row[0]-1n,row[1],row[2]];
        return x===1n&&i===0n&&k===0n||x===0n&&i===1n&&k===0n||
          x===0n&&i===0n&&k>=-2147483648n&&k<=2147483647n;
      }
      const valid=singleAddend(step[3][1])&&singleAddend(step[3][2]);
      assert.equal(valid,adjustmentEligible(f),'independent affine selected-adjustment proof '+f.name);
      assert.equal(ops.filter(x=>x.startsWith('jo ')).length,(valid?1:2)+Number(reduced.has(f.name)),'exact selected operation guard count');
      assert.equal(ops.includes('add r9d,ecx'),valid,'single checked accumulator ADD or original separate arms');
      if(valid&&!rangeFixtures.includes(f))selected++;
      assert.ok(ops.includes('cmp r10d,1427'),'exact step fuel boundary');
    }
    if(f.kind==='conditional'){
      const value=(x,v)=>x==='a'?v[0]:x==='b'?v[1]:x;
      const taken=f.pairs.map(v=>{const [a,b]=f.test.map(x=>value(x,v));return f.cmp==='lt'?a<b:a===b;});
      assert.ok(taken.includes(true)&&taken.includes(false),'both lazy arms exercised '+f.name);
    }
    for(const t of f.pairs){assert.equal(interpreted(f,...t),expected(f,t),f.name+' '+t);pairs++;}
  }
  assert.equal(previous134.head,'9b1319e44c0f7390734372828ec5422526706dc9');
  assert.equal(previous134.rows.length,fixtures.length);
  assert.equal(reduced.size,4);
  assert.equal(unchanged,previous.rows.length);
  assert.equal(unchanged131,previous131.rows.length);
  assert.equal(unchanged132+changed132,previous132.rows.length);
  assert.equal(unchanged132,26);assert.equal(changed132,4);assert.equal(selected,6);
  // Explicit successful cases whose unchosen operation would fault, and
  // selected equivalents that must still produce the exact fault word.
  const lazy=(name,v)=>expected(extraFixtures.find(f=>f.name===name),v);
  assert.equal(lazy('lazy-lt-div-add',[0,0]),0n); // unchosen division by zero
  assert.equal(lazy('lazy-lt-div-add',[-2147483648,-2]),1073741824n); // unchosen underflow
  assert.equal(lazy('lazy-lt-div-add',[-1,0]),2147483649n);
  assert.equal(lazy('lazy-lt-div-add',[-2147483648,-1]),2147483648n);
  assert.equal(lazy('lazy-eq-zero',[0,-2147483648]),0n);
  assert.equal(lazy('lazy-eq-zero',[-1,-2147483648]),2147483648n);
  assert.equal(lazy('lazy-power2',[-2147483648,-2147483648]),-1073741824n);
  assert.equal(lazy('lazy-adjust',[1,2]),2147483648n);
  const compound=(name,v)=>expected([...compoundFixtures,...adjustmentFixtures].find(f=>f.name===name),v);
  const max=2147483647,min=-2147483648,overflow=2147483648n,limit=2147483650n;
  // One selected arithmetic fault can precede a later global fuel fault.
  // If the next step would exhaust fuel, Limit wins before that add/sub.
  assert.equal(compound('repeat-later-high',[1,max]),BigInt(max));
  assert.equal(compound('repeat-later-high',[2,max]),overflow);
  assert.equal(compound('repeat-later-high',[1427,max-1426]),BigInt(max));
  assert.equal(compound('repeat-later-high',[1428,max-1426]),limit);
  assert.equal(compound('repeat-later-high',[1428,max-1425]),overflow);
  assert.equal(compound('repeat-later-high',[10001,max]),limit);
  assert.equal(compound('repeat-later-low',[1,min]),BigInt(min));
  assert.equal(compound('repeat-later-low',[2,min]),overflow);
  assert.equal(compound('repeat-later-low',[1427,min+1426]),BigInt(min));
  assert.equal(compound('repeat-later-low',[1428,min+1426]),limit);
  assert.equal(compound('repeat-later-low',[1428,min+1425]),overflow);
  assert.equal(compound('repeat-mul-swapped',[max,0]),BigInt(max));
  assert.equal(compound('repeat-mul-swapped',[max,1]),overflow);
  assert.equal(compound('repeat-mul-swapped',[max,10001]),limit);
  // Exact signed literal inversion boundary, repeated accumulator and
  // ineligible variable subtraction/different-base forms stay checked.
  assert.equal(compound('repeat-min-literal-fallback',[1,min]),0n);
  assert.equal(compound('repeat-min-literal-fallback',[1,-1]),BigInt(max));
  assert.equal(compound('repeat-min-literal-fallback',[1,0]),overflow);
  assert.equal(compound('repeat-min-literal-fallback',[2,-1]),overflow);
  assert.equal(compound('repeat-double-adjust',[1,max]),overflow);
  assert.equal(compound('repeat-double-adjust',[0,max]),BigInt(max));
  assert.equal(compound('repeat-commuted-adjust',[1,max]),BigInt(max));
  assert.equal(compound('repeat-commuted-adjust',[2,max]),overflow);
  const rejected=[
    'program return 0',
    'program fn f(a:Int,b:Int)->Int{return add(a,b)} return f(1,0)',
    'program fn f(a:Bool,b:Int)->Int{return b} return f(false,0)',
    'program fn f(a:Int,b:Int)->Bool{return lt(a,b)} return f(0,0)',
    'program fn f(a:Int,b:Int)->Int{return add(add(a,1),b)} return f(0,0)',
    'program fn f(a:Int,b:Int)->Int{return div(a,3)} return f(0,0)',
    'program fn f(a:Int,b:Int)->Int{return div(a,-2)} return f(0,0)',
    'program fn s(x:Int,i:Int)->Int{return add(x,x)} fn f(a:Int,b:Int)->Int{return repeat(a,b,s)} return f(0,0)',
    'program fn s(x:Int,i:Int)->Int{return add(x,i)} fn f(a:Int,b:Int)->Int{return repeat(a,a,s)} return f(0,0)',
    'program fn s(x:Int,i:Int)->Int{return div(add(x,i),2)} fn f(a:Int,b:Int)->Int{return repeat(a,b,s)} return f(0,0)',
    'program fn u()->Int{return 0} fn f(a:Int,b:Int)->Int{return add(a,b)} return f(0,0)',
    'program fn f(a:Int,b:Int)->Int{return if lt(add(a,1),b) { a } else { b }} return f(0,0)',
    'program fn f(a:Int,b:Int)->Int{return if lt(a,b) { add(add(a,b),1) } else { b }} return f(0,0)',
    'program fn f(a:Int,b:Int)->Int{return if lt(a,b) { if eq(a,0) { a } else { b } } else { b }} return f(0,0)',
    'program fn f(a:Int,b:Int)->Int{return if lt(a,b) { div(a,3) } else { b }} return f(0,0)',
    'program fn f(a:Int,b:Int)->Int{return if not(eq(a,b)) { a } else { b }} return f(0,0)',
    'program fn u(a:Int)->Int{return a} fn f(a:Int,b:Int)->Int{return if lt(a,b) { u(a) } else { b }} return f(0,0)',
    ...[
      'if lt(x,i) { add(x,1) } else { x }',
      'if lt(x,i) { div(x,i) } else { add(x,1) }',
      'if lt(x,i) { add(add(x,i),1) } else { sub(x,1) }',
      'if lt(x,i) { if eq(i,0) { add(x,1) } else { sub(x,1) } } else { add(x,1) }',
      'if lt(add(x,1),i) { add(x,1) } else { sub(x,1) }',
      'if not(eq(x,i)) { add(x,1) } else { sub(x,1) }'
    ].map(s=>'program fn s(x:Int,i:Int)->Int{return '+s+'} fn f(a:Int,b:Int)->Int{return repeat(a,b,s)} return f(0,0)'),
    'program fn s(x:Int,i:Int)->Int{return if lt(x,i) { add(x,1) } else { sub(x,1) }} fn f(a:Int,b:Int)->Int{return repeat(a,a,s)} return f(0,0)',
    'program fn g(a:Int)->Int{return a} fn s(x:Int,i:Int)->Int{return if lt(x,i) { g(x) } else { sub(x,1) }} fn f(a:Int,b:Int)->Int{return repeat(a,b,s)} return f(0,0)'
  ];
  for(const s of rejected)assert.throws(()=>compilePair(s,mode),s);
  assert.throws(()=>compilePair(fixtures[0].source,'linux-x64'));
  assert.throws(()=>compilePair(Buffer.from(fixtures[0].source),mode));
  // Inert malformed object/instruction controls, never packaged or run.
  const raw=compilePair(fixtures[0].source,mode).object;
  for(const mutate of [
    b=>{b.writeUInt16LE(2,2)},b=>{b.writeUInt32LE(1,44)},b=>{b.writeUInt16LE(1,52)},
    b=>{b.writeUInt32LE(0xe0500020,56)},b=>{b[b.readUInt32LE(8)]=0x78},
    b=>{b.writeUInt32LE(5,b.readUInt32LE(8)+18)}
  ]){const b=Buffer.from(raw);mutate(b);assert.throws(()=>validateObject(b));}
  const code=validateObject(raw),forged=Buffer.from(code);
  forged[0]=0x53;assert.throws(()=>decode(forged),'nonvolatile push rejected');
  const j=code.indexOf(0x70);assert.ok(j>=0);const mid=Buffer.from(code);mid[j+1]=1;
  assert.throws(()=>decode(mid),'branch into instruction interior');
  const lazyCode=validateObject(compilePair(extraFixtures.find(f=>f.name==='lazy-min').source,mode).object),cond=lazyCode.indexOf(0x7d);
  assert.ok(cond>=0);const inner=Buffer.from(lazyCode);inner[cond+1]=1;
  assert.throws(()=>decode(inner),'conditional into instruction interior');
  const wrong=Buffer.from(lazyCode);wrong[cond]=0x75;
  assert.notDeepEqual(decode(wrong),decode(lazyCode),'valid opcode wrong signed comparison must disagree with independent reference');
  const compoundCode=validateObject(compilePair(compoundFixtures[0].source,mode).object);
  const bound=compoundCode.indexOf(Buffer.from('4181fa93050000','hex'));assert.ok(bound>=0);
  const falseFuel=Buffer.from(compoundCode);falseFuel.writeUInt32LE(1428,bound+3);
  assert.notDeepEqual(decode(falseFuel),decode(compoundCode),'altered fuel bound differs from reference');
  const back=compoundCode.lastIndexOf(0xeb);assert.ok(back>=0);const badBack=Buffer.from(compoundCode);badBack[back+1]=1;
  assert.throws(()=>decode(badBack),'backedge into instruction interior');
  const guard=compoundCode.indexOf(0x70);assert.ok(guard>=0);const unguarded=Buffer.from(compoundCode);unguarded[guard]=0x75;
  assert.notDeepEqual(decode(unguarded),decode(compoundCode),'overflow edge changed must disagree with reference');
  const selectedImm=compoundCode.indexOf(Buffer.from('b9ffffffff','hex'));assert.ok(selectedImm>=0);
  const wrongAddend=Buffer.from(compoundCode);wrongAddend.writeUInt32LE(1,selectedImm+1);
  assert.notDeepEqual(decode(wrongAddend),decode(compoundCode),'unselected/subtraction addend sign changed');
  const selectedAdd=compoundCode.indexOf(Buffer.from('4403c9','hex'));assert.ok(selectedAdd>=0);
  const wrongStore=Buffer.from(compoundCode);wrongStore[selectedAdd+2]=0xd1;
  assert.throws(()=>decode(wrongStore),'unsupported accumulator destination');
  console.log('Windows pair prior #128 parity:',unchanged+'/'+previous.rows.length,'COFF and text hashes');
  console.log('Windows pair prior #131 parity:',unchanged131+'/'+previous131.rows.length,'COFF and text hashes');
  console.log('Windows pair prior #132 parity:',unchanged132+'/'+previous132.rows.length,'unchanged COFF/text hashes, '+changed132+' eligible previous objects changed');
  console.log('Windows original compound corpus: both path costs=7, exact 1427-step boundary; '+selected+' independently proven single checked adjustment shapes, remaining compound shapes exact fallback');
  console.log('Windows pair typed leaf/interpreter:',fixtures.length+' objects, '+pairs+' independent numeric pairs, '+(rejected.length+2)+' gate and 15 inert decoder controls');
});

// Include last-success, last-overflow and one-step-too-late overflow
// in native probes without changing the pinned benchmark edge inputs.
const edgePairs=[];
for(const n of [0,1,2,1426,1427,1428,10000,10001,-1]){
  const k=Math.min(1427,Math.max(n,0)),sum=k*(k-1)/2;
  for(const seed of [-1,0,1,2147483647-sum,2147483648-sum,-2147483648+k,-2147483649+k])
    if(seed<=2147483647&&seed>=-2147483648)edgePairs.push([n,seed]);
}
const inputsFor=f=>f.name==='repeat-mixed-threshold'?f.pairs.concat(edgePairs):f.pairs;
test('Monotone range, checked replay and seven-node exhaustion',()=>{
  const f=fixtures.find(v=>v.name==='repeat-mixed-threshold');
  for(const p of edgePairs)assert.equal(interpreted(f,...p),expected(f,p));
  const sum=1427*1426/2,top=2147483647-sum,bottom=-2147483648+1427;
  for(const [x,delta,end] of [[top,1,2147483647n],[bottom,-1,-2147483648n]]){
    assert.equal(interpreted(f,1427,x),end);
    assert.equal(interpreted(f,1428,x),2147483650n);
    for(const n of [1427,1428,10000])assert.equal(interpreted(f,n,x+delta),2147483648n);
    assert.equal(interpreted(f,10001,x+delta),2147483650n);
  }
});
// Register native-only test on the platform it actually qualifies; the
// static compiler/decoder/interpreter tests above run on every platform.
if(process.platform==='win32'&&process.arch==='x64')test('Windows private pair: ML64 reference, linked-byte validation and native ABI caller',()=>{
  const link=process.env.RUNELLE_LINK,sdk=process.env.RUNELLE_KERNEL32;
  assert.ok(link&&path.isAbsolute(link)&&fs.statSync(link).isFile(),'Set RUNELLE_LINK');
  assert.ok(sdk&&path.isAbsolute(sdk)&&fs.statSync(sdk).isFile(),'Set RUNELLE_KERNEL32');
  const ml=path.join(path.dirname(link),'ml64.exe');
  assert.ok(fs.statSync(ml).isFile(),'MSVC x64 ml64');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'runelle-win-pair-'));let logical=0,probes=0;
  function tool(exe,args){
    const r=spawnSync(exe,args,{cwd:dir,windowsHide:true,timeout:30000,maxBuffer:4*1024*1024});
    if(r.error)throw r.error;
    assert.equal(r.status,0,exe+' '+r.stderr.toString()+' '+r.stdout.toString());return r.stdout;
  }
  const read=n=>fs.readFileSync(path.join(dir,n));
  const write=(n,b)=>fs.writeFileSync(path.join(dir,n),b);
  try{
    for(const f of fixtures){
      const o=compilePair(f.source,mode).object,code=validateObject(o);
      write('pair.obj',o);write('reference.asm',reference(f));
      const host=caller(inputsFor(f));write('host.asm',host.source);
      tool(ml,['/nologo','/c','/Foreference.obj','reference.asm']);
      tool(ml,['/nologo','/c','/Fohost.obj','host.asm']);
      const ref=referenceText(read('reference.obj'));
      // Both generated and independently assembled instruction streams
      // decode to identical normalized instructions and target indices.
      assert.deepEqual(decode(code),decode(ref),f.name+' ML64 reference semantics/layout');
      tool(link,['/nologo','/nodefaultlib','/entry:start','/subsystem:console','/machine:x64',
        '/incremental:no','/Brepro','/WX','/map:main.map','/out:main.exe','pair.obj','reference.obj','host.obj',sdk]);
      const pe=read('main.exe'),map=read('main.map').toString('utf8');
      verifyLinked(pe,map,'pairi32',code);verifyLinked(pe,map,'pairref',ref);
      // Only the two approved linked symbols in this trusted host run
      // after independent source/decoder/assembler and PE byte validation.
      const bytes=tool(path.join(dir,'main.exe'),[]);
      assert.equal(bytes.length,host.inputs.length*8);
      for(const [i,[a,b]]of host.inputs.entries()){
        assert.equal(bytes.readBigInt64LE(i*8),expected(f,[a,b]),f.name+' native pair '+a+','+b);
      }
      logical+=inputsFor(f).length;probes+=host.inputs.length*2;
      console.log('Windows pair native case:',f.name,'COFF SHA256',hash(o),'code SHA256',hash(code),'reference SHA256',hash(ref),'PE SHA256',hash(pe),'probes='+host.inputs.length*2);
      for(const n of ['pair.obj','reference.asm','host.asm','reference.obj','host.obj','main.map','main.exe'])fs.rmSync(path.join(dir,n),{force:true});
    }
    console.log('Windows pair native ABI qualification:',fixtures.length+'/'+fixtures.length,'objects',logical+' logical inputs',probes+' direct calls (candidate/reference, clean/dirty upper halves), shadow/alignment/RSP/GPR/XMM probes');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}); else test('Foreign host: compile-only COFF artifact and unsupported native targets',()=>{
  // Explicitly qualify the cross-target producer without pretending to
  // execute Windows bytes. There is no native execution API on this module.
  const module=require('./windows-pair');
  assert.deepEqual(Object.keys(module),['compilePair']);
  const a=module.compilePair(fixtures[0].source,'windows-x64');
  assert.deepEqual(Object.keys(a).sort(),['object','type']);
  assert.ok(Buffer.isBuffer(a.object));assert.equal(a.object.readUInt16LE(0),0x8664);
  assert.deepEqual(decode(validateObject(a.object)),decode(validateObject(module.compilePair(fixtures[0].source,'windows-x64').object)));
  for(const target of ['linux-x64','macos-x64','macos-arm64','wasm32',undefined])
    assert.throws(()=>module.compilePair(fixtures[0].source,target),'foreign target '+target);
  console.log('Windows pair foreign host:',process.platform,process.arch,'compile-only COFF verified; no native execution');
});
