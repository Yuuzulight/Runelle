'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const native=require('./form-darwin-pair');
const {assembly,verify}=require('./form-darwin-pair-proof');
const {host}=require('./form-win64-pair-proof');
const ir=require('./form-pair-map8'),input=require('./form-pair-input');
const {mapRecord,filterRecord}=require('./form-pair-record-oracle');
const pins={
  arm64:['b8c023a69d1e696903578a1078a4c9fa03dad8306baef589a7c1c6db43d1c6d0',
    '38a6204d588858e9b1d563b0b062f0c345c52781cf19262bc3fbdc9e47062896'],
  x64:['b0fd00e8276010b034fe5ee874f8fbdaf85ac780bed02a361706a9ff27a6bf3f',
    '4f0a38d626e5d809eb352ce32a3945c83c5ed877bd03247cf87c4cdb0c88601b']
};
for(const filter of [false,true]){
  const op=filter?'filter':'map',compile=native[op],model=filter?ir.filter8:ir;
  const {programs,rows}=require('./form-pair-'+op+'8-cases');
  const max=filter?536:512;
  test('Darwin pair '+op+' closed target and identity',()=>{
    for(const arch of ['x64','arm64']){
      const target='darwin-'+arch;
      for(const s of programs){
        const wire=model.lower(s),code=compile(s,wire,target);
        assert.equal(require('node:crypto').createHash('sha256').update(code).digest('hex'),pins[arch][+filter]);
        assert.throws(()=>compile(s,wire,'linux-x64'));
        assert.throws(()=>compile(s,wire+' ',target));
        assert.throws(()=>compile(programs.find(x=>x!==s),wire,target));
        assert.throws(()=>native[filter?'map':'filter'](s,wire,target));
      }
    }
  });

  if(process.platform==='darwin')test('Darwin pair '+op+' native object, linked leaf and caller',t=>{
    const arch=process.arch,target='darwin-'+arch;
    assert(arch==='arm64'||arch==='x64');
    const cpu=arch==='arm64'?'arm64':'x86_64';
    assert.equal(execFileSync('/usr/bin/uname',['-m'],{encoding:'utf8'}).trim(),cpu);
    const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pair-'));
    t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
    const file=p=>path.join(tmp,p),read=p=>fs.readFileSync(file(p));
    const clang=(...args)=>execFileSync('/usr/bin/xcrun',['clang','-arch',cpu,...args],{cwd:tmp,timeout:30000});
    let records=0;
    for(const s of programs){
      const wire=model.lower(s),code=compile(s,wire,target);
      fs.writeFileSync(file('leaf.s'),native.envelope(s,wire,target,filter));
      fs.writeFileSync(file('reference.s'),assembly(s,arch,filter));
      for(const stem of ['leaf','reference'])clang('-c',stem+'.s','-o',stem+'.o');
      const obj=read('leaf.o');
      assert.deepEqual(obj,read('reference.o'));
      function gate(bytes,linked){
        const pos=verify(bytes,arch,code,linked);
        for(const i of [4,pos,pos+code.length-1]){
          const bad=Buffer.from(bytes);bad[i]^=1;
          assert.throws(()=>verify(bad,arch,code,linked));
        }
      }
      gate(obj,false);
      const codec=(filter?input.filter8:input.map8)(s);
      const frames=rows.map(xs=>host(s,Buffer.from(codec.pack(...xs))));
      const descriptor=frames[0].subarray(12,12+frames[0][9]);
      assert.equal(frames[0][11],0);
      clang('-std=c11','-O2','-Wall','-Wextra','-Werror','-DMAX_VISITS='+max,
        '-DFRAMES='+frames.length,'-DDESCRIPTOR='+[...descriptor].join(','),
        path.join(__dirname,'form-darwin-pair-host.c'),'leaf.o','-o','probe');
      execFileSync('/usr/bin/codesign',['--force','--sign','-',file('probe')]);
      execFileSync('/usr/bin/codesign',['--verify','--strict',file('probe')]);
      gate(read('probe'),true);
      for(const at of [0,4,8,9,10,11,12,20,263]){
        const bad=Buffer.from(frames[1]);bad[at]^=128;
        const r=spawnSync(file('probe'),[],{input:bad,timeout:5000});
        assert.equal(r.status,2);assert.equal(r.stdout.length,0);
      }
      const out=execFileSync(file('probe'),[],{input:Buffer.concat(frames),maxBuffer:4*1024*1024,timeout:15000});
      let at=0;
      for(const xs of rows){
        for(const fuel of [...Array.from({length:max+1},(_,i)=>i),9999,10000]){
          const expected=(filter?filterRecord(xs,fuel):mapRecord(xs,fuel,true)).out.subarray(0,88);
          for(let high=0;high<2;high++){
            assert.deepEqual(out.subarray(at,at+88),expected);
            at+=88;records++;
          }
        }
      }
      assert.equal(out.length,at);
    }
    assert.equal(records,filter?51744:35020);
    console.log({arch,op,records,images:programs.length});
  });
}
