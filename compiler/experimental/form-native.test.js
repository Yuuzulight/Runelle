'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const {join}=require('node:path');
const {lower,prepare}=require('./form-ir');
const {result}=require('./form-layout');
const {compile}=require('./form-native');
const {run}=require('../../runelle/pure');
const reference=require('./form-reference');
const {validate,linked}=require('./form-object-check');
const incantation=`system
form Incantation(tier:Int, mana:Int, duration:Int)

art cast(spell:Incantation)->Int {
  return mul(spell.tier, 10)
}

return cast(generate Incantation(25, 100, 50))
`;
const catalyst='system form Catalyst(potency:Int, stability:Int) ';
const typedChoose=catalyst+
  'art pick(second:Bool,a:Catalyst,b:Catalyst)->Catalyst{return if second {b} else {a}} '+
  'return pick(true,generate Catalyst(120,80),generate Catalyst(250,60)).potency';
const typedStrongest=catalyst+
  'art higher(a:Catalyst,b:Catalyst)->Catalyst{return if lt(b.potency,a.potency){a}else{b}} '+
  'return higher(generate Catalyst(120,80),generate Catalyst(250,60)).potency';
const inline=catalyst+'return generate Catalyst(250,60).potency';

const s='program struct S(x:Int,y:Bool) ';
const pair='program struct P(a:Int,b:Int) fn first(x:P,y:P)->Int{return x.a} return ';
const div='div(7,0)',ov='add(2147483647,1)';
let deep=s+'fn f0(a:S)->Int{return a.x} ';
for (let i=1;i<=12;i++) deep+='fn f'+i+'(a:S)->Int{return add(f'+(i-1)+'(a),f'+(i-1)+'(a))} ';
deep+='return f12(S(0,true))';
const many=Array.from({length:16},(_,i)=>'a'+i+':S').join(',');
const args=Array.from({length:16},(_,i)=>'S('+i+',false)').join(',');
const fixtures=[
  incantation,typedChoose,typedStrongest,inline,
  typedChoose.replace('true','false'),typedStrongest.replace('120','260'),
  typedChoose.replace('120',div),typedChoose.replace('250',ov),
  s+'return not(S(-2147483648,true).y)',
  s+'return S(-2147483648,false).x',
  s+'return S(div(-7,2),true).x',
  s+'return S(div(-2147483648,-1),true).y',
  s+'return S(sub(-2147483648,1),false).x',
  s+'return S(mul(-2147483648,-2147483648),true).x',
  s+'return if eq(1,1) {S(9,true)} else {S('+div+',false)}.x',
  s+'fn g()->S{return S(8,false)} fn f(a:S)->S{return a} return f(f(g())).x',
  s+'fn last('+many+')->Int{return sub(a15.x,a0.x)} return last('+args+')',
  pair+'first(P(1,'+div+'),P('+ov+',2))',
  pair+'first(P('+ov+','+div+'),P(1,2))',
  pair+'first(P(1,2),P(3,'+div+'))',
  'program struct A(x:Int,b:Bool) struct B(x:Int,b:Bool) '+
    'fn f(a:A,b:B)->Bool{return if a.b {b.b} else {false}} return f(A(0,true),B(1,true))',
  ...['a','b','c','d'].map(k=>'program struct R(a:Int,b:Bool,c:Int,d:Bool) '+
    'fn echo(x:R)->R{return x} return echo(R(2147483647,false,-1,true)).'+k),
  deep
];

// Spend an exact prefix of the unchanged interpreter's 10,000 visits.
// This repeat is only in the oracle, never in a compiled source.
function oracle(source,type,budget,units=[],input) {
  if (budget!==10000) {
    const at=source.lastIndexOf('return');
    source=source.slice(0,at)+(source.startsWith('system')?'art':'fn')+
      ' pad(x:Bool,i:Int)->Bool{return x} return if repeat('+(9996-budget)+',true,pad) {'+
      source.slice(at+6)+'} else {'+(type==='Bool'?'false':type==='String'?'""':'0')+'}';
  }
  try { return {value:run(source,input,units)}; }
  catch (e) {
    if (!['Limit','Overflow','Division','Bounds','Capacity','Storage'].includes(e.detail?.code)) throw e;
    return {fault:e.detail.code};
  }
}

test('fixed Forms1 private ABI, object and interpreter qualification',()=>{
  const target='linux-x64';
  assert.equal(require('node:crypto').createHash('sha256').update(incantation).digest('hex'),
    '14156eb5cf402d5d37d2a4209a996297c786f527e1375b7c27abcc63345d136d');
  for (const bad of [undefined,'darwin-x64','linux-arm64','win32-x64'])
    assert.throws(()=>compile(incantation,lower(incantation),bad),/Unsupported target/);
  assert.throws(()=>compile(incantation,lower(inline),target),/Invalid form IR/);
  const big='program struct A(a:Int,b:Int,c:Int,d:Int,e:Int) return 1';
  assert.throws(()=>compile(big,lower(big),target),/Invalid form layout/);
  qualify(fixtures,deep,{lower,prepare},compile,'UnsupportedData');
});

