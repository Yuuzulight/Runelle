'use strict';

const assert=require('node:assert/strict');
const {Scanner,host:base,disassembly:scannerRegisters}=require('./scanner-state-check');
const {defs,edges,encode,listingFor}=require('./bump-check');
const {bumpOracle}=require('./reader-state');
const refused=2147483651,io=2147483652,limit=2147483650,overflow=2147483648;
const call=i=>['call',i],put=n=>['put',2,n],add=(a,b)=>['add',a,b];
const body=(statements,expr)=>['body',statements,expr];
const expected=['get',2],eat=call(3),observe=add(['mul',['get',1],256],call(1));
const arts=[...defs,body([['guard',['eq',call(1),expected],[],[call(0)]]],call(2))];

// Keep the same host ABI. Cell 2 starts at zero inside the entry, never
// from caller data. Force mismatches with EOF and a pending read error.
const host=base.replace(/cases\[\]=\{[^;]+\};/,`cases[]={
    {40,1,0x8000ff29,4,0},{40,8191,255,1,0},{40,8192,0,0,0},{40,8192,65,1,0},
    {40,8192,0,0,1},{41,8192,0,0,1},{0,0,0,1,0},{-1,0,0,0,1}
  };`);
const fixtures=[
  [40,1,[41,255,0,128],false],[40,8191,[255],false],[40,8192,[],false],[40,8192,[65],false],
  [40,8192,[],true],[41,8192,[],true],[0,0,[0],false],[-1,0,[],true]
];
const literals=[40,41,44,45,58,61,62,73,110,116,123,125];

class Parser extends Scanner {
  #expected=0;
  get(i) { return i===2?this.#expected:super.get(i); }
  put(i,v) {
    if (i!==2) return super.put(i,v);
    if (!literals.includes(v)) throw refused;
    this.#expected=v;
    return 0;
  }
}

function disassembly(dis,asm) {
  scannerRegisters(dis,asm);
  const uses=s=>s.split('\n').filter(line=>/\br10(?:d|w|b)?\b/.test(line));
  const actual=uses(dis).map(line=>line.trim().replace(/^[0-9a-f]+:\s+/,'').replace(/\s+/g,' ')
    .replace(/0x[0-9a-f]+/,n=>String(parseInt(n,16))));
  assert.deepEqual(actual,uses(asm));
  assert.equal(actual.filter(s=>s==='xor r10d,r10d').length,1);
  for (const op of actual) {
    if (op==='mov eax,r10d' || op==='xor r10d,r10d') continue;
    assert.match(op,/^mov r10d,\d+$/);
    assert(literals.includes(Number(op.split(',')[1])));
  }
}

// Separate source-level cost and cursor predictions. A mismatch never
// calls the existing reader, including when the next read would fail.
function predict([look,count,bytes,error],byte,spent=0) {
  const finish=(visits,result)=>spent+visits>10000?limit:result;
  if (look!==byte) return finish(10,refused);
  const t=bumpOracle(count,bytes,error,1);
  assert.equal(t.attempts,count+1);
  if (t.status===3) return finish(7+4,io);
  if (t.status===2) return finish(7+16,refused);
  assert.equal(t.status,null);
  return finish(7+(bytes.length?20:10),t.count*256+t.look);
}
function verify(models,native,sources,{runner,reference,listing,prefix}) {
  const src=sources.parse.toString('ascii');
  const pinned=src.slice(0,src.indexOf('art space()'));
  assert.deepEqual([...new Set([...src.matchAll(/put\(2,([^)]+)\)/g)].map(m=>Number(m[1])))].sort((a,b)=>a-b),literals);
  assert.equal(src.match(/get\(2\)/g).length,1);
  const a=new Parser(...fixtures[0]),b=new Parser(...fixtures[0]);
  assert.equal(a.put(2,40),0);
  assert.equal(b.get(2),0);
  for (const v of [-1,0,39,42,126,256,40.5,'40']) {
    assert.throws(()=>a.put(2,v),e=>e===refused);
    assert.equal(a.get(2),40);
  }
  assert.deepEqual([a.get(0),a.get(1),a.read()],[40,1,41]);
  function compare(key,input,status) {
    const usage={},model=models[key](input,false,usage);
    assert.equal(model.status,status,input.toString().slice(-160));
    assert(usage.cells<=(key==='eatParse'?574:2247) && usage.calls<=32 && usage.operands<=8);
    if (status) assert.equal(model.bytes.length,0);
    assert.deepEqual(native[key](input,status),model.bytes);
    return model.bytes;
  }
  const parse=(s,status=0)=>compare('eatParse',Buffer.from(s),status);
  const pack=(x,status=0)=>compare('eatRoot',Buffer.from(x),status);
  const results=[],counts=[0,0,0,0,0];
  function check(extra,tail,functions,expr,values) {
    const text=pinned+extra+'return '+tail;
    const model=fixtures.map(x=>reference(functions,expr,new Parser(...x)));
    assert.deepEqual(model,values);
    for (const n of model) counts[[overflow,limit,refused,io].indexOf(n)+1]++;
    const tree=parse(text);
    assert.deepEqual(tree,encode(functions,expr,prefix,9));
    results.push(runner(listingFor(functions,expr,listing,true),pack(tree),model,results.length));
  }
  const fill=n=>fixtures.map(()=>n);
  check('','get(2)',arts,expected,fill(0));
  check('','eat()',arts,eat,fixtures.map(x=>{const v=predict(x,0);return v>=overflow?v:0;}));
  const driver='art go()->Int{put(2,40) eat() return ';
  const go=body([put(40),eat],observe);
  const once=fixtures.map(x=>predict(x,40));
  check(driver+'add(mul(get(1),256),ch())}\n','go()',[...arts,go],call(4),once);
  check(driver+'get(2)}\n','go()',[...arts,body([put(40),eat],expected)],call(4),
    once.map(n=>n>=overflow?n:40));
  check(driver+'read()}\n','go()',[...arts,body([put(40),eat],['read'])],call(4),
    [255,-1,-1,refused,io,refused,refused,refused]);
  check(driver+'0}\nart pair()->Int{go() put(2,41) return add(eat(),ch())}\n','pair()',
    [...arts,body([put(40),eat],0),body([call(4),put(41)],add(eat,call(1)))],call(5),
    [255,refused,refused,refused,io,refused,refused,refused]);
  check('art go()->Int{if eq(ch(),40){put(2,40)}else{put(2,41)} return eat()}\n','go()',
    [...arts,body([['guard',['eq',call(1),40],[put(40)],[put(41)]]],eat)],call(4),
    [0,0,0,refused,io,io,refused,refused]);
  for (const v of literals)
    check('art go()->Int{put(2,'+v+') return get(2)}\n','go()',[...arts,body([put(v)],expected)],call(4),fill(v));
  const over=add(2147483647,1);
  check('','add(eat(),add(2147483647,1))',arts,add(eat,over),
    [refused,refused,refused,refused,refused,refused,overflow,refused]);
  check('','add(add(2147483647,1),eat())',arts,add(over,eat),fill(overflow));

