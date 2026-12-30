'use strict';

const assert=require('node:assert/strict');
const {Parser,arts:prior,disassembly}=require('./eat-check');
const {host:base}=require('./scanner-state-check');
const {defs,edges,encode,listingFor}=require('./bump-check');
const refused=2147483651,io=2147483652,limit=2147483650,overflow=2147483648;
const call=i=>['call',i],body=(ss,x)=>['body',ss,x];
const add=(a,b)=>['add',a,b],eq=(a,b)=>['numeric',a,b];
const ch=call(1),space=call(4),read=['read'],over=add(2147483647,1);
const predicate=body([],add(add(eq(ch,32),eq(ch,9)),add(eq(ch,10),eq(ch,13))));
const arts=[...prior,predicate];
const white=n=>[9,10,13,32].includes(n);
const fixtures=[
  [0,0,[0],false],[-1,0,[],true],[9,1,[10,13,32,65],false],[10,8191,[255],false],
  [13,8192,[],false],[32,8192,[65],false],[255,0,[255,0],true],[11,0,[],false]
];
// Option 8 is used only for image zero, the unchanged predicate. Exercise
// the complete signed lookahead domain twice with a pending read fault.
const host=base.replace(/cases\[\]=\{[^;]+\};/,'cases[]={\n'+
  '    {0,0,0,1,0},{-1,0,0,0,1},{9,1,0x41200d0a,4,0},{10,8191,255,1,0},\n'+
  '    {13,8192,0,0,0},{32,8192,65,1,0},{255,0,255,2,1},{11,0,0,0,0}\n  };')
  .replace('  if (argc!=2',[
    '  if(argc==2 && argv[1][0]==\'8\' && !argv[1][1]) {',
    '    int64_t checked=0;',
    '    for(int i=-1;i<=255;i++){',
    '      int v=i==32||i==9||i==10||i==13;',
    '      if(execute(i,8192,0,0,0,1)!=v || execute(i,0,0,0,0,0)!=v) return 4;',
    '      checked++;',
    '    }',
    '    return fwrite(&checked,sizeof checked,1,stdout)==1?0:4;',
    '  }','  if (argc!=2'
  ].join('\n'));