test('fixed Choose1 selectors through private Slots1 calls',()=>{
  const {choose,cases,deep}=require('./form-choose-cases');
  const {selectors}=require('./form-ir');
  const {compileSelector}=require('./form-native');
  const wire=selectors.lower(choose);
  assert.equal(require('node:crypto').createHash('sha256').update(choose).digest('hex'),
    '05aa4b64b1bba617cee1f54727a5370ba5bfd3b1f3ff35be6ea63632082795d7');
  assert.throws(()=>compile(choose,wire,'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileSelector(choose,wire,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileSelector(choose,lower(inline),'linux-x64'),/Invalid form IR/);
  const changed=JSON.parse(wire);
  changed[3][0][3]=1;
  assert.throws(()=>compileSelector(choose,JSON.stringify(changed),'linux-x64'),/Invalid form IR/);
  const big=choose.replace('stability:Int','stability:Int,a:Int,b:Int,c:Int')
    .replace('120, 80','120, 80,1,2,3').replace('250, 60','250, 60,1,2,3');
  assert.throws(()=>compileSelector(big,selectors.lower(big),'linux-x64'),/Invalid form layout/);
  qualify(cases.map(([source])=>source),deep,selectors,compileSelector,'UnsupportedGenerics',new Map([[choose,12]]));
});

test('fixed Grant1 selectors through private Slots1 calls',()=>{
  const {strongest,cases,deep}=require('./form-grant-cases');
  const {grants}=require('./form-ir');
  const {compileGrant,compileSelector}=require('./form-native');
  const wire=grants.lower(strongest);
  assert.equal(require('node:crypto').createHash('sha256').update(strongest).digest('hex'),
    '7700a736a8e436d5f2c273408e2e68f9fd1bfa81e01eddadb6da9aaf956191fa');
  assert.throws(()=>compileSelector(strongest,wire,'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileGrant(strongest,wire,'win32-x64'),/Unsupported target/);
  const wrong=JSON.parse(wire);
  wrong[4][0][3]=0;
  assert.throws(()=>compileGrant(strongest,JSON.stringify(wrong),'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileGrant(strongest.replace('120, 80','120, 81'),wire,'linux-x64'),/Invalid form IR/);
  const big=strongest.replace('stability:Int','stability:Int,a:Int,b:Int,c:Int')
    .replace('120, 80','120, 80,1,2,3').replace('250, 60','250, 60,1,2,3');
  assert.throws(()=>compileGrant(big,grants.lower(big),'linux-x64'),/Invalid form layout/);
  qualify(cases.map(([source])=>source),deep,grants,compileGrant,'UnsupportedTraits',
    new Map([[strongest,18]]));
});

test('fixed Mono1 identity and mixed programs through private Slots1 calls',()=>{
  const {mixed,cases,deep,incantation,choose,strongest}=require('./form-mono-cases');
  const {mono}=require('./form-ir');
  const {compileMono}=require('./form-native');
  const wire=mono.lower(mixed);
  assert.throws(()=>compileMono(mixed,wire,'darwin-x64'),/Unsupported target/);
  assert.throws(()=>compileMono(incantation,lower(incantation),'linux-x64'),/Invalid form IR/);
  const missing=JSON.parse(wire);
  missing[3][0].pop();
  assert.throws(()=>compileMono(mixed,JSON.stringify(missing),'linux-x64'),/Invalid form IR/);
  const big='program struct S(a:Int,b:Int,c:Int,d:Int,e:Int) fn hold<T>(x:T)->T{return x} '+
    'return hold<S>(S(1,2,3,4,5)).a';
  assert.throws(()=>compileMono(big,mono.lower(big),'linux-x64'),/Invalid form layout/);
  const refusal=source=>{
    const p=require('../../runelle/pure').parse(source);
    return p.hasTraits?'UnsupportedTraits':p.hasGenerics?'UnsupportedGenerics':'UnsupportedData';
  };
  qualify(cases.map(([s])=>s),deep,mono,compileMono,refusal,
    new Map([[incantation,9],[choose,12],[strongest,18]]));
});

test('fixed Body1 expressions and static calls through private Slots1',()=>{
  const body=require('./form-body');
  const {pair,cases}=require('./form-body-cases');
  const {compileBody,compileMono}=require('./form-native');
  const wire=body.lower(pair);
  assert.throws(()=>compileMono(pair,wire,'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileBody(pair,wire,'darwin-x64'),/Unsupported target/);
  const changed=JSON.parse(wire);
  changed[4][2][3][2][2]=0;
  assert.throws(()=>compileBody(pair,JSON.stringify(changed),'linux-x64'),/Invalid form IR/);
  const big='program struct A(x:Int,b:Int,c:Int,d:Int,e:Int) struct B(x:Int,b:Int,c:Int,d:Int,e:Int) '+
    'fn f(a:A)->Int{return a.x} fn g(b:B)->Int{return b.x} return 1';
  assert.throws(()=>compileBody(big,body.lower(big),'linux-x64'),/Invalid form layout/);
  const refusal=s=>require('../../runelle/pure').parse(s).hasTraits?'UnsupportedTraits':'UnsupportedData';
  qualify(cases.map(([source])=>source),null,body,compileBody,refusal);
});

test('checked source templates, static grants and exact limits through Slots1',()=>{
  const body=require('./form-source');
  const {compileSourceBody}=require('./form-native');
  const {cases,rich,deep,full,over}=require('./form-source-cases');
  const {incantation,choose,strongest}=require('./form-mono-cases');
  const wire=body.lower(rich);
  assert.throws(()=>compileSourceBody(rich,wire,'win32-x64'),/Unsupported target/);
  const wrong=JSON.parse(wire);
  wrong[4][0][3]=1;
  assert.throws(()=>compileSourceBody(rich,JSON.stringify(wrong),'linux-x64'),/Invalid body IR/);
  assert.throws(()=>compileSourceBody(rich.replace('8,true','7,true'),wire,'linux-x64'),/Invalid body IR/);
  const big='program struct S(a:Int,b:Int,c:Int,d:Int,e:Int) fn id<T>(x:T)->T{return x} '+
    'return id<S>(S(1,2,3,4,5)).a';
  assert.throws(()=>compileSourceBody(big,body.lower(big),'linux-x64'),/Invalid form layout/);
  const refusal=s=>{
    const p=require('../../runelle/pure').parse(s);
    return p.hasTraits?'UnsupportedTraits':p.hasGenerics?'UnsupportedGenerics':'UnsupportedData';
  };
  qualify(cases.map(([s])=>s),deep,body,compileSourceBody,refusal,
    new Map([[incantation,9],[choose,12],[strongest,18]]),new Map([
      [full,{value:0,spent:10000}],[over,{fault:'Limit',spent:10000}],[rich,{value:4,spent:61}]
    ]));
});

function qualify(fixtures,deep,{lower,prepare},compile,rejection,exact,boundaries=new Map(),extra=[],decodeResult=result,linkedSource=false,input,moreFrames=[]) {
  const text=decodeResult===require('./form-text').decode;
  const stride=text?80:16;
  const frame=input===undefined?undefined:require('./form-input').encode(input);
  const variable=compile===require('./form-native').compilePairInput3;
  const derived=variable || compile===require('./form-native').compilePairInput2;
  const typed=derived || compile===require('./form-native').compilePairInput;
  assert(!moreFrames.length || typed);
  const frames=[frame,...moreFrames];
  // One host is built for one checked schema across all linked fixtures.
  const bindPair=variable?require('./form-pair-input').variable:derived?require('./form-pair-input').derive:require('./form-pair-input').forSource;
  const codec=typed?bindPair(fixtures[0]):null;
  let descriptor,mask;
  if (derived) {
    // Obtain the native host's expected bytes from parser declarations,
    // independently of both the wire lowering and the transport codec.
    const [[name,d],[inputName,rows],[outputName,results]]=
      require('../../runelle/pure').parse(fixtures[0]).data;
    const fields=[...d.members].map(([k,m])=>[k,m.type]);
    descriptor=JSON.stringify([[name,fields],[inputName,rows.element,rows.capacity],
      [outputName,results.element,results.capacity]]);
    assert.equal(descriptor,codec.descriptor);
    mask=Number(fields[0][1]==='Bool')+2*Number(fields[1][1]==='Bool');
  }
  if (typed) {
    for (const s of fixtures) {
      const candidate=bindPair(s);
      assert.equal(candidate.tag,codec.tag);
      assert.equal(candidate.descriptor,codec.descriptor);
    }
    for (const f of frames) codec.unpack(f);
  }
  if (frame) assert.deepEqual(require('./form-input').decode(frame),Array.from(input));
  const budgets=[...Array.from({length:129},(_,i)=>i),9999,10000,...extra];
  assert(budgets.every(x=>Number.isInteger(x) && x>=0 && x<=10000));
  const native=process.platform==='linux' && process.arch==='x64';
  const target='linux-x64';
  const cwd=fs.mkdtempSync(join(require('node:os').tmpdir(),'forms-'));
  const read=name=>fs.readFileSync(join(cwd,name));
  const tool=(file,args,input)=>execFileSync(file,args,{cwd,input,timeout:5000,
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
  let records=0;
  const counts={};
  try {
    if (native) {
      tool('as',['--64',...(frame?['--defsym','INPUT_FRAME=1']:[]),
        ...(text?['--defsym','TEXT_RESULT=1']:[]),'-o','probe.o',join(__dirname,'form-probe.s')]);
      tool('cc',['-std=c11','-Wall','-Werror','-O2','-c','-x','c','-','-o','host.o'],`
#include <stdint.h>
#include <stdio.h>
struct result { int64_t word; uint64_t spent; };
_Static_assert(sizeof(struct result)==16,"return layout");
${text?'unsigned char text_copy[64];':''}
struct frame { uint32_t version,length; uint8_t bytes[256]; };
_Static_assert(sizeof(struct frame)==264,"frame size");
_Static_assert(__builtin_offsetof(struct frame,bytes)==8,"frame displacement");
extern struct result probe(uint32_t${frame?',struct frame':''});
${frame?`
static int valid(struct frame f) {
  if (f.version!=1 || f.length>256) return 0;
  ${variable?`
  static const unsigned char expected[]={${[...Buffer.from(descriptor)].join(',')}};
  if (f.length<4 || f.bytes[0]!=3 || f.bytes[1]!=sizeof expected ||
      f.bytes[2]!=8 || f.bytes[3]>8) return 0;
  unsigned n=f.bytes[3];
  if (f.length!=4+8*n+sizeof expected) return 0;
  for (unsigned j=0;j<sizeof expected;j++) if (f.bytes[4+8*n+j]!=expected[j]) return 0;
  for (unsigned i=0;i<2*n;i++) {
    uint32_t word;
    __builtin_memcpy(&word,f.bytes+4+4*i,4);
    if ((${mask}u & (1u<<(i%2))) && word>1) return 0;
  }
  `:derived?`
  static const unsigned char expected[]={${[...Buffer.from(descriptor)].join(',')}};
  if (f.length!=20+sizeof expected || f.bytes[0]!=2 || f.bytes[1]!=sizeof expected ||
      f.bytes[2]!=2 || f.bytes[3]>2) return 0;
  for (unsigned j=0;j<sizeof expected;j++) if (f.bytes[20+j]!=expected[j]) return 0;
  for (unsigned i=0;i<4;i++) {
    uint32_t word;
    __builtin_memcpy(&word,f.bytes+4+4*i,4);
    if (i>=2u*f.bytes[3]) { if (word) return 0; }
    else if ((${mask}u & (1u<<(i%2))) && word>1) return 0;
  }
  `:typed?`
  if (f.length!=20 || f.bytes[0]!=1 || f.bytes[1]!=${codec.tag} || f.bytes[2]!=2 || f.bytes[3]>2) return 0;
  for (unsigned j=4;j<20;j++) {
    unsigned lane=(j-4)%8;
    if (j>=4+8u*f.bytes[3] || (f.bytes[1]==82 && lane>4)) { if (f.bytes[j]) return 0; }
    else if (f.bytes[1]==82 && lane==4 && f.bytes[j]>1) return 0;
  }
  `:''}
  for (unsigned j=f.length;j<256;j++) if (f.bytes[j]) return 0;
  return 1;
}
`:''}
int main(void) {
  static const unsigned budgets[]={${budgets.join(',')}};
  ${typed?'for (unsigned row=0;row<'+frames.length+';row++)':''}
  for (unsigned i=0;i<sizeof budgets/sizeof *budgets;i++) {
    unsigned budget=budgets[i];
    ${frame?`
    ${typed?`static const unsigned char all[][264]={${frames.map(f=>'{'+f.join(',')+'}').join(',')}};
    #define raw all[row]`:`static const unsigned char raw[]={${frame.join(',')}};`}
    _Static_assert(sizeof raw==sizeof(struct frame),"copy bound");
    struct frame owned;
    __builtin_memcpy(&owned,raw,sizeof owned);
    if (!valid(owned)) return 2;
    if (!i) {
      struct frame bad=owned;
      bad.version=2;
      if (valid(bad)) return 3;
      bad=owned;
      bad.length=257;
      if (valid(bad)) return 4;
      bad.length=255;
      bad.bytes[255]=1;
      if (valid(bad)) return 5;
      ${variable?`
      bad=owned; bad.bytes[0]=2; if (valid(bad)) return 7;
      bad=owned; bad.bytes[3]=9; if (valid(bad)) return 8;
      bad=owned; bad.bytes[2]=7; if (valid(bad)) return 9;
      bad=owned; bad.bytes[bad.length-1]^=1; if (valid(bad)) return 10;
      bad=owned; bad.bytes[3]^=1; if (valid(bad)) return 11;
      bad=owned; bad.length--; if (valid(bad)) return 12;
      for (unsigned j=0;j<2u*owned.bytes[3];j++) {
        bad=owned; bad.bytes[7+4*j]=1;
        if (valid(bad)==!!(${mask}u & (1u<<(j%2)))) return 13;
      }
      bad=owned; bad.length=3; if (valid(bad)) return 14;
      bad=owned; if (bad.length<256) { bad.bytes[bad.length]=1; if (valid(bad)) return 15; }
      `:derived?`
      bad=owned; bad.bytes[0]=1; if (valid(bad)) return 7;
      bad=owned; bad.bytes[3]=3; if (valid(bad)) return 8;
      bad=owned; bad.bytes[1]--; if (valid(bad)) return 9;
      bad=owned; bad.bytes[20]^=1; if (valid(bad)) return 10;
      bad=owned; bad.bytes[3]=0; bad.bytes[4]=1; if (valid(bad)) return 11;
      bad=owned; bad.length--; if (valid(bad)) return 12;
      for (unsigned j=0;j<4;j++) {
        bad=owned; bad.bytes[3]=2; bad.bytes[7+4*j]=1;
        if (valid(bad)==!!(${mask}u & (1u<<(j%2)))) return 13;
      }`:typed?`
      bad=owned; bad.bytes[1]^=1; if (valid(bad)) return 7;
      bad=owned; bad.bytes[3]=3; if (valid(bad)) return 8;
      bad=owned; bad.bytes[8]=2;
      if (valid(bad)!=(owned.bytes[1]==83 && owned.bytes[3]>=1)) return 9;
      bad=owned; bad.bytes[19]=1;
      if (valid(bad)!=(owned.bytes[1]==83 && owned.bytes[3]==2)) return 10;
      bad=owned; bad.bytes[3]=0; bad.bytes[4]=1; if (valid(bad)) return 11;
      bad=owned; bad.length=21; if (valid(bad)) return 12;`:''}
    }
    `:''}
    ${text?'__builtin_memset(text_copy,0xff,sizeof text_copy);':''}
    struct result r=probe(budget${frame?',owned':''});
    if (fwrite(&r,16,1,stdout)!=1) return 1;
    ${text?'if (fwrite(text_copy,64,1,stdout)!=1) return 6;':''}
  }
}
`);
    }
    for (const source of fixtures) {
      const [entry,units]=linkedSource?JSON.parse(source):[source,[]];
      const wire=lower(source),model=prepare(source,wire,frame),type=JSON.parse(wire)[2].at(-1)[1];
      const {spent,...expected}=model();
      assert.deepEqual(expected,oracle(entry,type,10000,units,input));
      if (source!==deep && boundaries.get(source)?.spent!==10000) {
        assert(spent<=128 || (extra.includes(spent-1) && extra.includes(spent)));
        assert.deepEqual(oracle(entry,type,spent-1,units,input),{fault:'Limit'});
        assert.deepEqual(oracle(entry,type,spent,units,input),expected);
      } else assert.equal(spent,10000);
      assert.throws(()=>require('./linux-x64').compile(entry,target),e=>e.detail?.code===(typeof rejection==='function'?rejection(source):rejection));
      const obj=compile(source,wire,target);
      assert.deepEqual(compile(source,wire,target),obj);
      validate(obj,obj.subarray(480));
      if (!native) continue;
      const lastUse=compile===require('./form-native').compileLastUseText;
      const forward=lastUse||compile===require('./form-native').compileForwardText;
      const generation=forward||compile===require('./form-native').compileGenerationText;
      const borrowed=generation||compile===require('./form-native').compileBorrowText;
      tool('as',['--64','-o','ref.o'],reference(source,linkedSource,
        borrowed || compile===require('./form-native').compileDirectText,borrowed,generation,forward,lastUse));
      assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
      tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
      const code=read('ref.bin');
      validate(obj,code);
      for (const at of [18,136,152,196,232,414,432,480,496,497,obj.length-1]) {
        const bad=Buffer.from(obj); bad[at]^=1;
        assert.throws(()=>validate(bad,code),assert.AssertionError);
      }
      fs.writeFileSync(join(cwd,'main.o'),obj);
      tool('cc',['host.o','probe.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
      const exe=read('main'),symbols=String(tool('nm',['-S','main']));
      const sections=String(tool('objdump',['-h','main']));
      const offset=linked(exe,symbols,sections,code);
      exe[offset]^=1;
      assert.throws(()=>linked(exe,symbols,sections,code),assert.AssertionError);
      const out=tool('./main',[]);
      assert.equal(out.length,frames.length*budgets.length*stride);
      for (const [row,f] of moreFrames.entries()) {
        const evaluate=prepare(source,wire,f);
        for (const [i,fuel] of budgets.entries()) {
          const start=((row+1)*budgets.length+i)*stride;
          const record=decodeResult(out.subarray(start,start+stride),type,fuel);
          assert.deepEqual(record,evaluate(fuel));
          const key=record.fault||'success';
          counts[key]=(counts[key]||0)+1;
          records++;
        }
      }
      for (const [i,fuel] of budgets.entries()) {
        const raw=out.subarray(i*stride,(i+1)*stride);
        const record=decodeResult(raw,type,fuel);
        if (text) assert.deepEqual(raw,require('./form-text').encode(model(fuel)));
        assert.deepEqual(record,model(fuel),source+' budget '+fuel);
        if (boundaries.has(source) && fuel===10000) {
          assert.deepEqual(record,boundaries.get(source));
          console.log({sourceBody:record});
        }
        if (exact?.has(source) && fuel===10000) {
          assert.deepEqual(record,{value:250,spent:exact.get(source)});
          console.log({profile:JSON.parse(wire)[0],spell:record});
        }
        const key=record.fault||'success';
        counts[key]=(counts[key]||0)+1;
        records++;
      }
    }
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
  assert.equal(records,native?frames.length*fixtures.length*budgets.length:0);
  console.log({native,fixtures:fixtures.length,records,counts});
}

test('nested by-value children and projections through private Slots ABI',()=>{
  const {cases,deep,spell,sibling}=require('./form-nested-cases');
  const {nested}=require('./form-ir');
  const {compileNested}=require('./form-native');
  const wire=nested.lower(spell);
  assert.throws(()=>compileNested(spell,wire,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileNested(sibling,nested.lower(sibling.replace('.a.x','.b.x')),'linux-x64'),/Invalid form IR/);
  const bad=JSON.parse(wire);
  bad[1][1][1].push(['extra','Int']);
  assert.throws(()=>compileNested(spell,JSON.stringify(bad),'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),deep,nested,compileNested,'UnsupportedData',new Map([[spell,16]]));
});

test('closed source specializations through nested slots and static grants',()=>{
  const {cases,deep,cast,twins}=require('./form-composed-cases');
  const {incantation,choose,strongest}=require('./form-mono-cases');
  const {spell}=require('./form-nested-cases');
  const {composed}=require('./form-source');
  const {compileComposed}=require('./form-native');
  const w=composed.lower(twins);
  assert.throws(()=>compileComposed(twins,w,'win32-x64'),/Unsupported target/);
  const bad=JSON.parse(w);
  bad[4][0][3]=1;
  assert.throws(()=>compileComposed(twins,JSON.stringify(bad),'linux-x64'),/Invalid body IR/);
  assert.throws(()=>compileComposed(twins.replace('a.c.x,b.c.x','b.c.x,a.c.x'),w,'linux-x64'),/Invalid body IR/);
  function refusal(s) {
    const p=require('../../runelle/pure').parse(s);
    return p.hasTraits?'UnsupportedTraits':p.hasGenerics?'UnsupportedGenerics':'UnsupportedData';
  }
  qualify(cases.map(([s])=>s),deep,composed,compileComposed,refusal,
    new Map([[incantation,9],[choose,12],[strongest,18],[spell,16],[cast,48]]));
});

test('element tags and lexical arm bindings through private slots',()=>{
  const {cases,deep,spell}=require('./form-element-cases');
  const {elements}=require('./form-ir');
  const {compileElement}=require('./form-native');
  const w=elements.lower(spell);
  assert.throws(()=>compileElement(spell,w,'win32-x64'),/Unsupported target/);
  const bad=JSON.parse(w);
  bad[2][1][2][3][0][2]=3;
  assert.throws(()=>compileElement(spell,JSON.stringify(bad),'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileElement(spell.replace('25','26'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),deep,elements,compileElement,'UnsupportedData',new Map([[spell,8]]));
});

test('tagged flat forms including the pinned token.runelle source',()=>{
  const {cases,deep,token,spell}=require('./form-payload-cases');
  const {payloads}=require('./form-ir');
  const {compilePayload}=require('./form-native');
  const w=payloads.lower(token);
  assert.throws(()=>compilePayload(token,w,'win32-x64'),/Unsupported target/);
  const bad=JSON.parse(w);
  bad[2][1][2][3][0][2]=3;
  assert.throws(()=>compilePayload(token,JSON.stringify(bad),'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compilePayload(token.replace('span.width','span.start'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),deep,payloads,compilePayload,'UnsupportedData',
    new Map([[spell,15]]),new Map([[token,{value:5,spent:9}]]));
});

test('tagged sums through generic arts and static match grants',()=>{
  const {cases,cast,twins,deep}=require('./form-tagged-cases');
  const {token,spell}=require('./form-payload-cases');
  const {tagged}=require('./form-source');
  const {compileTagged}=require('./form-native');
  const w=tagged.lower(twins);
  assert.throws(()=>compileTagged(twins,w,'win32-x64'),/Unsupported target/);
  const bad=JSON.parse(w);
  bad[4][0][3]=1;
  assert.throws(()=>compileTagged(twins,JSON.stringify(bad),'linux-x64'),/Invalid body IR/);
  assert.throws(()=>compileTagged(twins.replace('lt(p.x,q.x)','lt(q.x,p.x)'),w,'linux-x64'),/Invalid body IR/);
  function refusal(s) {
    const p=require('../../runelle/pure').parse(s);
    return p.hasTraits?'UnsupportedTraits':p.hasGenerics?'UnsupportedGenerics':'UnsupportedData';
  }
  qualify(cases.map(([s])=>s),deep,tagged,compileTagged,refusal,
    new Map([[spell,15],[cast,48]]),new Map([[token,{value:5,spent:9}]]));
});

test('bounded immutable collection slots and shared copy charges',()=>{
  const {cases,filled,over,capacityFirst,deep,limit,offsets}=require('./form-collection-cases');
  const {collections}=require('./form-ir');
  const {compileCollection}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=collections.lower(offsets);
  assert.throws(()=>compileCollection(offsets,w,'win32-x64'),/Unsupported target/);
  const bad=JSON.parse(w);
  bad[1][0][2]=4;
  assert.throws(()=>compileCollection(offsets,JSON.stringify(bad),'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileCollection(offsets.replace('Int,3','Int,2'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,collections,compileCollection,'UnsupportedCollection',null,
    new Map([[filled,{value:4093,spent:8184}],[over,{fault:'Storage',spent:8189}],
      [capacityFirst,{fault:'Capacity',spent:8184}],[deep,{fault:'Storage',spent:8214}],
      [offsets,{value:11,spent:20}]]),
    [8183,8184,8185,8188,8189,8190,8213,8214,8215],collectionResult);
});

test('wide immutable collections in three SSE2 registers and mixed-width slots',()=>{
  const {cases,filled,over,capacityFirst,limit,offsets,alias}=require('./form-wide-cases');
  const {wide}=require('./form-ir');
  const {compileWide}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=wide.lower(offsets);
  assert.throws(()=>compileWide(offsets,w,'win32-x64'),/Unsupported target/);
  const bad=JSON.parse(w);
  bad[1][0][2]=9;
  assert.throws(()=>compileWide(offsets,JSON.stringify(bad),'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileWide(offsets.replace('Int,8','Int,7'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,wide,compileWide,'UnsupportedCollection',null,
    new Map([[filled,{value:4068,spent:3069}],[over,{fault:'Storage',spent:3074}],
      [capacityFirst,{fault:'Capacity',spent:3049}],[alias,{value:723,spent:52}],
      [offsets,{value:7,spent:33}]]),
    [3048,3049,3050,3068,3069,3070,3073,3074,3075],collectionResult);
});

test('static all predicates and the original sequential iterator',()=>{
  const {cases,sequential,alternate,storage,stop,limit}=require('./form-all-cases');
  const {all}=require('./form-ir');
  const {compileAll}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=all.lower(sequential);
  assert.throws(()=>compileAll(sequential,w,'win32-x64'),/Unsupported target/);
  const bad=JSON.parse(w);
  bad[2][1][2][2][1]=1;
  assert.throws(()=>compileAll(sequential,JSON.stringify(bad),'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileAll(alternate,all.lower(alternate.replace('all(p)','all(q)')),'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,all,compileAll,'UnsupportedCollection',null,
    new Map([[sequential,{value:false,spent:17}],[storage,{fault:'Storage',spent:3069}],
      [stop,{value:false,spent:3064}]]),
    [3063,3064,3065,3068,3069,3070],collectionResult);
});

test('static scalar fold carries the callback result across live lanes',()=>{
  const {cases,ordered,digits,alternate,storage,filled,limit}=require('./form-fold-cases');
  const {fold}=require('./form-ir');
  const {compileFold}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=fold.lower(ordered);
  assert.throws(()=>compileFold(ordered,w,'win32-x64'),/Unsupported target/);
  const bad=JSON.parse(w);
  bad[2][1][2][2][1]=1;
  assert.throws(()=>compileFold(ordered,JSON.stringify(bad),'linux-x64'),/Invalid form IR/);
  assert.throws(()=>compileFold(alternate,fold.lower(alternate.replace('4,plus','4,minus')),'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,fold,compileFold,'UnsupportedCollection',null,
    new Map([[ordered,{value:37,spent:21}],[digits,{value:41,spent:46}],
      [storage,{fault:'Storage',spent:3067}],[filled,{value:4065,spent:3070}]]),
    [3066,3067,3068,3069,3070,3071],collectionResult);
});

test('closed scalar exports and private dependencies through ModuleFold1',()=>{
  const {cases,direct,collision,diamond,digits,limit}=require('./form-module-cases');
  const {moduleFold}=require('./form-ir');
  const {compileModuleFold}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const wire=moduleFold.lower(direct);
  assert.throws(()=>compileModuleFold(direct,wire,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileModuleFold(direct.replace('sums','other').replace('module sums','module other'),
    wire,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,moduleFold,compileModuleFold,'UnsupportedModules',null,
    new Map([[direct,{value:10,spent:13}],[digits,{value:9,spent:85}],
      [collision,{value:-2,spent:43}],[diamond,{value:9,spent:24}]]),[],collectionResult,true);
});

test('stable bounded filter with independent receiver, builder and callback slots',()=>{
  const {cases,limit,ordered,exact,storage,redirect}=require('./form-filter-cases');
  const {filter}=require('./form-ir');
  const {compileFilter}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=filter.lower(redirect);
  assert.throws(()=>compileFilter(redirect,w,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileFilter(redirect.replace('filter(p)','filter(q)'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,filter,compileFilter,'UnsupportedCollection',null,
    new Map([[ordered,{value:373,spent:39}],[exact,{value:1,spent:3065}],[storage,{fault:'Storage',spent:3061}]]),
    [3060,3061,3062,3064,3065,3066,3071,3072,3073,3074,3075],collectionResult);
});

test('module filter with imported predicates and the statistics digit range',()=>{
  const {modules,digits}=require('./form-filter-cases');
  const {moduleFilter}=require('./form-ir');
  const {compileModuleFilter}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  qualify(modules.map(([s])=>s),null,moduleFilter,compileModuleFilter,'UnsupportedModules',null,
    new Map([[digits,{value:4,spent:119}]]),[],collectionResult,true);
});

test('map with checked destination capacity and preserved scalar receiver',()=>{
  const {cases,limit,nominal,alias,exact,storage}=require('./form-map-cases');
  const {map}=require('./form-ir');
  const {compileMap}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=map.lower(nominal);
  assert.throws(()=>compileMap(nominal,w,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileMap(nominal.replace('B,p','B,q'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,map,compileMap,'UnsupportedCollection',null,
    new Map([[alias,{value:316304,spent:57}],[exact,{value:1,spent:3062}],[storage,{fault:'Storage',spent:3061}]]),
    [3060,3061,3062,3063,3064,3070,3071,3072],collectionResult);
});

test('module map with imported static callbacks and scalar statistics pipeline',()=>{
  const {modules,digits}=require('./form-map-cases');
  const {moduleMap}=require('./form-ir');
  const {compileModuleMap}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  qualify(modules.map(([s])=>s),null,moduleMap,compileModuleMap,'UnsupportedModules',null,
    new Map([[digits,{value:13,spent:145}]]),[132,133,134,144,145,146],collectionResult,true);
});

test('one-field nominal values through collection lanes, calls and projections',()=>{
  const {cases,limit,single,alias,filled,over}=require('./form-record-cases');
  const {records}=require('./form-ir');
  const {compileRecords}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=records.lower(single);
  assert.throws(()=>compileRecords(single,w,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileRecords(single.replaceAll('code','other'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,records,compileRecords,'UnsupportedCollection',null,
    new Map([[single,{value:42,spent:7}],[alias,{value:123,spent:37}],
      [filled,{value:4068,spent:3588}],[over,{fault:'Storage',spent:3594}]]),
    [3587,3588,3589,3593,3594,3595],collectionResult);
});

test('closed Sample collection with original digit, value and plus callbacks',()=>{
  const {modules,digits}=require('./form-record-cases');
  const {moduleRecords}=require('./form-ir');
  const {compileModuleRecords}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  qualify(modules.map(([s])=>s),null,moduleRecords,compileModuleRecords,'UnsupportedModules',null,
    new Map([[digits,{value:13,spent:165}]]),[152,153,154,164,165,166],collectionResult,true);
});

test('capacity sixteen with five-register returns and mixed aligned calls',()=>{
  const {cases,limit,alias,flags,filled,over}=require('./form-sixteen-cases');
  const {sixteen}=require('./form-ir');
  const {compileSixteen}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=sixteen.lower(alias);
  assert.throws(()=>compileSixteen(alias,w,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileSixteen(alias.replace('Int,16','Int,15'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,sixteen,compileSixteen,'UnsupportedCollection',null,
    new Map([[alias,{value:1523,spent:68}],[flags,{value:true,spent:150}],
      [filled,{value:3976,spent:1425}],[over,{fault:'Storage',spent:1430}]]),
    [149,150,151,1424,1425,1426,1429,1430,1431],collectionResult);
});

test('actual capacity sixteen statistics collection declarations and callbacks',()=>{
  const {modules,digits}=require('./form-sixteen-cases');
  const {moduleSixteen}=require('./form-ir');
  const {compileModuleSixteen}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  qualify(modules.map(([s])=>s),null,moduleSixteen,compileModuleSixteen,'UnsupportedModules',null,
    new Map([[digits,{value:60,spent:389}]]),
    [165,309,339,341,389].flatMap(n=>[n-1,n,n+1]),collectionResult,true);
});

test('aligned collection-bearing state and immutable mixed-width copies',()=>{
  const {cases,limit,alias,pick,filled,storage}=require('./form-batch-cases');
  const {batch}=require('./form-ir');
  const {compileBatch}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  const w=batch.lower(pick);
  assert.throws(()=>compileBatch(pick,w,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileBatch(pick.replace('false','true'),w,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,batch,compileBatch,'UnsupportedCollection',null,
    new Map([[alias,{value:2523,spent:99}],[pick,{value:53,spent:66}],
      [filled,{value:3976,spent:1430}],[storage,{fault:'Storage',spent:1435}]]),
    [1429,1430,1431,1434,1435,1436],collectionResult);
});

test('statistics state with original combine and separate count and sum projections',()=>{
  const {modules,digits,count}=require('./form-batch-cases');
  const {moduleBatch}=require('./form-ir');
  const {compileModuleBatch}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  qualify(modules.map(([s])=>s),null,moduleBatch,compileModuleBatch,'UnsupportedModules',null,
    new Map([[digits,{value:60,spent:408}],[count,{value:16,spent:408}]]),
    [357,358,359,407,408,409],collectionResult,true);
});

test('aggregate repeat carries owned values through checked static calls',()=>{
  const {cases,exact,limit,last,alias,storage}=require('./form-repeat-cases');
  const {repeat}=require('./form-ir');
  const {compileRepeat}=require('./form-native');
  const {repeatResult}=require('./form-collection-layout');
  const wire=repeat.lower(last);
  assert.throws(()=>compileRepeat(last,wire,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileRepeat(alias,wire,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,repeat,compileRepeat,'UnsupportedCollection',null,
    new Map([[last,{value:30,spent:200}],[alias,{value:7,spent:40}],
      [storage,{fault:'Storage',spent:2275}],[exact,{value:0,spent:10000}],[limit,{fault:'Limit',spent:10000}]]),
    [200,210,2275].flatMap(n=>[n-1,n,n+1]),repeatResult);
});

test('aggregate repeat through original statistics collect and finish',()=>{
  const {modules,sum,count}=require('./form-repeat-cases');
  const {moduleRepeat}=require('./form-ir');
  const {compileModuleRepeat}=require('./form-native');
  const {repeatResult}=require('./form-collection-layout');
  qualify(modules.map(([s])=>s),null,moduleRepeat,compileModuleRepeat,'UnsupportedModules',null,
    new Map([[sum,{value:93,spent:1165}],[count,{value:23,spent:1165}]]),
    [554,587,1165,8234].flatMap(n=>[n-1,n,n+1]),repeatResult,true);
});

test('owned Bytes input through aggregate statistics and checked byte access',()=>{
  const {scans,controls,sum,count}=require('./form-input-cases');
  const {moduleInput}=require('./form-ir');
  const {compileInput}=require('./form-native');
  const {repeatResult}=require('./form-collection-layout');
  const wire=moduleInput.lower(sum);
  assert.throws(()=>compileInput(sum,wire,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileInput(count,wire,'linux-x64'),/Invalid form IR/);
  const programs=scans.map(input=>[input,[sum,count]]);
  for (const [input,s] of controls) {
    const group=programs.find(([b])=>b.equals(input));
    if (group) group[1].push(s);
    else programs.push([input,[s]]);
  }
  for (const [input,sources] of programs) {
    const cuts=new Set(),expected=new Map();
    for (const s of sources) {
      const run=moduleInput.prepare(s,moduleInput.lower(s),require('./form-input').encode(input));
      const {spent}=run();
      if (spent>128) for (const c of [spent-1,spent,spent+1]) cuts.add(c);
    }
    if (input.length===35) {
      expected.set(sum,{value:93,spent:1203});
      expected.set(count,{value:23,spent:1203});
    }
    qualify(sources,null,moduleInput,compileInput,'UnsupportedModules',null,
      expected,[...cuts],repeatResult,true,input);
  }
});

test('complete statistics source and canonical signed text returns',()=>{
  const {full,scans,controls,signed}=require('./form-text-cases');
  const {moduleText}=require('./form-ir');
  const {compileText}=require('./form-native');
  const {decode}=require('./form-text');
  const wire=moduleText.lower(full);
  assert.throws(()=>compileText(full,wire,'win32-x64'),/Unsupported target/);
  assert.throws(()=>compileText(signed,wire,'linux-x64'),/Invalid form IR/);
  for (const b of scans) {
    const frame=require('./form-input').encode(b);
    const {value,spent}=moduleText.prepare(full,wire,frame)();
    const cuts=[];
    for (let i=spent-Buffer.byteLength(value)-1;i<=spent+1;i++) if (i>128) cuts.push(i);
    const expected=new Map();
    if (b.length===35) expected.set(full,{value:'bytes=35 digits=23 digitSum=93',spent:1244});
    const sources=b.length?[full]:[full,...controls.map(([s])=>s)];
    qualify(sources,null,moduleText,compileText,'UnsupportedModules',null,expected,cuts,decode,true,b);
  }
});

test('forwarded scalar and aligned collection fields keep old values and ordered faults',()=>{
  const {moduleText}=require('./form-ir');
  const {compileDirectText}=require('./form-native');
  const {directTextLayout,textLayout,validateDirectText}=require('./form-wide-layout');
  const {full,controls,scans}=require('./form-text-cases');
  const {pack,ascii,bounds}=require('./form-module-cases');
  const wire=moduleText.lower(full);
  const plan=directTextLayout(full,wire).plan;
  assert.throws(()=>validateDirectText(full,textLayout(full,wire).plan));
  const bad=JSON.parse(plan);
  assert.equal(bad[3][2],112);
  bad[3][2]-=16;
  assert.throws(()=>validateDirectText(full,JSON.stringify(bad)));
  assert.throws(()=>compileDirectText(full,wire,'win32-x64'));
  assert.throws(()=>compileDirectText(controls[0][0],wire,'linux-x64'));
  const fixture=(head,tail)=>pack('program input Bytes strings import ascii.isDigit '+
    'struct Cell(bit:Bool) collection Bits(Cell,16) struct State(ok:Bool,x:Bits) '+
    'fn grow(s:State)->Bits{return s.x.push(Cell(not(s.ok)))} '+
    'fn step(s:State,i:Int)->State{return State('+head+','+tail+')} '+
    'fn score(a:State,b:State)->Int{return add(mul(a.x.size(),10),if b.ok {b.x.size()}else{0})} '+
    'fn fork(s:State)->Int{return score(s,repeat(2,s,step))} '+
    'fn show(x:Int)->String{return "answer=${x}"} '+
    'return show(fork(State(true,Bits().push(Cell(isDigit(length(input())))))))',ascii,bounds);
  const alias=fixture('not(s.ok)','grow(s)');
  const fault=fixture('eq(div(1,0),0)','s.x.push(Cell(eq(byte(input(),0),0)))');
  const second=fixture('true','s.x.push(Cell(eq(byte(input(),0),0)))');
  const empty=Buffer.alloc(0);
  const run=s=>moduleText.prepare(s,moduleText.lower(s),require('./form-input').encode(empty))();
  assert.equal(run(alias).value,'answer=13');
  assert.equal(run(fault).fault,'Division');
  assert.equal(run(second).fault,'Bounds');
  for (const b of scans) {
    const sources=b.length?[full]:[full,alias,fault,second,...controls.map(([s])=>s)];
    const cuts=new Set();
    for (const s of sources) {
      const {spent,value}=moduleText.prepare(s,moduleText.lower(s),require('./form-input').encode(b))();
      for (let i=spent-Buffer.byteLength(value||'')-1;i<=spent+1;i++) if (i>128) cuts.add(i);
    }
    qualify(sources,null,moduleText,compileDirectText,'UnsupportedModules',null,new Map(),
      [...cuts],require('./form-text').decode,true,b);
  }
});

for (const generation of [false,true]) test((generation?'Generation1':'Borrow1')+
  ' static callback frame views, packed reads and detached returns',()=>{
  const {moduleText:m}=require('./form-ir');
  const backend=require('./form-native');
  const compile=generation?backend.compileGenerationText:backend.compileBorrowText;
  const life=require('./form-lifetime');
  const {full,scans}=require('./form-text-cases');
  const {format}=require('./form-text-cases');
  const mixed=full.replace('return sub(s.code,48)','return if digit(s,i){sub(s.code,48)}else{0}');
  assert.throws(()=>compile(full,m.lower(full),'linux-arm64'));
  assert.throws(()=>compile(mixed,m.lower(mixed),'linux-x64'),/Invalid callback frame/);
  const replace=(s,body)=>s.replace('Batch(add(b.pos,1),b.items.push(Sample(byte(input(),b.pos))))',body);
  const prefix='repeat(10000,Batch(length(input()),Samples()'+'.push(Sample(42))'.repeat(15)+'),readNext).pos';
  const deep=replace(format('${a}',prefix+',0,0'),'b');
  const storage=replace(format('${a}',prefix+',0,0').replace('fn readNext','fn keep(b:Batch,v:Samples)->Batch{return b} fn readNext'),
    'keep(b,b.items.push(Sample(i)))');
  const alias=full.replace('fn collect','fn both(a:Batch,b:Batch)->Samples{return if eq(a.pos,0){b.items}else{a.items}} fn collect')
    .replace('repeat(n,Batch(start,Samples()),readNext).items','both(Batch(0,Samples()),repeat(n,Batch(start,Samples()),readNext))');
  const indexed=full.replace('return isDigit(s.code)','return if isDigit(s.code){lt(i,16)}else{false}')
    .replace('sub(s.code,48)','add(i,sub(s.code,48))').replace('add(total,v)','add(add(total,v),i)')
    .replace('add(b.pos,1)','add(b.pos,if lt(i,16){1}else{div(1,0)})');
  const old=format('${a}','repeat(2,Batch(1,Samples()),readNext).pos,length(input()),0')
    .replace('fn print','fn retain(b:Batch,n:Batch)->Int{return add(mul(b.pos,10),n.pos)} '+
      'fn fork(b:Batch)->Int{return retain(b,repeat(2,b,readNext))} fn print')
    .replace('repeat(2,Batch(1,Samples()),readNext).pos','fork(Batch(1,Samples()))');
  for (const b of scans) {
    const sources=[full];
    if (!b.length) sources.push(storage,deep,format('${a}','repeat(-1,Batch(div(1,0),Samples()),readNext).pos,0,0'));
    if (b.length===17) sources.push(alias,indexed,old,
      full.replace('sub(s.code,48)','if eq(i,1){div(1,0)}else{sub(s.code,48)}'),
      full.replace('add(total,v)','if eq(i,2){add(2147483647,v)}else{add(total,v)}'),
      format('${a}','repeat(17,Batch(0,Samples()),readNext).pos,0,0'),
      format('${a}','repeat(17,Batch(1,Samples()),readNext).pos,0,0'));
    if (generation && b.length===17) {
      const seed='Batch(0,Samples().push(Sample(41)))';
      const expr=(n,f)=>format('${a}','repeat('+n+','+seed+',readNext).'+f+',0,0');
      const burn=prefix.replace('10000','248').replace('readNext).pos','burn)');
      const depleted=format('${a}','repeat(1,'+burn+',readNext).pos,0,0')
        .replace('fn readNext','fn keep(b:Batch,v:Samples)->Batch{return b} '+
          'fn burn(b:Batch,i:Int)->Batch{return keep(b,b.items.push(Sample(i)))} fn readNext')
        .replace('Batch(length(input()),','Batch(0,');
      assert.equal(m.prepare(depleted,m.lower(depleted),require('./form-input').encode(b))().fault,'Storage');
      sources.push(depleted,expr(0,'items.at(0).code'),expr(1,'items.at(1).code'),
        expr(15,'items.at(15).code'),expr(16,'pos'),
        expr(16,'pos').replace('byte(input(),b.pos)','byte(input(),add(b.pos,2))'),
        expr(1,'pos').replace('add(b.pos,1)','add(2147483647,1)').replace('byte(input(),b.pos)','div(length(input()),0)'),
        expr(3,'items.at(3).code').replace('byte(input(),b.pos)','add(b.items.at(i).code,length(input()))'),
        expr(3,'items.at(0).code').replace('b.items.push','Samples().push'),
        expr(3,'pos').replace('byte(input(),b.pos)','if lt(i,2){b.items.size()}else{div(length(input()),0)}'));
    }
    const cuts=new Set(),frame=require('./form-input').encode(b);
    for (const src of sources) {
      const wire=m.lower(src),model=life.prepare(src,wire,life.plan(src,wire),frame);
      const {result,trace}=model();
      const ref=m.prepare(src,wire,frame);
      assert.deepEqual(result,ref());
      if (src===storage) assert.equal(result.fault,'Storage');
      if (src===old) assert.equal(result.value,'13');
      for (const op of ['read','repeat','filter','map','fold']) {
        const at=trace.findLast(e=>e[0]===op)?.at(-1);
        if (at>129 && at<9998) for (const d of [-1,0,1]) cuts.add(at+d);
      }
      for (let i=result.spent-Buffer.byteLength(result.value||'')-1;i<=result.spent;i++)
        if (i>128 && i<9999) cuts.add(i);
    }
    qualify(sources,deep,m,compile,'UnsupportedModules',null,new Map(),
      [...cuts],require('./form-text').decode,true,b);
  }
});

test('Forward1 ordinary immutable calls, repeat owners and detached record replacement',()=>{
  const {moduleText:m}=require('./form-ir');
  const {compileForwardText}=require('./form-native');
  const {cases}=require('./form-forward-cases');
  const {full,scans}=require('./form-text-cases');
  const life=require('./form-lifetime');
  for (const input of [...scans,Buffer.from([3,5,8,10])]) {
    const sources=input.length===4?Object.values(cases):[full,cases.meter];
    const cuts=new Set();
    for (const src of sources) {
      const wire=m.lower(src);
      const {trace,result}=life.prepare(src,wire,life.plan(src,wire),require('./form-input').encode(input))();
      if (result.spent===129) cuts.add(128); // boundary pair required by qualify
      const entry=trace.findLast(([op,id])=>op==='call' && id===(src===full?6:1));
      if (entry) for (const i of [-1,0,1]) if (entry[2]+i>128) cuts.add(entry[2]+i);
      for (let i=result.spent-Buffer.byteLength(result.value||'')-1;i<=result.spent+1;i++)
        if (i>128) cuts.add(i);
    }
    qualify(sources,null,m,compileForwardText,'UnsupportedModules',null,new Map(),
      [...cuts],require('./form-text').decode,true,input);
  }
});

test('LastUse1 commit only after all aliases return, with detached state and tight cuts',()=>{
  const {moduleText:m}=require('./form-ir');
  const {compileLastUseText:compile,compileForwardText:previous}=require('./form-native');
  const {cases}=require('./form-forward-cases');
  const {scan,seed,aliases,escape,wrong}=require('./form-last-use-cases');
  const {full,scans}=require('./form-text-cases');
  const life=require('./form-lifetime');
  for (const src of [full,escape,wrong,cases.computed,cases.ordinary,cases.replace,cases.shared]) {
    const w=m.lower(src);
    assert.deepEqual(compile(src,w,'linux-x64'),previous(src,w,'linux-x64'));
  }
  assert.throws(()=>compile(scan,m.lower(scan),'linux-arm64'));
  assert.throws(()=>compile(scan,m.lower(seed),'linux-x64'));
  const deep=scan.replace('repeat(length(input())','repeat(10000').replace('byte(input(),i)','length(input())');
  for (const b of [...scans,Buffer.from([3,200,8,10])]) {
    const sources=b.length===4?[seed,aliases,escape,wrong,cases.broken,cases.bounds,cases.overflow,
      cases.replace,deep,scan.replace('byte(input(),i)','byte(input(),add(i,1))'),
      scan.replace('repeat(length(input())','repeat(-1')]:[full,scan,cases.meter];
    const cuts=new Set();
    for (const src of sources) {
      const wire=m.lower(src),frame=require('./form-input').encode(b);
      const {trace,result}=life.prepare(src,wire,life.plan(src,wire),frame)();
      assert.deepEqual(result,m.prepare(src,wire,frame)());
      if (result.spent===129) cuts.add(128);
      const last=trace.findLast(e=>e[0]==='repeat');
      if (last && last[3]>129 && last[3]<9998) cuts.add(last[3]);
      for (let i=result.spent-Buffer.byteLength(result.value||'')-4;i<=result.spent+1;i++)
        if (i>128 && i<9999) cuts.add(i);
    }
    qualify(sources,deep,m,compile,'UnsupportedModules',null,new Map(),
      [...cuts],require('./form-text').decode,true,b);
  }
});

test('Any1 ordered prefix, empty identity and detached receivers',()=>{
  const {cases,alias,alternate,storage,stop,limit}=require('./form-any-cases');
  const {any}=require('./form-ir');
  const {compileAny}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  assert.throws(()=>compileAny(alias,any.lower(alias),'win32-x64'),/Unsupported target/);
  const redirected=any.lower(alternate.replace('any(p)','any(q)'));
  assert.throws(()=>compileAny(alternate,redirected,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,any,compileAny,'UnsupportedCollection',null,
    new Map([[alias,{value:129,spent:38}],[storage,{fault:'Storage',spent:3069}],
      [stop,{value:true,spent:3064}]]),
    [3063,3064,3065,3068,3069,3070],collectionResult);
});

test('PairAny1 full record lanes, live prefix and original empty-span example',()=>{
  const {cases,example,alias,alternate,storage,stop,limit}=require('./form-pair-any-cases');
  const {pairAny}=require('./form-ir');
  const {compilePairAny}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  assert.throws(()=>compilePairAny(example,pairAny.lower(example),'darwin-x64'),/Unsupported target/);
  const redirected=pairAny.lower(alternate.replace('any(p)','any(q)'));
  assert.throws(()=>compilePairAny(alternate,redirected,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,pairAny,compilePairAny,'UnsupportedCollection',null,
    new Map([[example,{value:true,spent:18}],[alias,{value:42,spent:42}],
      [storage,{fault:'Storage',spent:4104}],[stop,{value:true,spent:4099}]]),
    [4098,4099,4100,4103,4104,4105],collectionResult);
});

test('PairFilter1 stable retained records and original visible-width program',()=>{
  const {cases,example,alternate,ordered,alias,exact,storage,limit}=require('./form-pair-filter-cases');
  const {pairFilter}=require('./form-ir');
  const {compilePairFilter}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  assert.throws(()=>compilePairFilter(example,pairFilter.lower(example),'win32-x64'),/Unsupported target/);
  const other=pairFilter.lower(alternate.replace('filter(p)','filter(q)'));
  assert.throws(()=>compilePairFilter(alternate,other,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,pairFilter,compilePairFilter,'UnsupportedCollection',null,
    new Map([[example,{value:5,spent:33}],[ordered,{value:46,spent:62}],[alias,{value:549,spent:48}],
      [storage,{fault:'Storage',spent:4098}],[exact,{value:true,spent:4099}]]),
    [4097,4098,4099,4100],collectionResult);
});

test('PairMap1 checked transformations and original end-offsets program',()=>{
  const {cases,example,alternate,alias,distinct,ordered,storage,competing,limit}=require('./form-pair-map-cases');
  const {pairMap}=require('./form-ir');
  const {compilePairMap}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  assert.throws(()=>compilePairMap(example,pairMap.lower(example),'win32-x64'),/Unsupported target/);
  const other=pairMap.lower(alternate.replace('map(V,a)','map(V,b)'));
  assert.throws(()=>compilePairMap(alternate,other,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,pairMap,compilePairMap,'UnsupportedCollection',null,
    new Map([[example,{value:true,spent:35}],[alias,{value:54,spent:67}],
      [distinct,{value:true,spent:41}],[ordered,{value:false,spent:20}],
      [storage,{fault:'Storage',spent:4095}],[competing,{fault:'Division',spent:4106}]]),
    [4094,4095,4096,4105,4106,4107],collectionResult);
});

test('NestedMap1 aligned owned rows, child projection and nested span offsets',()=>{
  const {cases,example,alias,distinct,storage,limit}=require('./form-nested-map-cases');
  const {nestedMap}=require('./form-ir');
  const {compileNestedMap}=require('./form-native');
  const {collectionResult}=require('./form-collection-layout');
  assert.throws(()=>compileNestedMap(example,nestedMap.lower(example),'win32-x64'),/Unsupported target/);
  const other=nestedMap.lower(alias.replace('Edge(e.b,e.a)','Edge(e.a,e.b)'));
  assert.throws(()=>compileNestedMap(alias,other,'linux-x64'),/Invalid form IR/);
  qualify(cases.map(([s])=>s),limit,nestedMap,compileNestedMap,'UnsupportedCollection',null,
    new Map([[example,{value:true,spent:53}],[alias,{value:2111,spent:47}],
      [distinct,{value:true,spent:127}],[storage,{fault:'Storage',spent:6668}]]),
    [6667,6668,6669],collectionResult);
});

function qualifyPairs({fields,programs},derived=false) {
  const ir=require('./form-ir'),native=require('./form-native');
  const pairInput=derived===3?ir.pairInput3:derived?ir.pairInput2:ir.pairInput;
  const compilePairInput=derived===3?native.compilePairInput3:derived?native.compilePairInput2:native.compilePairInput;
  const {collectionResult}=require('./form-collection-layout');
  const io=require('./form-pair-input');
  const codec=(derived===3?io.variable:derived?io.derive:io.forSource)(programs[0]);
  const frames=fields.map(xs=>codec.pack(...xs));
  const cuts=new Set();
  for (const s of programs) {
    const wire=pairInput.lower(s);
    for (const f of frames) {
      const {spent}=pairInput.prepare(s,wire,f)();
      if (spent>128) { cuts.add(spent-1); cuts.add(spent); }
    }
  }
  qualify(programs,null,pairInput,compilePairInput,'UnsupportedCollection',null,
    new Map(),[...cuts],collectionResult,false,frames[0].slice(8,8+Buffer.from(frames[0]).readUInt32LE(4)),frames.slice(1));
}

test('PairInput1 owned Reading frames across the same linked program',()=>{
  qualifyPairs(require('./form-pair-input-cases'));
});
test('PairInput1 runtime Span frames and checked end offsets',()=>{
  qualifyPairs(require('./form-span-input-cases'));
});

test('PairInput2 source-derived nominal layouts across fixed runtime frames',()=>{
  for (const fixture of require('./form-pair-derived-cases')) qualifyPairs(fixture,true);
});

test('PairInput3 live row counts through repeat, fold and short-circuit all',()=>{
  for (const fixture of require('./form-pair-variable-cases')) qualifyPairs(fixture,3);
});
