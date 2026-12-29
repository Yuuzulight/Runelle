'use strict';
// Closed fixtures. Only the LIV2 set can proceed to the linked execution gate.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const {decode}=require('./hosted');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const zero='art f()->Int { return -7 } ';
const one='art f(a:Int)->Int { return 1 } ';
const two='art f(a:Int,b:Int)->Int { return 0 } ';
const unary=n=>'f('.repeat(n)+'1'+')'.repeat(n);
const binary=n=>'f(1,'.repeat(n)+'0'+')'.repeat(n);
const large=n=>one+'art g()->Int { return '+unary(8)+' } return '+unary(n);
const good=[
  zero+'return f()',one+'return f(-2147483648)',two+'return f(1,2147483647)',
  'art abc(a:Int,b:Int,c:Int)->Int { return 5 } return abc(1,2,3)',
  'art xyz(a:Int,b:Int,c:Int,d:Int)->Int { return 9 } return xyz(-1,2,3,4)',
  zero+'art long(x:Int)->Int { return f() } return long(f())',
  one+'art g()->Int { return f(f(-1)) } return f(g())',
  two+'art g(x:Int)->Int { return f(1,2) } return f(g(3),f(4,g(5)))',
  'art z()->Int { return 2 } art a()->Int { return 1 } return z()',
  'art a()->Int { return 1 } art z()->Int { return 2 } return z()',
  one+'return '+unary(42),two+'return '+binary(24),large(34),
  (zero+'return f()').padEnd(249),
];
// The unmodified compiler must also refuse each of these.
const invalid=[
  zero+zero+'return f()', 'art f()->Int { return g() } art g()->Int { return 1 } return f()',
  zero+'return g()',one+'return f()',zero+'return f(1)',two+'return f(1)',
  two+'return f(1,2,3)',one+'return f(1) f(2)',one+'return f(2147483648)',
  one+'return f(-2147483649)',one+'return f(g())',one+'return '+unary(43),
  'art f(x:Int,x:Int)->Int { return 1 } return f(1,2)',
  'art f(a:Int,b:Int,c:Int,d:Int,e:Int)->Int { return 1 } return 1',
  'art f(x:A)->Int { return 0 } return f(1)','art f()->A { return 0 } return f()',
  'art f(x Int)->Int { return 0 } return f(1)','art f()->Int { return 0 return f()',
  'art f()->Int { return 0 }','art add()->Int { return 0 } return add()',
  'art return()->Int { return 0 } return 1','art A()->Int { return 1 } return 1',
];
// These are valid bootstrap inputs outside the bounded direct profile.
const excluded=[
  'return 1',zero+'art g()->Int { return 2 } art h()->Int { return 3 } return h()',
  'art f()->Int { return f() } return 1',
  'art f(x:Int)->Int { return x } return f(1)',
  zero+'return add(1,2)',zero+'art main()->Int { return 1 }',
  two+'return '+binary(25),large(35),
];
// Exercise all ten formal positions as well as nontrivial caller frames.
const identity=excluded[3];
const reads=[identity];
for (let n=1;n<=4;n++) {
  const names=['aa','bb','cc','dd'].slice(0,n);
  const args=['-2147483648','2147483647','-71','0'].slice(0,n);
  for (const id of names)
    reads.push('art pick('+names.map(x=>x+':Int').join(',')+')->Int { return '+id+' } return pick('+args.join(',')+')');
}
reads.push(
  'art f(a:Int,b:Int)->Int { return a } art g(x:Int,y:Int)->Int { return f(y,x) } return g(-2,17)',
  'art f(a:Int,b:Int)->Int { return b } art g(a:Int,b:Int)->Int { return f(f(a,b),f(b,a)) } return g(12,-99)',
  'art f(x:Int)->Int { return x } art g(x:Int)->Int { return f(f(x)) } return f(g(f(-13)))',
  'art f(x:Int,y:Int)->Int { return y } art g(y:Int)->Int { return f(y,y) } return g(53)',
  'art f(x:Int)->Int { return x } art g(a:Int,b:Int,c:Int,d:Int)->Int { return f(c) } return g(1,2,-3,4)',
  'art f(x:Int)->Int { return x } art g(f:Int)->Int { return f(f) } return g(-19)',
  'art f(x:Int)->Int { return x } art g()->Int { return f(22) } return f(g())',
  'art f(x:Int)->Int { return x } return '+unary(42));
