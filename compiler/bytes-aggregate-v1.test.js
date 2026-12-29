'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runResult, runEnumResult, parseScalar } = require('../runelle/pure');
const { verify } = require('../runelle/verify');
const { replay } = require('../runelle/replay');
const { emitPure } = require('./pure');
const { lower } = require('./scalar');
const { native } = require('./native');
const { emitPureBytesV1 } = require('./bytes-v1');
const { emitPackedWasmBytesV1 } = require('./bytes-wasm-v1');
const { emitAggregateBytesV1, emitAggregateEnumBytesV1,
  prepareAggregateBytesV1, prepareAggregateEnumBytesV1 } = require('./bytes-aggregate-v1');

// Exact synthetic #87 source (blob c60226a2...). It is not available in this
// independent stack and is embedded here for reproducible testing.
const pixel = "program input Bytes\nstruct Bgra(b:Int,g:Int,r:Int,a:Int)\nenum PixelResult(InvalidLength,Converted:Bgra)\nfn premultiply(c:Int,a:Int)->Int {\n  return div(add(mul(c,a),127),255)\n}\nfn fromRgba(r:Int,g:Int,b:Int,a:Int)->Bgra {\n  return Bgra(premultiply(b,a),premultiply(g,a),premultiply(r,a),a)\n}\nfn convert(bytes:Bytes)->PixelResult {\n  return if eq(length(bytes),4) {\n    PixelResult.Converted(fromRgba(byte(bytes,0),byte(bytes,1),byte(bytes,2),byte(bytes,3)))\n  } else {PixelResult.InvalidLength()}\n}\nreturn convert(input())\n";
const empty = new Uint8Array();
const one = Uint8Array.of(255);
const sample = Uint8Array.of(1,128,255,128);
const invalid = new Uint8Array(5);
const faults = {Overflow:1n,Division:2n,Limit:3n,Bounds:4n,MissingInput:5n,InputLimit:6n};
function rejects(action,code) { assert.throws(action,e => e.detail?.code === code); }
const envelope = (tag,fields=[],status=0n) =>
  [1n,status,BigInt(tag),BigInt(fields.length),...fields.map(BigInt),...Array(8-fields.length).fill(0n)];
const pixelResult = (b,g,r,a) => ({tag:'Converted',value:{b,g,r,a}});
const invalidResult = {tag:'InvalidLength'};
const ordinary = value => JSON.parse(JSON.stringify(value));
function oracle([r,g,b,a]) {
  const premultiply = c=>Number((BigInt(c)*BigInt(a)+127n)/255n);
  return pixelResult(premultiply(b),premultiply(g),premultiply(r),a);
}
const record = 'program input Bytes struct R(x:Int,y:Bool)' +
  ' fn pair(x:Int,y:Bool)->R{return R(x,y)} return pair(byte(input(),0),lt(0,length(input())))';
const scalarEnum = 'program input Bytes enum Maybe(No,Yes:Bool)' +
  ' return if lt(0,length(input())) {Maybe.Yes(eq(byte(input(),0),255))} else {Maybe.No()}';
const longField = 'f'.repeat(4100);
const hugeRecord = 'program input Bytes struct R(' + longField +
  ':Int) return R(if eq(length(input()),0) {add(2147483647,1)} else {1})';

