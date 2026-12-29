'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {decode,decodeSequence}=require('./hosted');
const stack=require('./stack-check');
const {snapshot,validateSnapshot}=require('./walk-check').helpers;
const {oracle}=require('./sequence-check');
const execute=require('./snapshot-witness');
const digest=b=>createHash('sha256').update(b).digest('hex');
const budgets=[0,1,2,3,4,9,10,11,12,255,256];

// Only these closed fixtures can enter the execution gate. The driver
// produces the expression body. The pinned bootstrap supplies the frame.
const fixtures=[
  ['add',1,2],['add',2147483647,0],['add',2147483647,1],['add',-2147483648,2147483647],
  ['sub',3,-2],['sub',1,9],['sub',-2147483648,1],['sub',2147483647,-1],
  ['mul',46340,46340],['mul',46341,46341],['mul',-2147483648,1],['mul',-2147483648,-1],
];

function evaluate(row,body,compile) {
  assert(fixtures.includes(row));
  const [op,a,b]=row;
  const {status,bytes}=compile(Buffer.from('system art main()->Int { return '+op+'('+a+','+b+') }'));
  assert.equal(status,0);
  const full=Buffer.concat([Buffer.from('41be00020000e900000000','hex'),body,Buffer.from([195])]);
  assert.deepEqual(full,bytes);
  assert.equal(full.length,op==='mul' ? 40 : 39);
  const x=BigInt(a),y=BigInt(b);
  const value=op==='mul' ? x*y : op==='sub' ? x-y : x+y;
  const trap=value!==BigInt.asIntN(32,value);
  const output=Buffer.alloc(trap ? 0 : 4);
  if (!trap) output.writeInt32LE(Number(value));
  const cwd=fs.mkdtempSync('/tmp/runelle-arithmetic-');
  const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
  const run=(cmd,...args)=>execFileSync(cmd,args,{cwd,env,timeout:2000,maxBuffer:32768}).toString();
  const read=file=>fs.readFileSync(join(cwd,file));
  const write=(file,data)=>fs.writeFileSync(join(cwd,file),data,{flag:'wx'});
  try {
    write('ref.S',['.intel_syntax noprefix','.text','mov r14d,512','{disp32} jmp 1f','1:',
      'mov eax,'+a,'push rax','mov eax,'+b,'mov edx,eax','pop rax',
      (op==='mul'?'imul':op)+' eax,edx','jno 2f','mov ecx,3','call [r15+32]','2: ret',''].join('\n'));
    run('as','--64','-o','ref.o','ref.S');
    run('objcopy','-O','binary','-j','.text','ref.o','ref.bin');
    assert.deepEqual(read('ref.bin'),full);
    const runtime=fs.readFileSync(join(__dirname,'top-runtime.S'));
    assert.equal(digest(runtime),'d99ec83ef3da7c5db6c21158f44961e6d39aa2b7caead60ead9e8332eef7b75b');
    // No child function frame. Both the return address and the one
    // temporary push are bounded by 16 bytes. The trap follows the pop.
    write('runtime.S',runtime.toString().replace('cmp r14d,511','cmp r14d,512')
      .replace('lea rax,[r12-32]','xor eax,eax'));
    write('verified.bin',full);
    const depth=trap?16:0,site=trap?full.length-1:0;
    run('as','--64','--defsym','depth='+depth,'--defsym','site='+site,'-o','w.o','runtime.S');
    run('objcopy','-O','binary','-j','.text','w.o','text');
    const text=read('text');
    assert.equal(digest(text.subarray(0,254)),'f4ee7874d5e2559cd4dcfa8a9150d4ce8d3696acb3538ae2315b140cd586e5c1');
    assert.deepEqual(text.subarray(254),Buffer.concat([Buffer.from([depth,site]),full]));
    run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','w.o');
    for (const f of ['ref.o','w.o','witness']) assert.match(run('readelf','-r',f),/no relocations/);
    const ph=run('readelf','-lW','witness');
    assert.match(ph,/Entry point 0x401000/);
    assert.match(ph,/There are 3 program headers/);
    assert.match(ph,/GNU_STACK.* RW /);
    const size='0x'+text.length.toString(16).padStart(6,'0');
    assert.deepEqual(ph.split('\n').filter(l=>/^  LOAD /.test(l)).map(l=>l.trim().split(/\s+/)),[
      ['LOAD','0x000000','0x0000000000400000','0x0000000000400000','0x0000e8','0x0000e8','R','0x1000'],
      ['LOAD','0x001000','0x0000000000401000','0x0000000000401000',size,size,'R','E','0x1000'],
    ]);
    assert.deepEqual(read('witness').subarray(4096,4096+text.length),text);
    const listing=run('objdump','-d','--start-address=0x401100','-Mintel','--no-show-raw-insn','witness');
    assert.match(listing,/jmp\s+40110b /);
    assert.match(listing,op==='mul' ? /jno\s+401127 / : /jno\s+401126 /);
    assert.match(listing,/call\s+QWORD PTR \[r15\+0x20\]/);
    const result=spawnSync('./witness',[],{cwd,env,input:Buffer.alloc(0),timeout:2000,maxBuffer:16});
    if (result.error) throw result.error;
    assert.deepEqual([result.status,result.stdout,result.stderr.length],[trap ? 3 : 0,output,0]);
    return trap;
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}

function witness(image,expected,n,compile) {
  let executions=0,traps=0;
  const hosted=decodeSequence(expected),short=decodeSequence(expected,true);
  const counts={0:0,2:0,3:0,6:0};
  function check(data,error,profile='arith') {
    const result=oracle(data,error,n,profile);
    try {
      assert.deepEqual((profile==='arith' ? hosted : short)(data,error),result);
      const body=execute(image,expected,snapshot(data,error),[result.status,result.bytes],validateSnapshot,profile);
      if (body && n===256 && !error) {
        const row=fixtures.find(([op,a,b])=>data.equals(Buffer.from(op+'('+a+','+b+')')));
        if (row) {
          if (evaluate(row,body,compile)) traps++;
          executions++;
        }
      }
    } catch(e) { throw Error(JSON.stringify([n,data.toString('hex'),error]),{cause:e}); }
    if (profile==='arith') counts[result.status]++;
    else assert.deepEqual(result,{status:2,bytes:Buffer.alloc(0)});
  }
  const cases=['add(1,2)','sub(3,-2)','mul(-2,-3)','mul(0,0) ','add(1,2147483648)','sub(-2147483649,0)'];
  if (n===256) cases.push('','1','add','add(','add()','add(1)','add(1,2','add(,2)','add(1,)',
    'sub(1,,2)','mul(1 2)','add(1,2,3)','sub(1,2)!','add(1,2)a','mul(1,2)\0','sub(1,2a)',
    'div(1,0)','eq(1,2)','band(1,2)','put(4,5)','shr(1,2)','Add(1,2)','read()','add(add(1,2),3)',
    'add(1,mul(1,2))','add(a,1)','sub(1,+2)','mul(--1,2)','add(1,-2147483649)','mul(2147483648,0)',
    'add(2147483647,1)','sub(-2147483648,1)','mul(-2147483648,-1)','mul(46340,46340)',
    'mul(46341,46341)','sub(2147483647,-1)','add(-2147483648,2147483647)','sub(1,9)',
    'add(2147483647,0)','mul(-2147483648,1)',' sub ( - 001,\t-2 )\n','add(1,2)abcdefg');
  if (n>=255) cases.push('add(1,2)'.padEnd(256),'mul(1,2)'.padStart(256));
  for (const text of cases) for (const fail of [false,true]) check(Buffer.from(text),fail);
  if (n===256) for (const text of ['add(1,2)','mul(1,2)','sub(1,2) ']) check(Buffer.from(text),false,'arith-short');
  if (n===256) assert.deepEqual([executions,traps],[12,5]);
  assert.deepEqual([counts[0],counts[2],counts[3],counts[6]],[
    [0,0,0,12],[0,0,0,12],[0,0,0,12],[0,0,0,12],[0,0,0,12],
    [4,0,4,4],[4,0,4,4],[4,0,4,4],[4,0,4,4],[6,4,6,0],[17,56,27,0],
  ][budgets.indexOf(n)]);
  console.log('Native checked arithmetic',n,counts);
}

function prepare(src,compilerBytes,slice) {
  assert.equal(digest(src),'17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  assert.equal(digest(slice),'f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0');
  assert.equal(digest(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const lines=src.toString().split('\n');
  // Keep expr's numeric discriminator and reject all other arms.
  // Use the three arithmetic arms of binary and exclude other two() tags.
  // The outer driver requires the same EOF guard as compiler main.
  const driver=n=>['system limit '+n,...lines.slice(1,55),...lines.slice(87,103),
    ...lines.slice(55,71),...lines.slice(103,109),
    ...lines.slice(178,191),...lines.slice(272,275),'bad() } return 0 }',
    ...lines.slice(71,79),...lines.slice(122,126),...lines.slice(150,155),...lines.slice(160,166),
    'art main()->Int { bump() scan()',lines[277].split('else { ')[1].split(' }')[0],
    ...lines.slice(293,296),
    'if add(add(eq(top(),1412),eq(top(),20386)),eq(top(),14252)) {} else { bad() }',
    ...lines.slice(296,298),'} else { bad() }',lines[334],'} else { bad() }',lines[337],
    lines[520].trim(),'return tok() }'].join('\n');
  const source=Buffer.from(require('./dispatch-check').compiler(slice,lines,'arith'));
  assert.equal(digest(source),'c313da3a8abf921800aaa3dfe762a44a9f59c3b4a81f9fab07f6de7e7706b417');
  const hosted=decode(compilerBytes,true);
  const {status,bytes}=hosted(source);
  assert.equal(status,0);
  assert.equal(digest(bytes),'f7adb9a407fcce99245f637938a6107bb36c1c3c6a8f9ed259b4a8ee30c4f623');
  stack.checkAssembly(source,bytes,'tokcell');
  const restricted=decode(bytes,true);
  const rows=budgets.map(n=>{
    const input=Buffer.from(driver(n));
    assert.equal(input.length,4026+String(n).length);
    const ref=hosted(input);
    assert.equal(ref.status,0);
    assert.equal(ref.bytes.length,7289);
    assert.deepEqual(restricted(input),ref);
    stack.checkAssembly(input,ref.bytes,'arith');
    return {input,n,ref};
  });
  const base=driver(256),small=base.replace(/\s+/g,' ');
  const bad=[base+' ',driver(257),small.replace('limit 256',''),small.replace('limit 256','limit -1'),
    ...['11','12','10','-1','ch()'].map(key=>small.replace('get(9)','get('+key+')')),
    small.replace('put(6,0)','put(11,0)'),small.replace('put(9,','put(10,'),
    small.replace('4096,pc()', '4097,pc()'),small.replace('4096,pc()', '4096,ch()'),
    small.replace('4096,get(5)','4096,get(4)'),small.replace('4099,get(5)','4100,get(5)'),
    small.replace('4098,get(5)','4097,get(5)'),small.replace('4096,pc()','-1,pc()'),
    small.replace('emit() imm()', 'imm()'),small.replace('emit() imm()', 'emit() emit() imm()'),
    small.replace('word() return','return'),
    small.replace('return tok()', 'return tok(1)'),small.replace('return tok()', 'return 0'),
    small.replace('put(60,0)','put(61,0)'),small.replace('put(71,1)','put(72,1)'),
    small.replace('emit() expr()', 'expr()'),small.replace('expr() numarg()', 'expr()'),
    small.replace('add(100,sp())','add(99,sp())'),small.replace('add(99,sp())','add(100,sp())'),
    small.replace('add(99,sp())','add(99,pc())'),small.replace('add(100,sp())','add(100,ch())'),
    small.replace('put(8,tok())','put(8,0)'),small.replace('pop() if eq(tok(),-1)','if eq(tok(),-1)'),
    small+' art f()->Int{return 0}',small.slice(0,-1)].map(text=>{
      assert.notEqual(text,small);
      const input=Buffer.from(text);
      const ref=restricted(input);
      assert.deepEqual(ref,{status:2,bytes:Buffer.alloc(0)},text);
      return {input,ref};
    });
  assert.equal(bad.length,34);
  const validate=(image,expected)=>assert.deepEqual(image,expected);
  for (let i=0;i<7289;i++) {
    const image=Buffer.from(rows[0].ref.bytes);
    image[i]^=1;
    assert.throws(()=>validate(image,rows[0].ref.bytes),assert.AssertionError);
  }
  function verify(dir) {
    for (const stage of ['stage2','stage3'])
      assert.deepEqual(fs.readFileSync(join(dir,'arith.'+stage)),bytes);
    stack.linked(dir,bytes,'arith');
    const images=[];
    for (const {input,n,ref} of [...bad,...rows]) {
      const r=spawnSync('./arith',[],{cwd:dir,input,timeout:3000,maxBuffer:8192,
        env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}});
      if (r.error) throw r.error;
      assert.deepEqual([r.status,r.stderr.length],[ref.status,0]);
      validate(r.stdout,ref.bytes);
      if (ref.status) continue;
      witness(r.stdout,ref.bytes,n,hosted);
      images.push(r.stdout);
    }
    console.log('Native arith',images.length,'images,',bad.length,'empty rejections');
    return images;
  }
  return {source,verify};
}
module.exports={prepare,oracle};