const badReads=[
  'art f(x:Int)->Int { return y } return f(1)',
  'art f(x:Int)->Int { return x } return x',
  'art f(x:Int)->Int { return x } art g()->Int { return x } return g()',
  'art f(x:Int,y:Int)->Int { return x } art g(x:Int)->Int { return f(x,y) } return g(1)',
  'art f(x:Int)->Int { bind x=1 return x } return f(1)',
  'art f(a:Int,b:Int,c:Int,a:Int)->Int { return a } return f(1,2,3,4)',
  'art f(a:Int)->Int { return a } return f(z,2147483648)',
  'art f(x:Int)->Int { return x() } return f(1)',
  'art f(x:Int)->Int { return x } return f(2147483648)',
  'art f(x:Int)->Int { return x } return '+unary(43),
];
function frame(text,loads) {
  const data=Buffer.alloc(264);
  data.write(loads ? 'LIV2' : 'LIV1');
  assert(text.length<=256);
  data.writeUInt32LE(text.length,4);
  data.write(text,8,'ascii');
  return data;
}

function model(dir,text,plan) {
  // Single-pass symbol resolution. A name becomes available only after
  // its body, epilogue and closing brace have been consumed.
  const tokens=text.match(/[a-z]+|Int|-?\d+|\S/g);
  const table=new Map(), report=Buffer.alloc(816);
  const asm=['.intel_syntax noprefix','.text','mov r14d,512','{disp32} jmp .Lroot'];
  let at=0,pc=11,events=0;
  const take=s=>assert.equal(tokens[at++],s);
  function name() {
    const id=tokens[at++];
    assert(/^[a-z]{1,6}$/.test(id));
    assert(!['if','while','return','main','add','sub','mul','lt','eq','band','shr',
      'get','put','abort','read','write'].includes(id));
    return id;
  }
  const refs=[],targets=[],guards=[],returns=[];
  let params=new Set(),peak=8;
  function expr(base) {
    if (/^-?\d+$/.test(tokens[at])) {
      const value=Number(tokens[at++]);
      assert.equal(value|0,value);
      asm.push('mov eax,'+value);
      pc+=5;
      return ()=>value;
    }
    const id=name();
    if (plan && tokens[at]!=='(') {
      assert(params.has(id) && base<128);
      const index=[...params].indexOf(id);
      const disp=8*(params.size-index+1);
      assert([16,24,32,40].includes(disp));
      refs.push([pc,disp]);
      asm.push('mov eax,DWORD PTR [rbp+'+disp+']');
      pc+=3;
      return values=>values[index];
    }
    assert(table.has(id));
    const {arity,offset,body}=table.get(id);
    const args=[];
    const sp=base+3;
    assert(sp<=128);
    take('(');
    for (let i=0;i<arity;i++) {
      if (i) take(',');
      args.push(expr(sp));
      assert(events<48);
      const pos=48+16*events++;
      report.set([sp,arity-i,0,tokens[at].charCodeAt(0)],pos);
      report.writeUInt32LE(offset,pos+8);
      report.writeUInt32LE(pc,pos+12);
      asm.push('push rax');
      pc++;
    }
    take(')');
    guards.push(pc+10);
    targets.push([pc+14,'call',offset]);
    asm.push('dec r14d','jns 1f','mov ecx,5','call [r15+32]','1: call .Lfn'+id,'inc r14d');
    pc+=22;
    return (values,used,depth)=>{
      const actual=[];
      for (const arg of args) actual.push(arg(values,used+8*actual.length,depth));
      assert(depth<2);
      const frame=used+8*arity+(arity ? 16 : 8);
      peak=Math.max(peak,frame);
      return body(actual,frame,depth+1);
    };
  }
  take('system');
  while (tokens[at]==='art') {
    take('art');
    const id=name(),offset=pc;
    assert(table.size<2 && !table.has(id));
    params=new Set();
    take('(');
    while (tokens[at]!==')') {
      if (params.size) take(',');
      const arg=name();
      assert(!params.has(arg) && params.size<4);
      params.add(arg);
      take(':'); take('Int');
    }
    const arity=params.size;
    for (const s of [')','-','>','Int','{','return']) take(s);
    asm.push('.Lfn'+id+':');
    if (arity) { asm.push('push rbp','mov rbp,rsp'); pc+=4; }
    const body=expr(0);
    params=new Set();
    returns.push([pc+(arity?1:0),arity]);
    if (arity) { asm.push('pop rbp','ret '+8*arity); pc+=4; }
    else { asm.push('ret'); pc++; }
    take('}');
    const token=[...id].reduce((n,c)=>32*n+c.charCodeAt(0)-96,0)+256;
    const index=4*table.size;
    report.writeUInt32LE(token,index);
    report.writeUInt32LE(offset,index+8);
    report.writeUInt32LE(arity,index+16);
    table.set(id,{arity,offset,body});
  }
  assert(table.size);
  take('return');
  asm.push('.Lroot:');
  const root=pc;
  const evaluate=expr(0);
  asm.push('ret');
  pc++;
  assert.equal(at,tokens.length);
  assert(pc<=1024);
  report.writeUInt32LE(table.size,24);
  report.writeUInt32LE(4,28);
  report.writeUInt32LE(pc,40);
  report.writeUInt32LE(events,44);
  const run=(cmd,args,input)=>execFileSync(cmd,args,{cwd:dir,env,input,timeout:2000});
  run('as',['--64','-o','ref.o'],asm.join('\n')+'\n');
  assert.match(run('readelf',['-r','ref.o']).toString(),/no relocations/);
  run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const bytes=fs.readFileSync(join(dir,'ref.bin'));
  assert.equal(bytes.length,pc);
  assert.equal(bytes.readInt32LE(7)+11,root);
  if (plan) {
    const output=Buffer.alloc(4);
    output.writeInt32LE(evaluate([],8,0));
    assert(refs.length && peak<=96);
    Object.assign(plan,{full:bytes,output,depth:0,site:0,status:0,tree:true,wide:true,
      loads:{refs,targets,guards,returns,root,peak}});
  }
  return Buffer.concat([report,bytes]);
}