  // Acyclic nullary call chains. The outer add, driver call and literal
  // put cost five visits in addition to the prelude and eat itself.
  for (const [cost,tail] of [
    [9968,[[2,1],[2,7],[3,6],[1,9]]],[9969,[[2,1],[2,7],[1,8],[3,6]]],
    [9978,[[2,1],[2,7],[3,7]]],[9979,[[2,1],[2,7],[3,7],[1,9]]],
    [9972,[[1,6],[2,1],[2,8],[3,7]]],[9973,[[2,1],[3,0],[3,6]]],
    [9984,[[2,1],[3,0],[3,7]]],[9985,[[3,2],[3,6]]],[9986,[[3,5],[2,2],[3,4]]]
  ]) {
    const names=['ch'],ids=[1],costs=[3],functions=arts.slice();
    let text='';
    for (const [arity,target] of [...Array.from({length:5},(_,i)=>[3,i]),[3,4],...tail]) {
      const id=String.fromCharCode(96+names.length);
      text+='art '+id+'()->Int{'+(names.at(-1)+'() ').repeat(arity-1)+'return '+names[target]+'()}\n';
      const f=body(Array(arity-1).fill(call(ids.at(-1))),call(ids[target]));
      costs.push(1+(arity-1)*costs.at(-1)+costs[target]);
      names.push(id);ids.push(functions.length);functions.push(f);
    }
    assert.equal(costs.at(-1),cost);
    functions.push(body([put(40)],eat));
    check(text+'art go()->Int{put(2,40) return eat()}\n','add('+names.at(-1)+'(),go())',
      functions,add(call(ids.at(-1)),call(functions.length-1)),fixtures.map(x=>{
        const value=predict(x,40,cost+5);
        return value>=overflow?value:x[0];
      }));
  }
  const invalid=['get(3)','get(-2)','get(02)','get(add(1,1))','get(2,0)','put(2,40)','write(1)',
    'if eq(0,0){1}else{get(3)}','eat(2)','get(2) trailing'].map(x=>pinned+'return '+x);
  const write=x=>pinned+'art go()->Int{'+x+' return get(2)} return go()';
  invalid.push(...['put(3,40)','put(02,40)','put(-2,40)','put(2,040)','put(2,40,41)','put(2,)',
    'put(2,read())','put(2,get(0))','put(2,add(39,1))','put(2,-1)','put(2,0)','put(2,39)','put(2,42)',
    'put(2,126)','put(2,255)','put(2,256)','put(2,1000)','put(2,2147483647)','put(2,4294967336)',
    'if eq(0,0){}else{put(2,1)}','put(2,40) eat() eat()'].map(write));
  const base=pinned+'return eat()';
  invalid.push(base.padEnd(8193),base.replace('return bump()','return eat()'),sources.parse,sources.snapshot);
  for (const s of invalid) parse(s,2);
  const tree=encode(arts,eat,prefix,9);
  assert.deepEqual(parse(base.padEnd(8192)),tree);
  const rejects=[[8,...tree.subarray(1)],[...tree,0],[9,1,1,20],[9,1,1,19,19,19],
    [9,1,1,21,40,19,19],[9,1,0,20,40,19],[9,1,0,19,20,40],[9,1,1,20,40,19,4,1]];
  for (let i=0;i<tree.length;i++) rejects.push(tree.subarray(0,i));
  for (let n=0;n<256;n++) {
    const encoded=[9,1,1,20,n,19,4,0];
    if (literals.includes(n)) {
      assert.deepEqual(parse('system art a()->Int{put(2,'+n+') return get(2)} return a()'),Buffer.from(encoded));
      assert(pack(encoded).length<=2037);
    } else rejects.push(encoded);
  }
  // Eight seven-node declarations plus a four-node declaration leave
  // three visits in the static node budget. The next literal must fail.
  let full='system ';
  for (const id of 'abcdefgh') full+='art '+id+'()->Int{put(2,40) put(2,41) return 0} ';
  full+='art i()->Int{put(2,40) return h()} return ';
  const exact=parse(full+'add(0,0)');
  assert(pack(exact).length<=2037);
  parse(full+'add(0,get(2))',2);
  rejects.push([...exact.subarray(0,-5),19]);
  for (const p of rejects) pack(p,2);
  for (const tool of Object.values(native)) tool(null,3);
  assert.equal(results.length,pins.length);
  assert.deepEqual(counts,[125,9,31,62,13]);
  console.log(results.length,'eat images, Int/Overflow/Limit/refusal/read fault',counts,
    invalid.length+1,'source and',rejects.length,'prefix refusals, two read faults');
  return results;
}
const pins=Object.freeze([
  '6e0d240f6cc5fff478c829f5aaefeff7af3738ca3668894ffe90ff6736569414',
  'e6bc085088d0fbf6e6f568631edf98fb57f51babdecbb8997f5445f2bac0e2dc',
  'b1e42fcaaee0de666709803200fb020ad04531648cb39d84720d31245045e29a',
  '4b1f556a2b909c872ba2235e8db8d676384411affc195d06a84ce659268b49dc',
  'a8f1862412431b5207e88f3f4f191b80df906072399c3f01c55a4830e7bed739',
  '6c0ee6ec7d33939b804c3d97f9f7bc8f05da22bc7a8c2b813d164e18c2420845',
  '8d4b7e0b78bee9d7c141dab7e06cd6d1259a229dde04eb8c412e2e935c560a48',
  'b33f57c8c4ec8165af190c452638817aae68746a1ddf2efa96f03b5d20c442ae',
  '84d00fe685f036f715cf900c07636dc831d6b6a4e78f014d7a87b3dc82261a17',
  '5851be9ca6cf700a84828c9a350d8b942abf0ff7263b5610642eb24855cef6ee',
  '4a1cca383aec8e87ce074cb4da55eb39eb6b0773e6e2f82e9d1cdb48b505ff91',
  '3666d5489e00c76b9a317297b770e00e39eecbabe2e926225413622ae1064f54',
  'd8284598cbf8d95da492996280725609162676fdeca777eeb8b4fdf013881e6b',
  '7350533fe5ef65355ae2ed39f5d9c6debe381d1787bad9448ed34e2da033ab10',
  '8805b2cf7180e4285146f1bb451fcf7667daf5515d70c91f7da2a5a249b7affd',
  '6c32f9e6c70a65dade1c3892ed8aada65fd253db93ef2f5172ff51785ae8e302',
  '67fcb3292457d9626e95164501df189de0d16daf4f6343ec070af59a861b7808',
  'e8cc15af7f407b5b5dfa0239f3c93de614c97e3a11d5fad981b4ca6e9a2e1dd9',
  'ff9774da2e7db7db3f94596cf4783fc8ee8ecb681c1e537f1b4cd67765cc20f7',
  '23e0e344a57d39f7bd02daee2707fefd80ebddcb2c7ee5fa9ebd29d518c20e32',
  '221929f00f6df400bf6605d970ccdab574a2a3b42af0dc70d5f255b6320fc207',
  '9c03bda2a51e331ce54475150ba13db7f012483be1d603ee7668bc54b8a28914',
  'af4194a35eff7f0150eae8d5e8eea7cc4b0485c6058d86e8a4ef8433453b6e4f',
  '8e7e16352801304eeaf4bd933e902f39c8b7e20e19e3e8d6ca04fcf5bda4dd50',
  '2f5724a33afb13c74c9a5fdaf078dec6f7999a58ee6c7e7669d77ec9eb88d6c3',
  '1eea5b8c6e0df3f1b68c3836c439c65be43b337cc0f0b409d4ede2500c874f79',
  '11f95860e91a584a526be9171168593bfefbfb8025ff9f7d3cc1620f67e473ad',
  '728dd942d3c87006b45970ccc2001a57dfd62c5ff203bd61755bdb694f4c3c48',
  '596a565fa1fc781787eab87999b586f38a6ba1f475ae7e5104897af67d21b82c',
  'd90e7e17348bf9b9dacb9806a329f8d78375da7a3bff5cdf9564ec3095d3e045',
]);
module.exports=Object.freeze({verify,host,disassembly,edges,pins,Parser,arts});