test('Aggregate Bytes V1 detached schema, strict envelope, snapshots and preserved gates', () => {
  const p = emitAggregateEnumBytesV1(pixel,'PixelResult');
  const valid = p.decode(envelope(1,[128,64,1,128]));
  assert.deepEqual(valid,runEnumResult(pixel,sample,'PixelResult'));
  assert.equal(Object.getPrototypeOf(valid),null);
  assert.equal(Object.getPrototypeOf(valid.value),null);
  assert.ok(Object.isFrozen(valid) && Object.isFrozen(valid.value));
  assert.deepEqual(Object.keys(valid.value),['b','g','r','a']);
  const invalid = p.decode(envelope(0));
  assert.equal(invalid.tag,'InvalidLength');
  assert.equal(Object.hasOwn(invalid,'value'),false);
  assert.ok(Object.isFrozen(invalid));
  for (const [code,status] of Object.entries(faults))
    rejects(() => p.decode(envelope(-1,[],status)),code);

  const malformed = [];
  function mutate(index,value) { const words=envelope(1,[128,64,1,128]); words[index]=value; return words; }
  malformed.push(mutate(0,2n),mutate(1,7n),mutate(2,2n),mutate(3,3n),mutate(8,1n),
    mutate(4,2147483648n),mutate(4,-2147483649n),mutate(4,128),mutate(4,'128'),
    envelope(0,[1]),envelope(-1,[1],1n),envelope(0,[],1n));
  const hole = envelope(0); delete hole[4]; malformed.push(hole);
  const accessor = envelope(0); Object.defineProperty(accessor,'4',{get(){throw new Error('must not read getter');}});
  malformed.push(accessor);
  const extra = envelope(0); extra.extra=0n; malformed.push(extra);
  malformed.push(envelope(0).slice(0,-1), new Array(12).fill(0));
  for(const words of malformed) assert.throws(()=>p.decode(words),/Invalid Aggregate Bytes V1 result/);
  const r = emitAggregateBytesV1(record,'R');
  assert.deepEqual(r.decode(envelope(-1,[255,1])),runResult(record,one,'R'));
  assert.throws(()=>r.decode(envelope(-1,[255,2])),/Invalid Aggregate Bytes V1 result/);
  assert.throws(()=>r.decode(envelope(0,[255,1])),/Invalid Aggregate Bytes V1 result/);
  const e = emitAggregateEnumBytesV1(scalarEnum,'Maybe');
  assert.deepEqual(e.decode(envelope(1,[1])),runEnumResult(scalarEnum,one,'Maybe'));
  assert.throws(()=>e.decode(envelope(1,[2])),/Invalid Aggregate Bytes V1 result/);

  const backing=Uint8Array.of(5,1,128,255,128,9);
  const view=backing.subarray(1,5);
  Object.defineProperty(view,'length',{get(){throw Error('must not read getter');}});
  view[Symbol.iterator]=()=>{throw Error('must not use iterator');};
  const prepared=prepareAggregateEnumBytesV1(pixel,view,'PixelResult');
  backing.fill(0);
  assert.deepEqual(prepared.bytes,[1,128,255,128]);
  assert.ok(Object.isFrozen(prepared.bytes));
  rejects(()=>prepareAggregateEnumBytesV1(pixel,undefined,'PixelResult'),'MissingInput');
  rejects(()=>prepareAggregateEnumBytesV1(pixel,'RGBA','PixelResult'),'InputType');
  rejects(()=>prepareAggregateEnumBytesV1(pixel,new Uint8Array(new SharedArrayBuffer(4)),'PixelResult'),'InputType');
  rejects(()=>prepareAggregateEnumBytesV1(pixel,new Uint8Array(257),'PixelResult'),'InputLimit');
  const detached=new Uint8Array(4); structuredClone(detached.buffer,{transfer:[detached.buffer]});
  rejects(()=>prepareAggregateEnumBytesV1(pixel,detached,'PixelResult'),'InputType');
  rejects(()=>prepareAggregateEnumBytesV1(pixel,undefined,'Wrong'),'ResultType');
  rejects(()=>prepareAggregateBytesV1(pixel,undefined,'PixelResult'),'UnsupportedResult');
  rejects(()=>prepareAggregateBytesV1('program input Bytes struct R(x:Int) return R(true)',undefined,'R'),'Type');

  // Size is checked on the successful detached output, not during source
  // validation and not before language evaluation/fault.
  const huge=prepareAggregateBytesV1(hugeRecord,empty,'R');
  rejects(()=>huge.decode(envelope(-1,[1])),'ResultSize');
  rejects(()=>huge.decode(envelope(-1,[],1n)),'Overflow');
  rejects(()=>runResult(hugeRecord,one,'R'),'ResultSize');
  rejects(()=>runResult(hugeRecord,empty,'R'),'Overflow');

  for (const target of [parseScalar,emitPure,lower,native,verify,emitPureBytesV1,emitPackedWasmBytesV1])
    rejects(()=>target(pixel),'ScalarRoot');
  rejects(()=>replay(pixel,[]),'ScalarRoot');
  for (const s of [
    'program input Bytes struct A(x:Int) struct R(a:A) return R(A(0))',
    'program input Bytes struct R(x:Bytes) return R(input())',
    'program input Bytes struct R(x:Int) fn f()->Bytes{return input()} return R(0)',
    'program input Bytes struct R(x:Int) return R(length(if true {input()} else {input()}))',
    'program input Bytes struct R(x:Int) fn f(x:Int)->Int requires true {return x} return R(0)',
    'program input Bytes struct R(x:Int) enum E(No,Yes:R) return match(E.No()){No()->R(0),Yes(p)->p}',
    'program input Bytes struct R(a:Int,b:Int,c:Int,d:Int,e:Int,f:Int,g:Int,h:Int,i:Int) return R(0,0,0,0,0,0,0,0,0)',
    'program input Bytes enum E(A,B,C,D,F,G,H,I,J) struct R(x:Int) return R(0)',
    'program input Bytes struct A(x:Int) struct B(x:Int) struct C(x:Int) struct D(x:Int) struct E(x:Int) struct F(x:Int) struct G(x:Int) struct H(x:Int) struct R(x:Int) return R(0)',
  ]) rejects(()=>emitAggregateBytesV1(s,'R'),'UnsupportedAggregateBytesProfile');
  rejects(()=>emitAggregateBytesV1('program input Bytes const k:Int = 1; struct R(x:Int) return R(k)','R'),'UnsupportedConstants');
});