function verify(models,native,sources,{runner,reference,listing,prefix}) {
  const src=sources.parse.toString('ascii');
  const pinned=src.slice(0,src.indexOf('art skip()'));
  function compare(key,input,status) {
    const usage={},model=models[key](input,false,usage);
    assert.equal(model.status,status,input.toString().slice(-160));
    assert(usage.cells<=(key==='spaceParse'?574:2247) && usage.calls<=32 && usage.operands<=8);
    if (status) assert.equal(model.bytes.length,0);
    assert.deepEqual(native[key](input,status),model.bytes);
    return model.bytes;
  }
  const parse=(s,status=0)=>compare('spaceParse',Buffer.from(s),status);
  const pack=(x,status=0)=>compare('spaceRoot',Buffer.from(x),status);
  const results=[],counts=[0,0,0,0,0];
  function check(text,functions,expr,values) {
    const model=fixtures.map(x=>reference(functions,expr,new Parser(...x)));
    assert.deepEqual(model,values,text);
    for (const n of model) counts[[overflow,limit,refused,io].indexOf(n)+1]++;
    const tree=parse(text);
    assert.deepEqual(tree,encode(functions,expr,prefix,10));
    results.push(runner(listingFor(functions,expr,listing,true),pack(tree),model,results.length));
  }
  const fill=n=>fixtures.map(()=>n);
  for (let i=-1;i<=255;i++)
    assert.equal(reference(arts,space,new Parser(i,8192,[],true)),Number(white(i)));
  const values=fixtures.map(([i])=>Number(white(i)));
  const run=(s,x,v)=>check(pinned+'return '+s,arts,x,v);
  run('space()',space,values);
  run('eq(space(),1)',eq(space,1),values);
  run('eq(-2147483648,-2147483648)',eq(-2147483648,-2147483648),fill(1));
  run('eq(-2147483648,2147483647)',eq(-2147483648,2147483647),fill(0));
  run('eq(read(),read())',eq(read,read),[0,io,0,0,1,0,0,1]);
  run('eq(add(2147483647,1),bad())',eq(over,call(0)),fill(overflow));
  run('eq(bad(),add(2147483647,1))',eq(call(0),over),fill(refused));
  run('eq(read(),add(2147483647,1))',eq(read,over),[overflow,io,...Array(6).fill(overflow)]);
  const complete=src.slice(0,src.indexOf('art next()'));
  const loop=(i,j)=>['loop',call(i),call(j)];
  const functions=[...arts,body([loop(4,2)],0)],skip=call(5);
  // ch costs three visits, space costs 1+3+4*(1+3+1)=24. Include
  // the outer add and reach 10,000 and 10,001 visits respectively.
  // A single successful bump between two predicates costs
  // 1+24+20+24+1=70 visits for skip(). EOF costs 60. Excess fails
  // after 1+24+16 visits even if a later guard would exceed the limit.
  for (const [cost,tail] of [
    [9975,[[3,4],[2,3],[2,1],[1,8],[3,3]]],[9976,[[3,4],[2,1],[3,4],[2,0]]],
    [9929,[[3,0],[3,5]]],[9930,[[3,0],[3,5],[1,7]]]
  ]) {
    const names=['ch','space'],ids=[1,3],costs=[3,24],functions=[...defs,predicate];
    let text=pinned.slice(0,pinned.indexOf('art eat()'))+pinned.slice(pinned.indexOf('art space()'));
    const looping=cost<9975;
    if (looping) {
      functions.push(body([loop(3,2)],0));
      text+=complete.slice(pinned.length);
    }
    for (const [arity,target] of [[3,1],[3,2],[3,3],[3,4],...tail]) {
      const id=String.fromCharCode(95+names.length);
      text+='art '+id+'()->Int{'+(names.at(-1)+'() ').repeat(arity-1)+'return '+names[target]+'()}\n';
      const f=body(Array(arity-1).fill(call(ids.at(-1))),call(ids[target]));
      costs.push(1+(arity-1)*costs.at(-1)+costs[target]);
      names.push(id);ids.push(functions.length);functions.push(f);
    }
    assert.equal(costs.at(-1),cost);
    if (looping) {
      check(text+'return add('+names.at(-1)+'(),skip())',functions,add(call(ids.at(-1)),call(4)),
        [0,0,limit,cost===9929?1:limit,1,refused,0,0]);
    } else check(text+'return add('+names.at(-1)+'(),space())',functions,add(call(ids.at(-1)),call(3)),
      cost===9975?values.map(n=>2*n):fill(limit));
  }
  // A separate cursor model predicts both the returned value and
  // observable count/lookahead after the actual skip body.
  function predict([look,count,bytes,error],force=false) {
    if (force) look=32;
    let i=0;
    while (white(look)) {
      if (i===bytes.length) {
        if (error) return io;
        look=-1;
      } else {
        look=bytes[i++];
        if (count===8192) return refused;
        count++;
      }
    }
    return 256*count+look;
  }
  const observe=add(['mul',['get',1],256],ch);
  check(complete+'return skip()',functions,skip,fixtures.map(x=>predict(x)>=overflow?predict(x):0));
  check(complete+'return add(skip(),add(mul(get(1),256),ch()))',functions,
    add(skip,observe),fixtures.map(x=>predict(x)));
  check(complete+'art go()->Int{put(0,32) skip() return add(mul(get(1),256),ch())} return go()',
    [...functions,body([['put',0,32],skip],observe)],call(6),fixtures.map(x=>predict(x,true)));
  check(complete+'return add(skip(),add(2147483647,1))',functions,
    add(skip,over),fixtures.map(x=>predict(x)>=overflow?predict(x):overflow));
  // Nonzero numeric truth, including -1. A continuing loop pays
  // guard, return, body and return again on every completed back edge.
  const forever=pinned+'art yes()->Int{return -1} art go()->Int{while yes(){';
  const repeat=[...arts,body([],-1)];
  check(forever+'ch()} return bad()} return go()',[...repeat,body([loop(5,1)],call(0))],call(6),fill(limit));
  check(forever+'bad()} return 0} return go()',[...repeat,body([loop(5,0)],0)],call(6),fill(refused));
  const extra=complete.slice(pinned.length);
  const planned=encode(functions,skip,prefix,10);
  const where=planned.indexOf(Buffer.from([1,22,4,2]));
  assert(where>0);
  const corrupt=(i,n)=>{const b=Buffer.from(planned);b[where+i]=n;return b;};
  const invalid=['eq()','eq(1)','eq(0,1,2)','eq(0,2147483648)','eq(0,get(3))','eq(0,write(1))',
    'eq(0,space(0))','eq(1,1) trailing','lt(1,2)','eq(1,unknown())'].map(x=>pinned+'return '+x);
  for (const loopText of ['while skip(){bump()}','while space(){skip()}','while space(1){bump()}',
    'while space(){bump(1)}','while space(){}','while space(){bump() bump()}','while space(){bad(',
    'while get(0){bump()}','while space(){read()}','bump() while space(){bump()}',
    'while space(){bump()} bump()','if eq(1,1){while space(){bump()}}else{}'])
    invalid.push(pinned+extra.replace('while space(){bump() }',loopText)+'return skip()');
  invalid.push(complete+extra.replace('skip()','again()')+'return again()');
  const ok=pinned+'return space()';
  const tree=encode(arts,space,prefix,10);
  assert.deepEqual(parse(ok.padEnd(8192)),tree);
  invalid.push(ok.padEnd(8193),sources.parse,sources.snapshot);
  for (const s of invalid) parse(s,2);
  const rejects=[[9,...tree.subarray(1)],[...tree,0],[10,1,0,21,19],[10,1,0,8,19,19,19]];
  for(let i=0;i<tree.length;i++) rejects.push(tree.subarray(0,i));
  for(let i=where;i<planned.length;i++) rejects.push(planned.subarray(0,i));
  for(const n of [5,6,255]) rejects.push(corrupt(2,n),corrupt(3,n));
  const twice=encode([...functions,functions[5]],skip,prefix,10);
  rejects.push(twice);
  const head=planned.subarray(0,where),tail=planned.subarray(where+4);
  rejects.push([...head,2,4,1,22,4,2,...tail],[...head,2,22,4,2,4,1,...tail],
    [...head,1,8,19,19,1,22,4,2,0,...tail]);
  const stores=[...new Set([...src.matchAll(/put\(2,([^)]+)\)/g)].map(m=>Number(m[1])))];
  assert.equal(stores.length,12);
  for (let n=0;n<256;n++) {
    const encoded=[10,1,1,20,n,19,4,0];
    const source='system art a()->Int{put(2,'+n+') return get(2)} return a()';
    if (stores.includes(n)) {
      assert.deepEqual(parse(source),Buffer.from(encoded));
      assert(pack(encoded).length<=2037);
    } else {
      parse(source,2);
      rejects.push(encoded);
    }
  }
  for (const p of rejects) pack(p,2);
  for (const tool of Object.values(native)) tool(null,3);
  assert.equal(results.length,pins.length);
  assert.deepEqual(counts,[78,22,19,22,3]);
  console.log(results.length,'space/skip images, Int/Overflow/Limit/refusal/read fault',counts,
    invalid.length+244,'source and',rejects.length,'prefix refusals, 257 lookaheads');
  return results;
}
const pins=Object.freeze([
  '687e70b5ed8b408e7bea90aabcb0d1ddb052f7025adb0a5ece27e6b3c80a04d7',
  '96644bae34e55ca819c311a43b50bc2e2e4bc4b5736b2bed8975614a02e6e895',
  '756bca89eb0fa0e2a6fec446c90aef110bd352cd0f86406ca9ae5bb2ecb500d7',
  'f9cb0c18b35387a69a8ca02828b0edc7a065e7aea364332eccb332bd1ad62d85',
  '4ba48cf872622027576ad08f0ce50e25ba489db02397538ced3ca8a11189bb2e',
  '0d803c1d0e67fbd9097737a1d3cec2878f36a4665ef2ece604e7c37eca881dd6',
  'f5cabdd0cf910943881f52a7a75944356df6794a9f1659b5ce0e7b60887f4128',
  '91ca08be65fcdf6cb63e9c159352f6d7686be50bb4bab89ba7f6fb041b817929',
  '38aa67a61236736d7a5fa463b57daa3512e464eb16ef77fdbd51d2b8fdcd0668',
  '60e141dd2c6dd6e3c273ddefc1f9f912b0108c876ee065b63e2cae87fef30a83',
  '82c1272b65281cf15ba2606f9ae4b55a60a56e426726ec5a2eaaa3ffc64b9a22',
  '85dcb2a86b1e19af2d4a25b840403bfc29ca0fb10517d36e823e4e13b844ca14',
  'cd53938357e194cd5b568661ba857b57d2108d27f6e6dcea599473a62a5f88d6',
  '61c1e704dc072eed4dfb4716f93deb1a11242c09b0431e55ebeef2a485a9fe57',
  '067d8ccab433f3e1623bb3cb3e3f6ea0f07b88aa96267a907075cd2d0a80d6ae',
  '53644a58c6f1b1e861b68222640e3528d848d60826a182ec1664825fec0e994a',
  'f3f545c5dcda914fb588a2dc8fec1501e945db72b5dd2b3ab1b5702d2a8fa806',
  '879f36f10fdb3121fc0cf828f8a10db0d9cbb2a78a5cbca275f8958a9c8e3066',
]);
module.exports=Object.freeze({verify,host,disassembly,edges,pins,sweep:true,arts});