module.exports=function fixtures(compile,source,execute) {
  const loads=!!execute;
  const plans=[];
  const positive=loads ? reads : good;
  const negative=loads ? invalid.concat(badReads) : invalid;
  const outside=loads ? excluded.filter(s=>s!==identity) : excluded;
  const rows=[],allowed=new Set();
  const dir=fs.mkdtempSync('/tmp/runelle-live-');
  const reject=input=>rows.push({input,bytes:Buffer.alloc(0),status:2});
  // This hosted-only diagnostic records the token and depth at abort.
  const diagnostic=compile(Buffer.from(source.toString().replaceAll('return abort(2)',
    'return abort(add(add(1,get(1)),mul(1024,add(1,get(7)))))')));
  assert.equal(diagnostic.status,0);
  const diagnose=decode(diagnostic.bytes,true);
  try {
    for (const spec of positive) {
      const text='system '+spec;
      const plan=loads ? {} : null;
      const bytes=model(dir,text,plan);
      if (loads) plans.push(plan);
      assert.deepEqual(compile(Buffer.from(text)),{status:0,bytes:bytes.subarray(816)},text);
      rows.push({input:frame(text,loads),bytes,status:0});
      allowed.add(bytes.toString('hex'));
    }
    for (const spec of [...negative,...outside]) {
      const text='system '+spec;
      const r=compile(Buffer.from(text));
      assert.equal(r.status,negative.includes(spec)?2:0,text);
      if (r.status) assert.equal(r.bytes.length,0);
      assert.throws(()=>model(dir,text,loads ? {} : null),assert.AssertionError,text);
      reject(frame(text,loads));
    }
    if (loads) for (const [i,token,sp] of [[0,125,1],[1,-1,1],[2,125,1],[3,41,4],[6,44,4]]) {
      const input=Buffer.from('system '+badReads[i]);
      assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},badReads[i]);
    }
    for (const [i,token,sp] of [[0,262,0],[1,41,1],[2,41,1],[3,41,3],[4,0,3],[5,41,3],[11,0,128]]) {
      const input=Buffer.from('system '+invalid[i]);
      assert.deepEqual(diagnose(input),{status:token+1+1024*(sp+1),bytes:Buffer.alloc(0)},invalid[i]);
    }
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  const sample=rows[7].input;
  for (const n of [0,4,7,8,263]) reject(sample.subarray(0,n));
  reject(Buffer.concat([sample,Buffer.of(0)]));
  for (const [i,v] of [[0,0],[0,0x32474953],[4,0],[4,257],[4,-1],[260,1]]) {
    const copy=Buffer.from(sample);
    copy.writeInt32LE(v,i);
    reject(copy);
  }
  const validate=b=>assert(allowed.has(b.toString('hex')));
  const record=rows[7].bytes;
  for (let i=0;i<record.length;i++) {
    const damaged=Buffer.from(record);
    damaged[i]^=1;
    assert.throws(()=>validate(damaged),assert.AssertionError);
  }
  if (loads) {
    const digest=require('node:crypto').createHash('sha256');
    plans.forEach(p=>digest.update(p.full.toString('hex')+'\n'));
    assert.equal(digest.digest('hex'),'03586324f8660b51a82dddbbc0a3ef2512be94a1b1fa61370e7d96972359b67d');
    const wrongVersion=Buffer.from(sample);
    wrongVersion.write('LIV1');
    reject(wrongVersion);
  }
  const failures=rows.length-positive.length;
  rows.push(...rows.slice(0,positive.length));
  console.log(positive.length,loads ? 'formal load images, 12 hosted first faults,' : 'live declaration images, 7 hosted first faults,',record.length,'data mutations');
  function witness(i,record) {
    if (i>=plans.length) return;
    assert.deepEqual(record,rows[i].bytes);
    execute(plans[i],record,b=>b.subarray(816));
    if (i===plans.length-1) console.log('Verified live parameter returns:',plans.length);
  }
  return {rows,validate,successes:2*positive.length,failures,witness};
};
