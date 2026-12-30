'use strict';
// Closed SIG2 continuations. No external input or emitted code is executed.
const assert=require('node:assert/strict');
const {decode}=require('./hosted');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const pack=tags=>tags.reduce((v,t)=>v*64+t,0);
const configs=[
  [[[0],0],[[0],0]],
  [[[1,0,1,0],0],[[0],1]],
  [[[1,1],1],[[],1]],
  [[[32,0],32],[[0],32]],
  [[[],0],[[0,0,0,0],0]],
];
const repeat=n=>'f('.repeat(n)+'1'+')'.repeat(n);
const good=[
  [0,1,'f(0)'],[0,126,'f(-2147483648)'],[0,123,'g(f(2147483647))'],
  [0,1,' g ( f ( - 12 ) ) \n'],[0,1,repeat(41)],[0,1,repeat(42)],
  [0,3,repeat(42)],[0,1,'f(1)'.padEnd(128)],
  [1,1,'f(g(-1),2,g(3),4)'],[1,120,'g(f(g(1),2,g(3),4))'],
  [1,1,'f(g(1),f(g(2),3,g(4),5),g(6),7)'],
  [2,126,'g()'],[2,120,'f(g(),f(g(),g()))'],
  [3,1,'f(g(8),9)'],[4,1,'g(f(),f(),0,-1)'],
];
// First fault token and stack depth in the separate hosted diagnostic.
const bad=[
  [0,127,'f(0)',0,128],[0,128,'g(0)',0,128],[0,124,'f(g(0))',0,128],
  [0,1,repeat(43).slice(0,128),0,128],[0,4,repeat(42),0,128],[0,1,'f()',41,3],[0,1,'f(g())',41,6],
  [0,1,'f(1,2)',44,3],[0,1,'f(1',-1,3],[0,1,'f(1)g()',263,0],
  [0,1,'f(h(2))',0,4],[0,1,'h()',41,1],[0,1,'f(2147483648)',0,3],
  [0,1,'g(-2147483649)',0,3],[0,1,'g(-)',41,3],
  [1,1,'f(0,h(),g(3),4)',44,3],[1,1,'f(g(1),g(2),h(),4)',44,3],
  [1,1,'f(g(1),2,3,h())',44,3],[1,1,'f(g(1),2,g(3),g(4))',41,3],
  [1,1,'f(g(1) 2,g(3),4)',0,3],[1,1,'f(g(1),)',41,3],
  [2,1,'f(g(),g(1))',0,6],[2,1,'f(g(),0)',41,3],
  [3,1,'f(g(8),g(9))',41,3],[4,1,'g(f(),f(),1,)',41,3],
];

function frame([config,depth,text]) {
  const bytes=Buffer.alloc(164);
  const pair=configs[config];
  const name=text.trim()[0].charCodeAt(0)+160;
  const header=[0x32474953,depth,name,config===3 ? 32 : 1,
    ...pair.map(([tags])=>pack(tags)*8+tags.length),3,pair[0][1]+256*pair[1][1],text.length];
  header.forEach((v,i)=>bytes.writeInt32LE(v,4*i));
  assert(text.length<=128);
  bytes.write(text,36,'ascii');
  return bytes;
}

