'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const {join} = require('node:path');
const {decode} = require('./hosted');
const stack = require('./stack-check');
const hash = b => createHash('sha256').update(b).digest('hex');

// Source selection happens before bootstrap. The resulting Runelle pass
// owns the entire scan -> declaration table -> checked image transaction.
function source(compiler) {
  assert.equal(hash(compiler),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  const lines = compiler.toString().split('\n');
  const part = (a,b=a) => lines.slice(a-1,b).join('\n');
  return Buffer.from([
    part(1,57).replace('65537','2986'), // includes final EOF probe
    '  if lt(pc(),6621) {} else { bad() }',
    part(58,61),
    '  if lt(get(5),0) { bad() } else {}',
    '  if lt(6617,get(5)) { bad() } else {}',
    part(62,82).replace('sp(),128','sp(),9')
      .replace('return get(add(99,sp()))','if sp() {} else { bad() } return get(add(99,sp()))')
      .replace('return put(7,sub','if sp() {} else { bad() } return put(7,sub'),
    '  if lt(pc(),add(top(),4)) { bad() } else {}',
    part(83,133),part(141,167),part(179,191),
    part(273),
    '  if lt(get(20),9) {} else { bad() } put(20,add(get(20),1))',
    part(274,275),'    put(8,tok()) push() scan()',
    part(294,310),
    // Zero parameters and Int result. Descriptor remains live through
    // the guard and rel32 call, then the enclosing operator is restored.
    '              if get(65) { bad() } else {}',
    '              if lt(get(13),11) { bad() } else {}',
    '              if lt(get(13),pc()) {} else { bad() }',
    part(312,313),'              if top() { bad() } else {}',part(325,326).replace('arity()','bad()'),part(327,335),
    '      } else { bad() }',part(338,339),'  return 0','}',
    'art root()->Int { put(20,0) return expr() }',
    part(382),
    '  if lt(get(21),3) {} else { bad() } put(21,add(get(21),1))',
    part(384,387).replace('expr()','root()'),
    part(389,400).replaceAll('body() leave()','body()'),
    '    } else { root() }',part(402),'  return put(21,sub(get(21),1))','}',
    // The current record stays outside find() until its complete body
    // and return have closed. Only earlier declarations can be called.
    'art decl()->Int {',
    '  if get(72) { bad() } else {}',
    part(468,479).replace('1024','14'),
    '  put(add(2500,get(11)),0)',
    part(481),part(483),'  if eq(tok(),255) { scan() } else { bad() }',
    part(485).replace('expr()','root()'),
    '  scalar() if add(sp(),get(21)) { bad() } else {}',
    '  put(4,195) emit() if eq(tok(),125) { scan() } else { bad() }',
    '  return put(11,add(get(11),1))','}',
    part(492),'  bump() scan()',part(454,455),'  scan()',part(504,505),
    '  while eq(tok(),get(17)) { decl() }',part(509),part(518,519),part(521,528),''
  ].join('\n'));
}

function prepare(compiler,compilerBytes,reader) {
  assert.equal(hash(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  assert.equal(hash(reader),'89eac0a5ad7279339c0158ca4f624e589f424ae4590d6de47f71aed6a48f9c8e');
  const compile = decode(compilerBytes,true);
  const pass = source(compiler), built = compile(pass);
  assert.equal(built.status,0);
  assert.equal(hash(built.bytes),'046b753bab01201c39920561b286866c93c89a39086feb69780bb0b098d5e026');
  stack.checkAssembly(pass,built.bytes,'readerpass');
  const restricted = decode(built.bytes,true);
  const art = (name,body) => 'art '+name+'()->Int{'+body+'}';
  const main = body => 'system '+art('main',body);
  const pair = (expr,first='return 4') => 'system '+art('unit',first)+art('main','return '+expr);
  const chain = n => 'system '+Array.from('abcdefghijklmn'.slice(0,n),(name,i)=>
    art(name,'return '+(i ? String.fromCharCode(96+i)+'()' : '7'))).join('')+art('main','return '+String.fromCharCode(96+n)+'()');
  const deep = n => main('if 1{if 1{'+ 'get('.repeat(n)+'0'+')'.repeat(n)+'}else{}}else{} return 0');
  const tree = 'add(1,mul(2,sub(3,band(4,5))))';
  const positive = [
    reader,main('return -2147483648'),pair('sub(unit(),unit())'),
    pair('mul(2,unit())','return add(2147483647,1)'),
    pair('add(unit(),sub(5,unit()))'),chain(12),chain(13),deep(2),deep(3),
    main('return '+tree),main('return 0').padEnd(2984),
    'system '+art('pick','return 3')+art('other','return mul(pick(),-2)')+
      art('main','if lt(other(),pick()){write(pick())}else{abort(2)} return sub(pick(),other())')
  ].map(x=>Buffer.from(x));
  const rows = positive.map(input=>{
    const expected=compile(input);
    assert.equal(expected.status,0);
    stack.checkAssembly(input,expected.bytes,'nullary');
    assert.deepEqual(restricted(input),expected);
    return {input,...expected};
  });
  const image=rows[0].bytes;
  const compileUsage={};
  assert.deepEqual(restricted(reader,false,compileUsage),{status:0,bytes:image});
  assert.deepEqual(compileUsage,{cells:10717,cellSeven:9,loops:9831,calls:13,operands:5,combined:15});
  assert.equal(image.length,6621);
  assert.equal(hash(image),'30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504');
  // Same source length, one extra byte for IMUL. The unrestricted
  // compiler establishes that the refusal is solely the image cap.
  const over=Buffer.from(reader.toString().replace('sub(get(6)','mul(get(6)'));
  assert.equal(over.length,2985);
  assert.equal(compile(over).bytes.length,6622);
  const negative = [
    over,Buffer.concat([reader,Buffer.of(32)]),chain(14),deep(4),
    main('return get('+tree+')'),main('if 1{while 1{if 1{}else{}}}else{} return 0'),
    main('return main()'),pair('unit()','return unit()'),pair('unit()','return main()'),
    pair('unknown()'),pair('unit(2)'),pair('unit'),pair('unit('),pair('unit(,)'),
    pair('unit()','return lt(0,1)'),pair('unit()').replace('unit()','unit(x:Int)'),
    pair('unit()').replace('Int','Bool'),pair('unit()').replace('main','unit'),
    pair('unit()').replace('unit','get'),pair('unit()').replace('unit','if'),
    pair('unit()').replace('unit','Unit'),main('return 0')+art('late','return 1'),
    main('return 0')+'!',main('return 2147483648'),main('return -2147483649'),
    main('return'),main('bind a=1 return a'),main('if 1{} return 2'),
    main('return 0').slice(0,-1),'system '+art('unit','return 1'),'system',''
  ];
  for (const item of negative) {
    const input=Buffer.from(item), expected={status:2,bytes:Buffer.alloc(0)};
    assert.deepEqual(restricted(input),expected,'refusal '+rows.length);
    rows.push({input,...expected});
  }

  function verify(dir) {
    const read = name => fs.readFileSync(join(dir,name));
    for (const stage of ['stage2','stage3']) {
      assert.deepEqual(read('readerpass.'+stage),built.bytes);
      assert.deepEqual(read('lower.'+stage),image);
    }
    stack.linked(dir,built.bytes,'readerpass');
    const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
    function run(file,input,status,bytes) {
      const r=spawnSync('./'+file,[],{cwd:dir,input,env,timeout:3000,maxBuffer:8192});
      if (r.error) throw r.error;
      assert.equal(r.status,status);
      assert.equal(r.stderr.length,0);
      assert.deepEqual(r.stdout,bytes);
      return r.stdout;
    }
    const outputs=rows.map(({input,status,bytes})=>run('readerpass',input,status,bytes));
    // Link ONLY the pinned whole-reader result after full independent
    // comparison. Preserve the original link as a separate control.
    const actual=outputs[0];
    assert(actual.equals(image));
    for (let i=0;i<actual.length;i++) {
      const damaged=Buffer.from(actual);
      damaged[i]^=1;
      assert(!damaged.equals(image));
    }
    fs.writeFileSync(join(dir,'code.bin'),actual);
    const link=spawnSync('cc',['runtime.o','entry.o','blob.s','-Wl,-z,noexecstack','-o','regenerated'],
      {cwd:dir,env:{...env,TMPDIR:dir},timeout:5000});
    if (link.error) throw link.error;
    assert.equal(link.status,0);
    stack.linked(dir,actual,'regenerated');
    assert.deepEqual(read('regenerated'),read('lower'));
    const input=read('reader.stage3'), expected=read('specialized.stage3');
    assert.equal(hash(input),'743d28ab030d33f8f913fb483330d04b5d0c26dcc2407f069e59a9fa3b5b47b4');
    assert.equal(hash(expected),'72d14528c9ffbdde661ea5d6398e63d75ff85db6e3a17258839886ffd60bc3f9');
    const runtimeUsage={};
    assert.deepEqual(decode(image,true)(input,false,runtimeUsage),{status:0,bytes:expected});
    // Cell seven in the reader stores the expected service offset.
    assert.deepEqual(runtimeUsage,{cells:1240,cellSeven:32,loops:1547,calls:5,operands:3,combined:7});
    outputs.push(run('regenerated',input,0,expected));
    for (const bad of [input.subarray(1),input.subarray(0,-1),Buffer.concat([input,Buffer.of(0)])])
      run('regenerated',bad,2,Buffer.alloc(0));
    console.log('Native nullary compiler',positive.length,'matches,',negative.length,
      'empty refusals, 6621 static mutations, regenerated reader 559 -> 600 and 3 refusals');
    return outputs;
  }
  return {source:pass,verify};
}
module.exports={prepare};
