'use strict';
// Test-only trace of successful formal comparisons in the pinned compiler.
// All external outputs remain data. The only native programs run here
// are the verified bootstrap stages and a fixed observation build.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {decode}=require('./hosted');
const stack=require('./stack-check');
const hash=b=>createHash('sha256').update(b).digest('hex');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};

function observe(source) {
  assert.equal(hash(source),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  const lines=source.toString().split('\n');
  // Append seven little-endian words only after line 318 succeeds.
  const fields=['sp()','top()','get(add(97,sp()))','get(add(98,sp()))',
    'get(64)','get(60)','pc()'];
  const record=['if lt(get(60000),64) {} else { bad() }'];
  fields.forEach((value,i)=>record.push('put(add('+ (60001+i)+',mul(7,get(60000))),'+value+')'));
  record.push('put(60000,add(get(60000),1))');
  lines.splice(526,0,'put(16,0)','while lt(get(16),mul(7,get(60000))) {',
    'put(60449,get(add(60001,get(16))))',
    ...[0,8,16,24].map(k=>'write(band(shr(get(60449),'+k+'),255))'),
    'put(16,add(get(16),1))','}');
  lines.splice(318,0,...record);
  return Buffer.from(lines.join('\n'));
}

const header='system form A(x:Int) form B(x:Int) '+
  'art f(a:A,b:Int,c:B,d:A)->Int { return 1 } '+
  'art g(x:Int)->A { return generate A(5) } '+
  'art h(x:A)->B { return generate B(6) } '+
  'art i(x:Int)->Int { return 7 } art j()->A { return generate A(8) } return ';
const signatures={
  f:[[1,0,2,1],0,1],g:[[0],1,5],h:[[1],2,6],i:[[0],0,7],j:[[],1,8],
};
const repeat=(n,body)=>'i('.repeat(n)+body+')'.repeat(n);
const many=n=>'f(generate A(1),'.repeat(n)+'0'+',generate B(2),generate A(3))'.repeat(n);
const good=[
  'i(0)','i(-2147483648)','i(2147483647)',
  'f(g(1),i(2),h(j()),j())','f(j(),0,h(g(i(-7))),generate A(1))',
  'i(f(g(1),f(j(),0,h(g(9)),j()),generate B(1),g(2)))',
  repeat(41,'1'),repeat(42,'-1'),many(15),many(16),many(17),
];
// Terminal token, stack depth and number of completed comparisons.
// Diagnostics are checked separately in the hosted observer only.
const bad=[
  ['i()',41,3,0],['i(1,2)',44,3,1],['j(1)',0,3,0],
  ['f()',41,3,0],['f(g(1),)',41,3,2],['f(j(),1)',41,3,2],
  ['f(j() 1,h(j()),j())',0,3,1],['f(0,unknown(),0,0)',44,3,0],
  ['f(j(),g(1),unknown(),0)',44,3,2],['f(j(),1,j(),unknown())',44,3,2],
  ['f(j(),1,h(j()),h(j()))',41,3,5],['i(j())',41,3,0],
  ['i(eq(1,1))',41,3,0],['i(z())',41,4,0],['i(i())',41,6,0],
  ['i(2147483648)',0,3,0],[repeat(43,'1'),0,128,0],
];

function assemble(dir,text) {
  const args=['.intel_syntax noprefix','.text','mov r14d,512','{disp32} jmp .Lroot'];
  const pcs={};
  let pc=11;
  for (const [name,[tags,,value]] of Object.entries(signatures)) {
    pcs[name]=pc;
    args.push('.L'+name+':');
    if (tags.length) args.push('push rbp','mov rbp,rsp');
    args.push('mov eax,'+value);
    args.push(...(tags.length ? ['pop rbp','ret '+8*tags.length] : ['ret']));
    pc+=tags.length ? 13 : 6;
  }
  args.push('.Lroot:');
  let at=0;
  const words=[];
  const take=c=>assert.equal(text[at++],c);
  function expression(depth) {
    const literal=/^-?\d+/.exec(text.slice(at));
    if (literal) {
      const n=Number(literal[0]);
      assert.equal(n|0,n);
      args.push('mov eax,'+n);
      pc+=5;
      at+=literal[0].length;
      return 0;
    }
    const ctor=/^generate ([AB])\(/.exec(text.slice(at));
    if (ctor) {
      at+=ctor[0].length;
      assert(depth+1<=128);
      assert.equal(expression(depth+1),0);
      take(')');
      return ctor[1]==='A' ? 1 : 2;
    }
    const name=text[at++];
    assert(Object.hasOwn(signatures,name));
    const [tags,result]=signatures[name];
    const sp=depth+3;
    assert(sp<=128);
    take('(');
    for (let i=0;i<tags.length;i++) {
      if (i) take(',');
      const actual=expression(sp);
      assert.equal(actual,tags[i]);
      const pack=xs=>xs.reduce((v,t)=>64*v+t,0);
      words.push(sp,tags.length-i,pack(tags),pcs[name]+result*16777216,
        pack(tags.slice(0,i+1)),actual,pc);
      args.push('push rax');
      pc++;
    }
    take(')');
    args.push('dec r14d','jns 1f','mov ecx,5','call [r15+32]',
      '1: call .L'+name,'inc r14d');
    pc+=22;
    return result;
  }
  assert.equal(expression(0),0);
  assert.equal(at,text.length);
  args.push('ret');
  const run=(tool,options,input)=>execFileSync(tool,options,{cwd:dir,env,input,timeout:2000});
  run('as',['--64','-o','ref.o'],args.join('\n')+'\n');
  assert.match(run('readelf',['-r','ref.o']).toString(),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const bytes=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(bytes.length,pc+1);
  assert(pc<4096);
  const trace=Buffer.alloc(words.length*4);
  words.forEach((v,i)=>trace.writeInt32LE(v,i*4));
  return {bytes,trace};
}

const original='718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895';
const witness='7cd28e486c57d3cf00a0afb5b225fbdb36269444e438cd425eae45eb4e374e4a';
function prepare(source,compiler) {
  assert.equal(hash(compiler),original);
  const probe=observe(source);
  const compile=decode(compiler,true);
  const raw=compile(probe);
  assert.equal(raw.status,0);
  assert.equal(hash(raw.bytes),witness);
  stack.checkAssembly(source,compiler,'compiler');
  stack.checkAssembly(probe,raw.bytes,'compiler');
  const traced=decode(raw.bytes,true);
  // A hosted-only diagnostic distinguishes the first stop even when
  // multiple faults have the same externally visible abort status.
  const debug=compile(Buffer.from(probe.toString().replaceAll('return abort(2)',
    'return abort(add(get(1),mul(256,add(get(7),mul(256,get(60000))))))')));
  assert.equal(debug.status,0);
  const diagnose=decode(debug.bytes,true);
  const rows=[];
  const dir=fs.mkdtempSync('/tmp/runelle-args-');
  const empty=Buffer.alloc(0);
  const refusal={status:2,bytes:empty};
  try {
    for (const text of good) {
      const input=Buffer.from(header+text);
      const {bytes,trace}=assemble(dir,text);
      const plain={status:0,bytes};
      const observed=trace.length>64*28 ? refusal : {status:0,bytes:Buffer.concat([bytes,trace])};
      assert.deepEqual(compile(input),plain,text);
      assert.deepEqual(traced(input),observed,text);
      rows.push({input,plain,observed});
    }
    for (const [text,token,depth,count] of bad) {
      const input=Buffer.from(header+text);
      assert.deepEqual(compile(input),refusal,text);
      assert.deepEqual(traced(input),refusal,text);
      assert.deepEqual(diagnose(input),{status:token+256*depth+65536*count,bytes:empty},text);
      rows.push({input,plain:refusal,observed:refusal});
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const compilerELF='53ce039d5759345526627308573c8081f73921dd8b44e5f6e19f3008425702ca';
  const traceELF='56c65d7bd2a045124b67610a3b1b12d5a98ee5ef41c1425e70ec56ebcd7f9c90';
  function replay(cwd) {
    const read=name=>fs.readFileSync(join(cwd,name));
    const names=['stage2','stage3','traversal'];
    for (const name of names) {
      const observer=name==='traversal';
      const expected=observer ? raw.bytes : compiler;
      if (!observer) assert.deepEqual(read('traversal.'+name),raw.bytes);
      assert.deepEqual(read(name+'.bin'),expected);
      assert.deepEqual(read(name+'.text'),expected);
      assert.equal(hash(read(name)),observer ? traceELF : compilerELF);
      stack.linked(cwd,expected,name);
    }
    // No compiler output is linked or interpreted. Re-run a successful
    // nested fixture immediately after the last capacity rejection.
    for (const {input,plain,observed} of [...rows,rows[3]]) {
      assert(input.length<=1024);
      for (const name of names) {
        const r=spawnSync('./'+name,[],{cwd,env,input,timeout:3000,maxBuffer:8192});
        if (r.error) throw r.error;
        assert.equal(r.stderr.length,0);
        assert.deepEqual({status:r.status,bytes:r.stdout},name==='traversal' ? observed : plain);
      }
    }
    console.log('Bootstrap arguments:',good.length,'images,',bad.length,
      'empty rejections, 64-event observer cap and reset matched');
  }
  return {probe,replay};
}
module.exports={prepare};
