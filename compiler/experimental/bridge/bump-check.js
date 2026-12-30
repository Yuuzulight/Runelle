'use strict';

const assert=require('node:assert/strict');
const {Scanner,fixtures,host,assemble,disassembly}=require('./scanner-state-check');
const {bumpOracle}=require('./reader-state');
const refused=2147483651,io=2147483652,limit=2147483650,overflow=2147483648;
const call=i=>['call',i],read=['read'],ch=['get',0],count=['get',1];
const put=(i,v)=>['put',i,v],add=(a,b)=>['add',a,b];
const guard=(test,yes,no)=>['guard',test,yes,no];
const body=(statements,expr=0)=>['body',statements,expr];
const bump=call(2),value=add(['mul',count,256],call(1));
const defs=[
  body([],['abort',2]),body([],ch),
  body([put(0,read),guard(['eq',call(1),-1],[],[
    guard(['lt',count,8192],[],[call(0)]),put(1,add(count,1))
  ])])
];

function encode(arts,expr,prefix,version=8) {
  const block=stmts=>[stmts.length,...stmts.flatMap(s=>s[0]==='guard'?
    [...prefix(s[1]),...block(s[2]),...block(s[3])]:s[0]==='loop'?[22,s[1][1],s[2][1]]:prefix(s))];
  return Buffer.from([version,arts.length,...arts.flatMap(([,stmts,x])=>[...block(stmts),...prefix(x)]),...prefix(expr)]);
}