// Independent parser and GNU assembler. The two labels represent opaque
// fixture PCs, with the emitted data starting at PC 32.
function model(dir,[config,depth,text]) {
  const source=text.replace(/\s/g,'');
  const code=['.intel_syntax noprefix','.text','.org 11','.Lf:','.org 22','.Lg:','.org 32'];
  const trace=Buffer.alloc(784);
  let pc=32,at=0,count=0;
  const take=c=>assert.equal(source[at++],c);
  function expr(base) {
    const literal=/^-?\d+/.exec(source.slice(at));
    if (literal) {
      const n=Number(literal[0]);
      assert.equal(n|0,n);
      at+=literal[0].length;
      code.push('mov eax,'+n);
      pc+=5;
      return 0;
    }
    const name=source[at++];
    assert(name==='f'||name==='g');
    const [tags,result]=configs[config][name==='f' ? 0 : 1];
    const sp=base+3;
    assert(sp<=128);
    take('(');
    for (let i=0;i<tags.length;i++) {
      if (i) take(',');
      const actual=expr(sp);
      assert.equal(actual,tags[i]);
      assert(count<48);
      const offset=16+16*count++;
      trace.set([sp,tags.length-i,actual,source.charCodeAt(at)],offset);
      trace.writeInt32LE(pack(tags),offset+4);
      trace.writeInt32LE((name==='f'?11:22)+result*16777216,offset+8);
      trace.writeInt32LE(pc,offset+12);
      code.push('push rax');
      pc++;
    }
    take(')');
    code.push('dec r14d','jns 1f','mov ecx,5','call [r15+32]',
      '1: call .L'+name,'inc r14d');
    pc+=22;
    return result;
  }
  const result=expr(depth-1);
  assert.equal(at,source.length);
  const run=(cmd,args,input)=>execFileSync(cmd,args,{cwd:dir,env,input,timeout:2000});
  run('as',['--64','-o','ref.o'],code.join('\n')+'\n');
  assert.match(run('readelf',['-r','ref.o']).toString(),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const bytes=fs.readFileSync(join(dir,'ref.bin')).subarray(32);
  assert.equal(bytes.length,pc-32);
  assert(bytes.length<=1024);
  [depth-1,result,bytes.length,count].forEach((v,i)=>trace.writeInt32LE(v,4*i));
  return Buffer.concat([trace,bytes]);
}

// Compile a hosted initializer and flush around exactly the same slice.
// Only this diagnostic distinguishes the first source error site.
function hosted(compile,body,input) {
  const [depth,key,f,g]=[4,8,16,20].map(i=>input.readInt32LE(i));
  const initial=[[7,depth-1],[12,key],[3,32],[11,2],[300,262],[301,263],
    [1400,11+16777216*input[28]],[1401,22+16777216*input[29]],[2500,f],[2501,g]];
  const src=body.toString().replace(' bump() scan()',initial.map(([i,v])=>'put('+i+','+v+')').join(' ')+' bump() scan()')
    .replaceAll('return abort(2)','return abort(add(add(1,get(1)),mul(1024,add(1,get(7)))))')
    .replace(/ return 0\n}$/, ' put(16,32) while lt(get(16),pc()) { write(get(add(4096,get(16)))) put(16,add(get(16),1)) } return get(60)\n}');
  const raw=compile(Buffer.from(src));
  assert.equal(raw.status,0);
  return decode(raw.bytes,true)(input.subarray(36,36+input.readUInt32LE(32)));
}

module.exports=function fixtures(compile,body) {
  const rows=[],allowed=new Set();
  const dir=fs.mkdtempSync('/tmp/runelle-recur-');
  try {
    for (const spec of good) {
      const input=frame(spec),bytes=model(dir,spec);
      assert.deepEqual(hosted(compile,body,input),{status:bytes.readUInt32LE(4),bytes:bytes.subarray(784)},spec[2]);
      allowed.add(bytes.toString('hex'));
      rows.push({input,bytes,status:0});
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const reject=input=>rows.push({input,bytes:Buffer.alloc(0),status:2});
  for (const spec of bad) {
    const input=frame(spec);
    assert.deepEqual(hosted(compile,body,input),{status:1+spec[3]+1024*(1+spec[4]),bytes:Buffer.alloc(0)},spec[2]);
    reject(input);
  }
  const sample=rows[8].input;
  for (const n of [0,31,32,35,36,163]) reject(sample.subarray(0,n));
  reject(Buffer.concat([sample,Buffer.of(0)]));
  for (const [i,values] of [[0,[0,0x31474953]],[4,[-1,0,129]],[8,[261,263,265]],
    [12,[0,33]],[16,[5,8,17,-1]],[20,[5,17]],[24,[1,2,4]],[28,[2,512,65536]],
    [32,[0,129,-1]],[160,[1,-1]]]) for (const value of values) {
    const input=Buffer.from(sample);
    input.writeInt32LE(value,i);
    reject(input);
  }
  const validate=b=>assert(allowed.has(b.toString('hex')));
  const report=rows[8].bytes;
  for (let i=0;i<report.length;i++) {
    const damaged=Buffer.from(report);
    damaged[i]^=1;
    assert.throws(()=>validate(damaged),assert.AssertionError);
  }
  const failures=rows.length-good.length;
  rows.push(...rows.slice(0,good.length));
  console.log(good.length,'SIG2 fragment matches,',bad.length,'hosted first faults,',report.length,'data mutations');
  return {rows,validate,successes:2*good.length,failures};
};
