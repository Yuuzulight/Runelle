'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {hash}=require('./corpus');
const {input}=require('./runtime-record');
const {source}=require('./pair-data');
const receiver=require('./child-frame');
const host=require('./child-grant');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const frame=Buffer.from('2900000001000000','hex');
function complete(s) {
  s.stdoutEnd();
  s.stderrEnd();
  return s.close(0,null);
}
test('all 128 chunk partitions produce one owned eight-byte frame at close',()=>{
  for(let mask=0;mask<128;mask++) {
    const s=receiver(),data=Buffer.from(frame);
    let start=0;
    for(let i=0;i<8;i++) if(i===7 || mask&(1<<i)) {
      assert(s.output(data.subarray(start,i+1)));
      start=i+1;
    }
    data.fill(0);
    assert.deepEqual(complete(s),frame);
    assert.throws(()=>s.close(0,null),/Lifetime/);
    assert.throws(()=>s.output(frame),/Lifetime/);
  }
});
test('short, surplus, late, errored and unclosed streams cannot release even a valid prefix',()=>{
  for(let i=0;i<8;i++) {
    const s=receiver();
    s.output(frame.subarray(0,i));
    assert.throws(()=>complete(s),/Incomplete/);
  }
  for(const chunks of [[Buffer.alloc(9)],[frame,Buffer.alloc(1)],[frame,frame]]) {
    const s=receiver();
    for(const c of chunks) s.output(c);
    assert.throws(()=>complete(s),/Output/);
  }
  for(const reason of ['Cancelled','Timeout','Stderr','Pipe error','Child error']) {
    const s=receiver();
    s.output(frame);
    s.refuse(reason);
    assert.throws(()=>complete(s),e=>e.message===reason);
  }
  for(const [code,signal] of [[1,null],[null,null],[0,'SIGTERM'],[null,'SIGKILL']]) {
    const s=receiver();
    s.output(frame);
    s.stderrEnd();
    s.stdoutEnd();
    assert.throws(()=>s.close(code,signal),/Child status/);
  }
  for(const method of ['stdoutEnd','stderrEnd']) {
    const s=receiver();
    s.output(frame);
    s[method]();
    assert.throws(()=>s.close(0,null),/Incomplete/);
  }
  const late=receiver();
  late.stdoutEnd();
  assert.equal(late.output(frame),false);
  assert.throws(()=>late.close(0,null),/Output/);
});
test('one Windows grant binds the entire build, request and coherent return',()=>{
  const issuer=host(),target='win32-x64',request=input(83,2);
  const child=read('child-manifest.json'),m=JSON.parse(child);
  const args=[target,request.toString('hex'),source(83,2),read('runtime-manifest.json'),
    read('pair-manifest.json'),child];
  const inputs=JSON.stringify(['pair.c','child-windows.s','pair-windows.s','child-kernel32.def']
    .map(f=>hash(read(f))));
  const token=()=>issuer.grant(target,83,2);
  for(let i=0;i<args.length;i++) {
    const t=token(),bad=args.slice();
    bad[i]+=' ';
    assert.throws(()=>issuer.begin(t,...bad));
    assert.throws(()=>issuer.begin(t,...args),/Denied/);
  }
  assert.throws(()=>issuer.begin(host().grant(target,83,2),...args),/Denied/);
  for(let i=0;i<=3;i++) {
    const s=issuer.begin(token(),...args);
    const steps=[s.inputs,s.objects,s.consume],values=[inputs,JSON.stringify(m.objects),m.image];
    for(let j=0;j<i;j++) {
      const v=steps[j](values[j]);
      if(j===2) assert.deepEqual(v,request);
    }
    if(i<3) assert.throws(()=>steps[i](values[i]+'x'),/Measurement/);
    else {
      const parts=s.finish(frame).parts;
      assert.equal(Object.getPrototypeOf(parts),null);
      assert(Object.isFrozen(parts));
      assert.deepEqual({...parts},{quotient:41,remainder:1});
    }
    assert.throws(()=>s.consume(m.image),/Lifetime/);
  }
  for(let bit=0;bit<64;bit++) {
    const s=issuer.begin(token(),...args),r=receiver(),bad=Buffer.from(frame);
    s.inputs(inputs);
    s.objects(JSON.stringify(m.objects));
    s.consume(m.image);
    bad[bit>>3]^=1<<(bit%8);
    r.output(bad);
    assert.throws(()=>s.finish(complete(r)),/Protocol|Mismatch/);
    assert.throws(()=>s.finish(frame),/Lifetime/);
  }
});
test('GNU as independently reproduces the Win64 instruction bytes', {skip:process.platform!=='linux' || process.arch!=='x64'},()=>{
  const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'caller-'));
  try {
    const asm=read('child-windows.s').split('\n').filter(l=>!l.trim().startsWith('.seh')).join('\n');
    execFileSync('/usr/bin/as',['--64','-o','caller.o'],{cwd,input:asm});
    execFileSync('/usr/bin/objcopy',['-j','.text','-O','binary','caller.o','code'],{cwd});
    assert.deepEqual(fs.readFileSync(path.join(cwd,'code')),require('./child-pe').callerCode());
  } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
