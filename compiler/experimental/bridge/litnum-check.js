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
  const hosted=decodeSequence(expected);
  const counts={0:0,2:0,3:0,6:0};
  function check(data,error) {
    const result=oracle(data,error,n,true);
    try {
      assert.deepEqual(hosted(data,error),result);
      execute(image,expected,snapshot(data,error),[result.status,result.bytes],validateSnapshot,'litnum');
    } catch(e) { throw Error(JSON.stringify([n,data.toString('hex'),error]),{cause:e}); }
    counts[result.status]++;
  }
  const cases=['0','-0','-1','1 ','1!','1 2','2147483647','2147483648','-2147483648','-2147483649'];
  if (n===256) cases.push('',' ','!','+1','-','--1','-a','- 0','-  12',' \t-\r\n34 ','1\0',
    '123abc','123abcdefg','00123','-000001','000002147483647','-02147483648','21474836470',
    '-21474836480','255','256','65535','65536','16777216','16909060','-16909060','-256');
  if (n>=255) cases.push('0'.repeat(256),'1'.padEnd(256),'1'.padStart(256),'-'+'0'.repeat(255));
  for (const text of cases) for (const fail of [false,true]) check(Buffer.from(text),fail);
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],[
    [0,0,0,20],[3,1,4,12],[4,3,5,8],[4,3,5,8],[4,3,5,8],[4,3,5,8],
    [6,7,7,0],[6,7,7,0],[6,7,7,0],[7,7,8,6],[25,25,32,0],
  ][budgets.indexOf(n)]);
  console.log('Native literal emission',n,counts);
}

function prepare(src,compilerBytes,slice) {
  assert.equal(digest(src),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  assert.equal(digest(slice),'f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0');
  assert.equal(digest(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const lines=src.toString().split('\n');
  // The outer driver requires the same EOF guard as compiler main.
  const driver=n=>['system limit '+n,...lines.slice(1,55),...lines.slice(87,103),
    ...lines.slice(55,71),...lines.slice(103,109),
    'art main()->Int { bump() scan() number() '+lines[520].trim()+' return tok() }'].join('\n');
  const source=Buffer.from(require('./dispatch-check').compiler(slice,lines,'litnum'));
  assert.equal(digest(source),'f229bf762ab5df729ec5b13813ef0715c359f9ccc32799e63e16fac5176bb4b7');
  const hosted=decode(compilerBytes,true);
  const {status,bytes}=hosted(source);
  assert.equal(status,0);
  assert.equal(digest(bytes),'865c84ea6616ed1167cf3a33e92be52cc804e00c5e3fb3d9057acb5119d76c7a');
  stack.checkAssembly(source,bytes,'tokcell');
  const restricted=decode(bytes,true);
  const rows=budgets.map(n=>{
    const input=Buffer.from(driver(n));
    assert.equal(input.length,2347+String(n).length);
    const ref=hosted(input);
    assert.equal(ref.status,0);
    assert.equal(ref.bytes.length,3967);
    assert.deepEqual(restricted(input),ref);
    stack.checkAssembly(input,ref.bytes,'litnum');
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
    small+' art f()->Int{return 0}',small.slice(0,-1)].map(text=>{
      assert.notEqual(text,small);
      const input=Buffer.from(text);
      const ref=restricted(input);
      assert.deepEqual(ref,{status:2,bytes:Buffer.alloc(0)},text);
      return {input,ref};
    });
  assert.equal(bad.length,24);
  for (const [text,hex] of [['-0','b800000000'],['-1','b8ffffffff'],['16909060','b804030201'],
    ['2147483647','b8ffffff7f'],['-2147483648','b800000080']]) {
    assert.deepEqual(oracle(Buffer.from(text),false,256,true),{status:0,bytes:Buffer.from(hex,'hex')});
  }
  const validate=(image,expected)=>assert.deepEqual(image,expected);
  for (let i=0;i<3967;i++) {
    const image=Buffer.from(rows[0].ref.bytes);
    image[i]^=1;
    assert.throws(()=>validate(image,rows[0].ref.bytes),assert.AssertionError);
  }
  function verify(dir) {
    for (const stage of ['stage2','stage3'])
      assert.deepEqual(fs.readFileSync(join(dir,'litnum.'+stage)),bytes);
    stack.linked(dir,bytes,'litnum');
    const images=[];
    for (const {input,n,ref} of [...bad,...rows]) {
      const r=spawnSync('./litnum',[],{cwd:dir,input,timeout:3000,maxBuffer:4096,
        env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
      if (r.error) throw r.error;
      assert.deepEqual([r.status,r.stderr.length],[ref.status,0]);
      validate(r.stdout,ref.bytes);
      if (ref.status) continue;
      witness(r.stdout,ref.bytes,n);
      images.push(r.stdout);
    }
    console.log('Native literal',images.length,'images,',bad.length,'empty rejections');
    return images;
  }
  return {source,verify};
}
module.exports={prepare,oracle};