// The v7 oracle supplies expression instructions only. GNU as resolves
// fresh symbolic statement labels, function offsets and both forward edges.
function listingFor(arts,expr,listing,expectedByte=false) {
  let serial=0;
  const out=[listing([...arts.map(()=>0),0]).split('F0:\n')[0]];
  function emit(x) {
    if (expectedByte && x[0]==='put' && x[1]===2) {
      assert(Number.isInteger(x[2]) && x[2]>=0 && x[2]<=255);
      out.push('dec r11d\n{disp32} js limit\n'.repeat(3),'mov r10d,'+x[2]+'\nxor eax,eax\n');
      return;
    }
    const code=listing([x]).split('F0:\npush rbp\nmov rbp,rsp\n')[1];
    assert(code.endsWith('pop rbp\nret\n'));
    const id=serial++;
    out.push(code.slice(0,-'pop rbp\nret\n'.length).replace(/\b([NE])(\d+)\b/g,'X'+id+'_$1$2'));
  }
  function block(stmts) {
    if (!stmts.length) out.push('nop\n');
    for (const s of stmts) {
      if (s[0]==='loop') {
        const id=serial++;
        out.push('L'+id+':\n');
        emit(s[1]);
        out.push('test eax,eax\n{disp32} je Q'+id+'\n');
        emit(s[2]);
        out.push('{disp32} jmp L'+id+'\nQ'+id+':\n');
        continue;
      }
      if (s[0]!=='guard') {emit(s);continue;}
      const id=serial++;
      emit(s[1]);
      out.push('test eax,eax\n{disp32} je A'+id+'\n');
      block(s[2]);
      out.push('{disp32} jmp Z'+id+'\nA'+id+':\n');
      block(s[3]);
      out.push('Z'+id+':\n');
    }
  }
  [...arts,body([],expr)].forEach(([,stmts,x],i)=>{
    out.push('F'+i+':\npush rbp\nmov rbp,rsp\n');
    if (i<arts.length) block(stmts);
    else if (expectedByte) out.push('xor r10d,r10d\n');
    emit(x);
    out.push('pop rbp\nret\n');
  });
  return assemble(out.join(''));
}
// Independently enumerate the instruction boundaries of the admitted
// relocatable text. Corrupt each relative displacement as data only.
function edges(dis,object,validate) {
  const instructions=new Map();
  for (const line of dis.split('\n')) {
    const m=/^\s*([0-9a-f]+):\s+(.+)$/.exec(line);
    if (m) instructions.set(parseInt(m[1],16),m[2]);
  }
  let forward=0;
  for (const [pc,op] of instructions) {
    if (!/^(?:j|call)/.test(op)) continue;
    const match=/^(call|j\w+)\s+([0-9a-f]+)\s/.exec(op);
    assert(match,op);
    const target=parseInt(match[2],16);
    assert(instructions.has(target));
    const at=480+pc;
    const long=object[at]===15;
    const width=long?6:[232,233].includes(object[at])?5:2;
    const delta=width===2?object.readInt8(at+1):object.readInt32LE(at+width-4);
    assert.equal(pc+width+delta,target);
    if (match[1]==='je' && long) {assert(delta>0);forward++;}
    const bad=Buffer.from(object);
    bad[at+width-1]^=128;
    assert.throws(()=>validate(bad));
  }
  assert(forward>=2);
}
function verify(models,native,sources,{runner,reference,listing,prefix}) {
  const results=[],counts=[0,0,0,0,0];
  function compare(key,input,status) {
    const usage={},expected=models[key](input,false,usage);
    assert.equal(expected.status,status,input.toString().slice(-220));
    assert(usage.cells<=(key==='bumpParse'?574:2247) && usage.calls<=32 && usage.operands<=8);
    if (status) assert.equal(expected.bytes.length,0);
    assert.deepEqual(native[key](input,status),expected.bytes);
    return expected.bytes;
  }
  const parse=(s,status=0)=>compare('bumpParse',Buffer.from(s),status);
  const pack=(p,status=0)=>compare('bumpRoot',Buffer.from(p),status);
  const src=sources.parse.toString('ascii');
  const pinned=src.slice(0,src.indexOf('art eat()'));
  const observe='add(mul(get(1),256),ch())';
  const expectedBump=times=>fixtures.map(([,n,bytes,error])=>{
    const t=bumpOracle(n,bytes,error,times);
    if (t.status===3) return io;
    if (t.status===2) return refused;
    assert.equal(t.status,null);
    assert.equal(t.attempts,n+times);
    return t.count*256+t.look;
  });
  const once=expectedBump(1);
  function check(extra,tail,arts,expr,values) {
    const text=pinned+extra+'return '+tail;
    const expected=fixtures.map(x=>reference(arts,expr,new Scanner(...x)));
    assert.deepEqual(expected,values);
    for (const v of expected) counts[[overflow,limit,refused,io].indexOf(v)+1]++;
    const tree=parse(text);
    assert.deepEqual(tree,encode(arts,expr,prefix));
    results.push(runner(listingFor(arts,expr,listing),pack(tree),expected,results.length));
  }
  const status=n=>n===refused || n===io?n:0;
  check('','bump()',defs,bump,once.map(status));
  check('','add(bump(),'+observe+')',defs,add(bump,value),once);
  check('','add(bump(),add(bump(),'+observe+'))',defs,add(bump,add(bump,value)),expectedBump(2));
  check('','add(bump(),read())',defs,add(bump,read),[-1,255,-1,-1,refused,io,18,128]);
  check('art again()->Int{bump() bump() return '+observe+'}\n','again()',
    [...defs,body([bump,bump],value)],call(3),expectedBump(2));
  const over=add(2147483647,1);
  check('art test()->Int{put(0,add(2147483647,1)) bump() return 0}\n','test()',
    [...defs,body([put(0,over),bump])],call(3),fixtures.map(()=>overflow));
  check('art test()->Int{bump() put(0,add(2147483647,1)) return 0}\n','test()',
    [...defs,body([bump,put(0,over)])],call(3),once.map(n=>status(n)||overflow));
  check('art test()->Int{if eq(get(1),8192){bump()}else{put(0,4)} put(1,7) return '+observe+'}\n','test()',
    [...defs,body([guard(['eq',count,8192],[bump],[put(0,4)]),put(1,7)],value)],call(3),
    [1796,1796,1796,1791,refused,io,1796,1796]);
  // Both arm fixups survive a nested statement guard, and the
  // expression fixup in the second arm must use separate storage.
  const pred=['eq',ch,0];
  check('art test()->Int{if eq(get(1),0){if eq(get(0),0){put(0,10)}else{put(0,20)}}'+
    'else{if lt(ch(),1){put(0,if eq(get(0),0){30}else{31})}else{put(0,40)}} return ch()}\n','test()',
    [...defs,body([guard(['eq',count,0],
      [guard(pred,[put(0,10)],[put(0,20)])],
      [guard(['lt',call(1),1],[put(0,['if',pred,30,31])],[put(0,40)])])],call(1))],call(3),
    [10,20,40,30,40,30,40,20]);
  // Generate acyclic pure call preludes. Each statement costs just the
  // called art's cost. ch() costs three and each new art adds one call.
  for (const [cost,edges] of [
    [9979,[[2,5],[2,5],[2,4],[2,1],[3,5],[2,2]]],
    [9980,[[2,5],[2,4],[2,1],[3,6],[2,2],[1,11],[1,12]]],
    [9983,[[2,1],[2,5],[2,4],[2,1],[3,7],[2,0]]],
    [9984,[[2,1],[1,7],[2,5],[2,4],[2,1],[1,11],[3,8]]],
    [9989,[[2,5],[2,5],[2,4],[3,5],[2,2],[2,2]]],
    [9990,[[2,5],[2,5],[2,4],[2,4],[2,2],[3,4]]],
    [9995,[[2,5],[2,4],[2,2],[1,9],[3,6],[2,0],[1,12]]],
    [9996,[[2,5],[2,4],[2,2],[3,6],[2,0],[2,0]]]
  ]) {
    const names=['ch'],ids=[1],costs=[3],arts=defs.slice();
    let extra='';
    for (const [arity,target] of [...Array.from({length:6},(_,i)=>[3,i]),...edges]) {
      const id=String.fromCharCode(96+names.length);
      extra+='art '+id+'()->Int{'+(names.at(-1)+'() ').repeat(arity-1)+'return '+names[target]+'()}\n';
      const f=body(Array(arity-1).fill(call(ids.at(-1))),call(ids[target]));
      costs.push(1+(arity-1)*costs.at(-1)+costs[target]);
      names.push(id); ids.push(arts.length); arts.push(f);
    }
    assert.equal(costs.at(-1),cost);
    check(extra,'add('+names.at(-1)+'(),bump())',arts,add(call(ids.at(-1)),bump),
      fixtures.map(([before,n,bytes,error])=>{
        const spent=1+cost;
        if (!bytes.length && error) return spent+4>10000?limit:io;
        const visits=!bytes.length?10:n===8192?16:20;
        return spent+visits>10000?limit:bytes.length && n===8192?refused:before;
      }));
  }
  const base=pinned+'return bump()';
  const initial=src.slice(0,src.indexOf('art bump()'));
  const malformed=[
    'put(0,read()) put(1,0) bad()', 'put(0,read()) put(1,0) put(0,1)',
    'if eq(1,1){if eq(0,0){}else{if eq(0,1){}else{}}}else{}',
    'if eq(1,1){}else{put(0,1) ch() bad()}',
    'if eq(1,1){return 1}else{}', 'if eq(1,1){}', 'if eq(1,1){}else',
    'if eq(0){}else{}','if 1{}else{}','if ch(){}else{}','if add(1,1){}else{}',
    'if eq(1,1){}else{unknown()}','if eq(1,1){}else{put(2,1)}',
    'if eq(1,1){bind x=0}else{}','put(0,read(0))','put(-1,0)','put(01,0)',
    'put(0,read())!','put(0)','put(0,0,0)','put(1,missing())','write(0)','get(0)',
    'read()','ch(1)','bump()','while eq(1,1){}','bind x=0','return 0'
  ].map(x=>initial+'art bump()->Int{'+x+' return 0} return bump()');
  malformed.push(base.replace('return 0',''),base.replace('return 0','return 0 bad()'),
    base.replace('art bump','art ch'),base.replace('ch(),-1','later(),-1').replace('return bump()','art later()->Int{return 0} return bump()'),
    base.padEnd(8193),base+'!',sources.parse,sources.snapshot);
  for (const text of malformed) parse(text,2);
  const tree=encode(defs,bump,prefix);
  assert.deepEqual(parse(base.padEnd(8192)),tree);
  const rejects=[...Array.from({length:tree.length},(_,i)=>tree.subarray(0,i)),[...tree,0],
    [7,...tree.subarray(1)],[8,1,3],[8,1,1,16,16,16],[8,1,1,4,0,16,16],
    [8,1,1,17,255,16,16],[8,1,1,6,7,16,16,0,0,16,16],[8,1,1,7,16,16,0,3,16,16],
    [8,1,1,8,16,16,0,1,7,16,16,1,8,16,16,0,0,0,16,16]];
  for (const bytes of rejects) pack(bytes,2);
  for (const tool of Object.values(native)) tool(null,3);
  assert.equal(results.length,pins.length);
  assert.deepEqual(counts,[58,14,40,10,14]);
  console.log(results.length,'bump images, Int/Overflow/Limit/refusal/read fault',counts,malformed.length,'source and',rejects.length,'prefix refusals');
  return results;
}
const pins=Object.freeze([
  'f0b15e0ccab34bb23746301d5366b439ecdb606e7ec2fb60316efe44010057b4',
  '913b42a87c6fab1f464e46ad650abb39f5fd8c71a89cb3899158f983acfef751',
  '4e292ad5076bd3f86040da4ef972c7d6dfc0f1cb1244be8c42d718a9949899d1',
  '746a8ca97d4c3d582f566ba7044de3f428caf03251fce6574fc70abdfb6d85ca',
  '36f54e7c0a9595a1d81ae270edf6830eaa0e53f90964797fdb464745d4483353',
  '69101f75272ccd495dac09efa8382cd5c422255f10223cd0eed59263ef560241',
  '718a5ef294cd3b93958f22acf538cb70a0a7663e855c8eaa5b7fcc1e48b7b649',
  '85b7785fecf680780ef31db9172bd4b27972e66207664f3aecc77883e63f5d61',
  '4229a5bd69a10c07c6653c0c07471e32fac99813b16a1e70d2df6f01d384ed9f',
  '57226a7a17c76bedb4528035e253dbc72d8f2aa67e535f8ddf8855c17a8f2c5a',
  'fce424acc2424b5f9bf165ae1e47ae5e7e53aa6b6fef8c4df4eb970218bfda8c',
  '610ca446095e3d6528560c88787bec5e539cf070a2b05d204b7dfb942dd6849e',
  '2ebd4a85e5cc5039cca24033d404ce1b1d44ef5e5c55e8ea406ddfdf060ea190',
  '465e6cd65e0ded9b3e31d5af54ad6e3aae903e457288f5979d7f9e8dca8075d5',
  '9e5b8edfbec35d0489b552ebd25c8e07146a0e27a5f81b71204d779020c8ddd0',
  'd3b851cfa615ba3875ae7a1c589969c0aa250caf13cb10b03101233963fee659',
  '27cd74ccc61e544b49e8d97da01968ff3e05829ee57330351e91ef69100aab98',
]);
module.exports=Object.freeze({verify,host,disassembly,pins,edges,encode,listingFor,defs});
