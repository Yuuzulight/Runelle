'use strict';
// One complete pinned scan on an invocation-owned, read-only snapshot.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {decode}=require('./hosted');
const stack=require('./stack-check');
const {snapshot,validateSnapshot}=require('./walk-check').helpers;
const execute=require('./snapshot-witness');
const digest=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,1,2,3,5,6,7,8,255,256];

// Track the spelling, rather than testing the compiler's numeric
// special-case constants. Recompute the base-32 value from the name.
function oracle(data,error,budget) {
  let cursor=0,reads=0,c,token=0;
  const trace=[];
  function bump() {
    if (cursor===data.length && error) throw 3;
    c=cursor===data.length ? -1 : data[cursor++];
    reads++;
  }
  function tick() { if (!budget) throw 6; budget--; }
  function put(value) {
    assert(Number.isInteger(value) && value>=-2147483648 && value<=2147483647);
    trace.push(value);
    token=value;
  }
  const lower=()=>c>=97 && c<=122;
  try {
    bump();
    while ([9,10,13,32].includes(c)) { tick(); bump(); }
    const upper=c>=65 && c<=90;
    if (upper || lower()) {
      let name=upper ? String.fromCharCode(c+32) : '';
      put(upper ? c-64 : 0);
      if (upper) bump();
      while (lower()) {
        tick();
        if (name==='genera') {
          for (const ch of 'te') {
            if (c!==ch.charCodeAt(0)) throw 2;
            bump();
          }
          if (lower()) throw 2;
          put(-258);
          break;
        }
        if (name.length===6) throw 2;
        name+=String.fromCharCode(c);
        put([...name].reduce((v,ch)=>v*32+(ch.charCodeAt(0)-96),0));
        bump();
      }
      put(token+256);
      if (upper) {
        if (token<257) throw 2;
        put(name==='int'?255:-token);
      }
    } else if (c>=48 && c<=57) put(0);
    else if (c===-1) put(-1);
    else if (c>=33 && c<=126) { put(c); bump(); }
    else throw 2;
    assert(trace.length<=10);
    const out=Buffer.alloc(64);
    [c,reads,cursor,budget,token,trace.length,...trace].forEach((v,i)=>out.writeInt32LE(v,4*i));
    return [0,out];
  } catch (code) {
    if (![2,3,6].includes(code)) throw code;
    return [code,Buffer.alloc(0)];
  }
}

function witness(image,expected,n,quick) {
  const counts={0:0,2:0,3:0,6:0};
  function check(data,error) {
    const result=oracle(data,error,n);
    try { execute(image,expected,snapshot(data,error),result,validateSnapshot,'scan'); }
    catch(e) { throw Error(JSON.stringify([n,data.toString('hex'),error]),{cause:e}); }
    counts[result[0]]++;
  }
  const cases=['',' ','a','A','0','!',' a',' Z!',' !','abc','Int','int','abcdef','abcdefg',
    'genera','generat','generate','generatea','generax','Generate',' zzzzzz','zzzzzz!'];
  if (n===256) cases.push('ab9','aB','0abc','A0','AbCd','Bool','Bytes','Int0','Inte','INT',
    'Genera','Generat','Generax','generate!','generate9','generatu','generat!','generatE',
    'GeneratE','Zzzzzz','Zzzzzzz','aaaaaa','aaaaaaa','abcdefZ',' \r\n\tRunelle','!a','!!');
  // The focused command covers the key transitions once per build.
  // The full gate adds both terminal modes throughout and every byte.
  if (quick && n!==256) cases.splice(0,cases.length,' a','abcdefg','generate','Int');
  for (const text of cases) for (const fail of [false,true]) check(Buffer.from(text),fail);
  if (n>=255) for (const suffix of ['','!','A','9','a','abcdef','abcdefg','generate','Generate'])
    for (const error of [false,true]) check(Buffer.from(suffix.padStart(256,' ')),error);
  if (n===256 && !quick) for (let c=0;c<256;c++) check(Buffer.of(c),false);
  if (!quick) assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],[
    [5,0,3,36],[10,0,6,28],[12,0,8,24],[14,0,10,20],[14,0,10,20],
    [18,1,13,12],[20,8,16,0],[20,8,16,0],[25,9,20,8],[156,186,30,0],
  ][budgets.indexOf(n)]);
  console.log('Native scan budget',n,counts);
}

