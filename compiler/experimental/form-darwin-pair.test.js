'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const native=require('./form-darwin-pair');
const {assembly,verify}=require('./form-darwin-pair-proof');
const {host}=require('./form-win64-pair-proof');
const ir=require('./form-pair-map8'),input=require('./form-pair-input');
const {mapRecord,filterRecord,record}=require('./form-pair-record-oracle');
const pins={
  arm64:['b8c023a69d1e696903578a1078a4c9fa03dad8306baef589a7c1c6db43d1c6d0',
    '38a6204d588858e9b1d563b0b062f0c345c52781cf19262bc3fbdc9e47062896'],
  x64:['b0fd00e8276010b034fe5ee874f8fbdaf85ac780bed02a361706a9ff27a6bf3f',
    '4f0a38d626e5d809eb352ce32a3945c83c5ed877bd03247cf87c4cdb0c88601b']
};
const allPins={
  arm64:['7ccb7b5cd8cc0313abd2548c8edf3bd50208b1e33fe254d13d556a3248bd2d9a',
    '4e3e5f349437a224f0fe4582c90bb84eb7a32d92f23b9195f84636047f4146a9'],
  x64:['0fa79b340c1dda07fbb12b3ea69504925075cac504435036fef4795f54fc0687',
    'a9f3d79e23bb89e7e14bc9fa093cd80d9e9beb3a9629d508d0f7751ad9175b1b']
};
for(const filter of [false,true,'all']){
  const all=filter==='all';
  const op=all?'all':filter?'filter':'map',compile=native[op],model=all?require('./form-ir').pairInput3:filter?ir.filter8:ir;
  const {programs,rows}=require('./form-pair-'+op+'8-cases');
  const max=all?503:filter?536:512;
  test('Darwin pair '+op+' closed target and identity',()=>{
    for(const arch of ['x64','arm64']){
      const target='darwin-'+arch;
      for(const s of programs){
        const wire=model.lower(s),code=compile(s,wire,target);
        assert.equal(require('node:crypto').createHash('sha256').update(code).digest('hex'),all?allPins[arch][programs.indexOf(s)]:pins[arch][+filter]);
        assert.throws(()=>compile(s,wire,'linux-x64'));
        assert.throws(()=>compile(s,wire+' ',target));
        assert.throws(()=>compile(programs.find(x=>x!==s),wire,target));
        assert.throws(()=>native[filter?'map':'filter'](s,wire,target));
      }
    }
  });

  if(all)test('Darwin pair all short circuit, eager receiver, fuel and identity',()=>{
    const [source,renamed]=programs;
    const codec=input.variable(source),wire=model.lower(source);
    const evaluate=xs=>model.prepare(source,wire,codec.pack(...xs));
    for(const [xs,expected] of [
      [[],{value:true,spent:6}],
      [[false,0,true,0],{value:false,spent:112}],
      [[true,0,false,0],{fault:'Division',spent:117}],
      [[true,43,true,0],{value:false,spent:117}],
      [[false,0,true,-1],{value:false,spent:114}],
      [[true,42,true,0],{fault:'Division',spent:126}]
    ]){
      const run=evaluate(xs);
      assert.deepEqual(run(expected.spent),expected);
      assert.deepEqual(run(expected.spent-1),{fault:'Limit',spent:expected.spent-1});
    }
    for(const arch of ['arm64','x64']){
      const t='darwin-'+arch;
      for(const s of [source.replace('div(42','div(41'),source.replace('else{false}','else{true}'),
        require('./form-pair-variable-cases')[0].programs[0]]){
        const other=model.lower(s);
        assert.throws(()=>compile(s,other,t));
      }
    }
    const other=Buffer.from(input.variable(renamed).pack(true,0));
    assert.throws(()=>host(source,other));
    assert.throws(()=>codec.unpack(other));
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
      if(all){
        // Cross-assemble the other slice on this same runner, never launch it.
        const other=arch==='arm64'?'x64':'arm64',slice='darwin-'+other;
        fs.writeFileSync(file('cross.s'),native.envelope(s,wire,slice,'all'));
        fs.writeFileSync(file('cross-ref.s'),assembly(s,other,'all'));
        for(const stem of ['cross','cross-ref']){
          execFileSync('/usr/bin/xcrun',['clang','-arch',other==='x64'?'x86_64':'arm64',
            '-c',stem+'.s','-o',stem+'.o'],{cwd:tmp,timeout:30000});
        }
        assert.deepEqual(read('cross.o'),read('cross-ref.o'));
        verify(read('cross.o'),other,compile(s,wire,slice));
      }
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
      const codec=(all?input.variable:filter?input.filter8:input.map8)(s);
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
          const expected=(all?record(xs,fuel,true):filter?filterRecord(xs,fuel):mapRecord(xs,fuel,true)).out.subarray(0,88);
          for(let high=0;high<2;high++){
            assert.deepEqual(out.subarray(at,at+88),expected);
            at+=88;records++;
          }
        }
      }
      assert.equal(out.length,at);
    }
    assert.equal(records,all?54648:filter?51744:35020);
    console.log({arch,op,records,images:programs.length});
  });
}