const root='return convert(input())\n';
assert.ok(pixel.endsWith(root));
const padded=n=>pixel.slice(0,-root.length)+
  'fn keep(x:PixelResult,i:Int)->PixelResult{return x}\nreturn repeat('+n+',convert(input()),keep)';

const cases = [
  {source:pixel,name:'PixelResult',enums:true,inputs:[
    [empty,invalidResult],[new Uint8Array(1),invalidResult],[new Uint8Array(2),invalidResult],
    [new Uint8Array(3),invalidResult],[invalid,invalidResult],[new Uint8Array(256),invalidResult],
    [undefined,'MissingInput'],[new Uint8Array(257),'InputLimit'],
    ...[[0,0,0,0],[255,128,1,0],[255,128,1,255],[1,128,255,128],
      [127,128,255,1],[128,127,254,254],[255,255,255,255]]
      .map(rgba=>[Uint8Array.from(rgba),oracle(rgba)]),[empty,invalidResult],[sample,oracle(sample)]]},
  {source:padded(9945),name:'PixelResult',enums:true,inputs:[[sample,oracle(sample)],[invalid,invalidResult]]},
  {source:padded(9946),name:'PixelResult',enums:true,inputs:[[sample,'Limit'],[invalid,invalidResult]]},
  {source:padded(9990),name:'PixelResult',enums:true,inputs:[[invalid,invalidResult],[sample,'Limit']]},
  {source:padded(9991),name:'PixelResult',enums:true,inputs:[[invalid,'Limit']]},
  {source:record,name:'R',inputs:[[one,{x:255,y:true}],[empty,'Bounds']]},
  {source:scalarEnum,name:'Maybe',enums:true,inputs:[[empty,{tag:'No'}],[one,{tag:'Yes',value:true}],
    [Uint8Array.of(0),{tag:'Yes',value:false}]]},
  {source:'program input Bytes struct R(x:Int,y:Int) return R(byte(input(),0),div(1,0))',
    name:'R',inputs:[[empty,'Bounds'],[one,'Division']]},
  {source:'program input Bytes struct R(x:Int,y:Int) return R(div(1,0),byte(input(),0))',
    name:'R',inputs:[[empty,'Division']]},
  {source:'program input Bytes struct R(x:Int) fn keep(x:R,i:Int)->R{return x} return repeat(0,R(byte(input(),0)),keep)',
    name:'R',inputs:[[empty,'Bounds'],[one,{x:255}]]},
  {source:'program input Bytes struct R(x:Int,y:Bool) fn project(v:R)->Int{return v.x} return R(project(R(-2147483648,true)),false)',
    name:'R',inputs:[[empty,{x:-2147483648,y:false}]]},
  {source:hugeRecord,name:'R',inputs:[[empty,'Overflow'],[one,'ResultSize']]},
];