function prepare(src,compilerBytes,slice) {
  assert.equal(digest(src),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  assert.equal(digest(slice),'f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0');
  assert.equal(digest(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const lines=src.toString().split('\n');
  const driver=n=>['system limit '+n,...lines.slice(1,55),'art main()->Int { bump() scan() return tok() }'].join('\n');
  const source=Buffer.from(require('./dispatch-check').compiler(slice,lines,true));
  assert.equal(digest(source),'5e20b3c561d229d9db80aebf4a34de3f85ddea1e56783aab4c0354b806e37348');
  const hosted=decode(compilerBytes,true);
  const {status,bytes}=hosted(source);
  assert.equal(status,0);
  assert.equal(digest(bytes),'b9d09803cb4d6110ac0b556246acdd91ba3f1c309839f8d22504661c55f7e7f3');
  stack.checkAssembly(source,bytes,'tokcell');
  const restricted=decode(bytes,true);
  const rows=budgets.map(n=>{
    const input=Buffer.from(driver(n));
    assert.equal(input.length,n<10 ? 1446 : 1448);
    const ref=hosted(input);
    assert.equal(ref.status,0);
    assert.equal(ref.bytes.length,2318);
    assert.deepEqual(restricted(input),ref);
    stack.checkAssembly(input,ref.bytes,'scan');
    return {input,n,ref};
  });
  const base=driver(256),small=base.replace(/\s+/g,' ');
  const bad=[base+' ',driver(257),small.replace('limit 256',''),small.replace('limit 256','limit -1'),
    small.replace('get(1)','get(3)'),small.replace('put(1,0)','put(ch(),0)'),
    small.replace('digit()', 'alpha()'),small.replace('if alpha()', 'if unknown()'),
    small.replace('return tok()', 'return tok(1)'),small.replace('return tok()', 'return 0'),
    small.replace('return tok()', 'ch() return tok()'),small+' art f()->Int{return 0}',
    small.replace(lines[3],''),small.slice(0,-1),small.replace('mul(tok(),32)','mul(tok())')].map(text=>{
      assert.notEqual(text,small);
      const input=Buffer.from(text);
      const ref=restricted(input);
      assert.deepEqual(ref,{status:2,bytes:Buffer.alloc(0)},text);
      return {input,ref};
    });
  const validate=(image,expected)=>assert.deepEqual(image,expected);
  for (let i=0;i<2318;i++) {
    const image=Buffer.from(rows[0].ref.bytes);
    image[i]^=1;
    assert.throws(()=>validate(image,rows[0].ref.bytes),assert.AssertionError);
  }
  function verify(dir,quick=false) {
    for (const stage of ['stage2','stage3'])
      assert.deepEqual(fs.readFileSync(join(dir,'accumulate.'+stage)),bytes);
    stack.linked(dir,bytes,'accumulate');
    const images=[];
    for (const {input,n,ref} of [...bad,...rows]) {
      const r=spawnSync('./accumulate',[],{cwd:dir,input,timeout:3000,maxBuffer:3072,
        env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
      if (r.error) throw r.error;
      assert.deepEqual([r.status,r.stderr.length],[ref.status,0]);
      validate(r.stdout,ref.bytes);
      if (ref.status) continue;
      witness(r.stdout,ref.bytes,n,quick);
      images.push(r.stdout);
    }
    console.log('Native complete scan',images.length,'images,',bad.length,'empty rejections');
    return images;
  }
  return {source,verify};
}
module.exports={prepare,oracle};
