'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {decode,decodeSequence}=require('./hosted');
const stack=require('./stack-check');
const {snapshot,validateSnapshot}=require('./walk-check').helpers;
const {oracle}=require('./sequence-check');
const execute=require('./snapshot-witness');
const digest=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,1,2,3,4,9,10,11,12,255,256];

function witness(image,expected,n) {
  const hosted=decodeSequence(expected),short=decodeSequence(expected,true);
  const counts={0:0,2:0,3:0,6:0};
  function check(data,error,profile='pair') {
    const result=oracle(data,error,n,profile);
    try {
      assert.deepEqual((profile==='pair' ? hosted : short)(data,error),result);
      execute(image,expected,snapshot(data,error),[result.status,result.bytes],validateSnapshot,profile);
    } catch(e) { throw Error(JSON.stringify([n,data.toString('hex'),error]),{cause:e}); }
    if (profile==='pair') counts[result.status]++;
    else assert.deepEqual(result,{status:2,bytes:Buffer.alloc(0)});
  }
  const cases=['0,0','-1,-2','0,1 ','0,1!','1,2147483647','1,2147483648','1,-2147483648',
    '1,-2147483649','2147483648,0','-2147483649,0'];
  if (n===256) cases.push('',' ','1','1 ',',2','1,','1,,2','1 2','+1,2','1,+2','--1,2','1,-',
    'a,1','1,a','1,2a','1,2abcde','1,2abcdefg','1.0,2','1,2.0','1,2,3','1,2\0',
    '0,-0','-2147483648,2147483647','2147483647,-2147483648','16909060,-1',
    '-  12, \t-\r\n34 ','000255,000256','-02147483648,65536');
  if (n>=255) cases.push('1,2'.padEnd(256),'1,2'.padStart(256),'1,'+'0'.repeat(254));
  for (const text of cases) for (const fail of [false,true]) check(Buffer.from(text),fail);
  // The last byte fails before the following scan can tick or read.
  if (n===256) check(Buffer.from('-1,2'),false,'pair-short');
  if (n===2) for (const text of ['1,2 ','1,2!']) check(Buffer.from(text),true,'pair-short');
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],[
    [0,0,0,20],[0,0,0,20],[2,1,3,14],[3,1,4,12],[3,1,4,12],[3,1,4,12],
    [3,5,4,8],[5,9,6,0],[5,9,6,0],[8,9,9,0],[15,42,25,0],
  ][budgets.indexOf(n)]);
  console.log('Native operand pair',n,counts);
}

function prepare(src,compilerBytes,slice) {
  assert.equal(digest(src),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  assert.equal(digest(slice),'f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0');
  assert.equal(digest(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const lines=src.toString().split('\n');
  // Keep expr's numeric discriminator and reject all other arms.
  // Stop line 297 immediately before binary needs the operator stack.
  // The outer driver requires the same EOF guard as compiler main.
  const driver=n=>['system limit '+n,...lines.slice(1,55),...lines.slice(87,103),
    ...lines.slice(55,71),...lines.slice(103,109),
    ...lines.slice(178,191),...lines.slice(272,275),'bad() } return 0 }',
    'art main()->Int { bump() scan()',lines[296].trim().replace(' binary()',''),
    lines[520].trim(),'return tok() }'].join('\n');
  const source=Buffer.from(require('./dispatch-check').compiler(slice,lines,'pair'));
  assert.equal(digest(source),'86f91f342417a44b52da01c4ce87c00d0568e43b2494c681af78b8a336a773f7');
  const hosted=decode(compilerBytes,true);
  const {status,bytes}=hosted(source);
  assert.equal(status,0);
  assert.equal(digest(bytes),'730f246cb9b8588cb84217a65e255c107cf43f0c1e7142b55dc111b39bfa4e39');
  stack.checkAssembly(source,bytes,'tokcell');
  const restricted=decode(bytes,true);
  const rows=budgets.map(n=>{
    const input=Buffer.from(driver(n));
    assert.equal(input.length,2755+String(n).length);
    const ref=hosted(input);
    assert.equal(ref.status,0);
    assert.equal(ref.bytes.length,4607);
    assert.deepEqual(restricted(input),ref);
    stack.checkAssembly(input,ref.bytes,'pair');
    return {input,n,ref};
  });
  const base=driver(256),small=base.replace(/\s+/g,' ');
  const bad=[base+' ',driver(257),small.replace('limit 256',''),small.replace('limit 256','limit -1'),
    ...['7','8','10','-1','ch()'].map(key=>small.replace('get(9)','get('+key+')')),
    small.replace('put(6,0)','put(8,0)'),small.replace('put(9,','put(10,'),
    small.replace('4096,pc()', '4097,pc()'),small.replace('4096,pc()', '4096,ch()'),
    small.replace('4096,get(5)','4096,get(4)'),small.replace('4099,get(5)','4100,get(5)'),
    small.replace('4098,get(5)','4097,get(5)'),small.replace('4096,pc()','-1,pc()'),
    small.replace('emit() imm()', 'imm()'),small.replace('emit() imm()', 'emit() emit() imm()'),
    small.replace('word() return','return'),
    small.replace('return tok()', 'return tok(1)'),small.replace('return tok()', 'return 0'),
    small.replace('put(60,0)','put(61,0)'),small.replace('put(71,1)','put(72,1)'),
    small.replace('emit() expr()', 'expr()'),small.replace('expr() numarg()', 'expr()'),
    small+' art f()->Int{return 0}',small.slice(0,-1)].map(text=>{
      assert.notEqual(text,small);
      const input=Buffer.from(text);
      const ref=restricted(input);
      assert.deepEqual(ref,{status:2,bytes:Buffer.alloc(0)},text);
      return {input,ref};
    });
  assert.equal(bad.length,28);
  for (const [text,hex] of [['16909060,-1','b80403020150b8ffffffff'],
    ['-2147483648,2147483647','b80000008050b8ffffff7f']]) {
    assert.deepEqual(oracle(Buffer.from(text),false,256,'pair'),{status:0,bytes:Buffer.from(hex,'hex')});
  }
  const validate=(image,expected)=>assert.deepEqual(image,expected);
  for (let i=0;i<4607;i++) {
    const image=Buffer.from(rows[0].ref.bytes);
    image[i]^=1;
    assert.throws(()=>validate(image,rows[0].ref.bytes),assert.AssertionError);
  }
  function verify(dir) {
    for (const stage of ['stage2','stage3'])
      assert.deepEqual(fs.readFileSync(join(dir,'pair.'+stage)),bytes);
    stack.linked(dir,bytes,'operands');
    const images=[];
    for (const {input,n,ref} of [...bad,...rows]) {
      const r=spawnSync('./operands',[],{cwd:dir,input,timeout:3000,maxBuffer:8192,
        env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
      if (r.error) throw r.error;
      assert.deepEqual([r.status,r.stderr.length],[ref.status,0]);
      validate(r.stdout,ref.bytes);
      if (ref.status) continue;
      witness(r.stdout,ref.bytes,n);
      images.push(r.stdout);
    }
    console.log('Native pair',images.length,'images,',bad.length,'empty rejections');
    return images;
  }
  return {source,verify};
}
module.exports={prepare,oracle};