const artifact = c => (c.enums ? emitAggregateEnumBytesV1 : emitAggregateBytesV1)(c.source,c.name);
const interpret = (c,input) => (c.enums ? runEnumResult : runResult)(c.source,input,c.name);
test('Aggregate Bytes V1 independent source fixture and scalar/aggregate literal witnesses', () => {
  for(const c of cases) {
    const a=artifact(c);
    assert.equal(a.rust,artifact(c).rust);
    assert.doesNotMatch(a.rust,/\bunsafe\b|extern "C"|#\[no_mangle\]/);
    for(const [input,expected] of c.inputs) {
      if(typeof expected==='string') rejects(()=>interpret(c,input),expected);
      else assert.deepEqual(ordinary(interpret(c,input)),expected);
    }
  }
});

test('Aggregate Bytes V1 actual Rust pixel batch and generic envelope parity', t => {
  const tool=spawnSync('rustc',['--version'],{encoding:'utf8',timeout:10000,windowsHide:true});
  if(tool.error?.code==='ENOENT' && process.env.CI!=='true')
    return t.skip('Rust toolchain unavailable (mandatory on CI)');
  assert.equal(tool.error,undefined); assert.equal(tool.status,0,tool.stderr);
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'runelle-aggregate-bytes-'));
  try {
    const src=[], calls=[], checks=[];
    for(const [id,c] of cases.entries()) {
      const a=artifact(c);
      src.push('mod p'+id+' {\n'+a.rust+'\n}');
      for(const [input,expected] of c.inputs) {
        const arg=input===undefined ? 'None' : 'Some(&['+[...input].map(x=>x+'u8').join(',')+'])';
        calls.push('println!("{:?}",p'+id+'::execute_aggregate_bytes_v1('+arg+'));');
        checks.push({c,input,expected,a});
      }
    }
    // Independent wide-integer oracle, same 65,536 channel/alpha coverage
    // as #87, no per-pixel output or generated source literals.
    calls.push(`
let mut pixels = 0u32; let mut pairs = 0u32;
for a in 0u8..=255 {
  for c in (0u16..=255).step_by(3) {
    let rgba = [c as u8, (c+1).min(255) as u8, (c+2).min(255) as u8, a];
    let premul = |v:u8| (i64::from(v)*i64::from(a)+127)/255;
    assert_eq!(p0::execute_aggregate_bytes_v1(Some(&rgba)),
      [1,0,1,4,premul(rgba[2]),premul(rgba[1]),premul(rgba[0]),i64::from(a),0,0,0,0]);
    pixels+=1; pairs+=u32::from((256-c).min(3));
  }
}
assert_eq!(pixels,22016); assert_eq!(pairs,65536);
println!("pixels={} pairs={}",pixels,pairs);
`);
    src.push('fn main(){\n'+calls.join('\n')+'\n}');
    fs.writeFileSync(path.join(dir,'test.rs'),src.join('\n'));
    const exe=path.join(dir,process.platform==='win32'?'test.exe':'test');
    const built=spawnSync('rustc',['--edition=2021','-Dwarnings','test.rs','-o',exe],
      {cwd:dir,encoding:'utf8',timeout:30000,maxBuffer:1024*1024,windowsHide:true});
    assert.equal(built.error,undefined); assert.equal(built.status,0,built.stderr);
    const actual=spawnSync(exe,[],{cwd:dir,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,windowsHide:true});
    assert.equal(actual.error,undefined); assert.equal(actual.status,0,actual.stderr);
    assert.equal(actual.stderr,'');
    const lines=actual.stdout.trim().split(/\r?\n/);
    assert.equal(lines.pop(),'pixels=22016 pairs=65536');
    assert.equal(lines.length,checks.length);
    for(const [i,{c,input,expected,a}] of checks.entries()) {
      assert.match(lines[i],/^\[-?\d+(?:, -?\d+){11}\]$/);
      const wire=lines[i].slice(1,-1).split(', ').map(BigInt);
      if(typeof expected==='string') {
        if(expected!=='ResultSize') assert.deepEqual(wire,envelope(-1,[],faults[expected]));
        else assert.equal(wire[1],0n); // successful evaluation, detached size fault after
        rejects(()=>a.decode(wire),expected);
      } else assert.deepEqual(a.decode(wire),interpret(c,input));
    }
    console.log('Aggregate Bytes V1 actual Rust:',checks.length,'typed/fault cases; 22016 pixels / 65536 channel-alpha pairs;',tool.stdout.trim());
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
