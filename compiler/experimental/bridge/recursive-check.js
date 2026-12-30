'use strict';

// Private whole-source test. All executable destinations and inputs are
// fixed here. No file, program, or host callback comes from the command line.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');
const hash = b => require('node:crypto').createHash('sha256').update(b).digest('hex');
const {decode} = require('./hosted');
const stack = require('./stack-check');

const descent = Buffer.from(`system
art dive()->Int{
 if eq(get(2),2){sub(-2147483648,1)}else{}
 if get(0){
  put(0,sub(get(0),1))
  put(1,add(1,dive()))
 }else{
  if eq(get(2),1){add(2147483647,1)}else{}
 }
 return get(1)
}
art main()->Int{
 put(2,read())
 put(0,add(256,add(read(),read())))
 dive()
 write(band(get(1),255))
 write(shr(get(1),8))
 if eq(get(0),0){}else{abort(2)}
 return 0
}
`);

function prepare(inputs,compilerBytes) {
  assert.equal(hash(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const bootstrap=decode(compilerBytes,true);
  const source=fs.readFileSync(join(__dirname,'recursive.runelle'));
  assert.equal(hash(source),'7de27b8d7151362ca1dbe932d39f7c756daa6c39fc03ecfccdad75261fc4669a');
  const historical=inputs['compiler.runelle'];
  const targets = {
    recursive:source, stage2:historical,
    parse:inputs['parse.runelle'], root:inputs['root.runelle'], descent
  };
  // Addressable cell count, scratch peak, call depth and pending operands
  // from the independently decoded historical bootstrap on these sources.
  const bounds = {
    recursive:[22041,16,16,5], stage2:[33470,20,19,5],
    parse:[20866,14,15,5], root:[20507,15,16,5]
  };
  const images={};
  for (const [name,input] of Object.entries(targets)) {
    const u={}, compiled=bootstrap(input,false,u);
    assert.equal(compiled.status,0);
    if (name!=='descent') assert.deepEqual([u.cells,u.cellSeven,u.calls,u.operands],bounds[name]);
    const bytes=images[name]=compiled.bytes;
    stack.checkAssembly(input,bytes,name==='stage2'?'compiler':name);
    decode(bytes,true);
  }
  assert.deepEqual(images.stage2,compilerBytes);
  const pass=decode(images.recursive,true);
  for (const [name,input] of Object.entries(targets)) {
    const u={};
    assert.deepEqual(pass(input,false,u),{status:0,bytes:images[name]});
    assert(u.cells<=33470 && u.cellSeven<=20 && u.calls<=512 && u.operands<=4096);
  }
  const main = body => 'system art main()->Int{'+body+'}';
  const chain = n => 'system '+Array.from({length:n-1},(_,i)=>
    'art z'+String.fromCharCode(97+Math.floor(i/26),97+i%26)+'()->Int{return 0}').join('')+'art main()->Int{return 1}';
  const nest = n => main('if 0{}else{'.repeat(n)+'1'+'}'.repeat(n)+'return 0');
  const scratch = n => main('return '+'get('.repeat(n)+'0'+')'.repeat(n));
  const tree = n => n===1 ? '0' : 'add('+tree(n>>1)+','+tree(n>>1)+')';
  const valid = [chain(54),chain(55),nest(8),nest(9),scratch(19),scratch(20),main('return '+tree(16)),
    'system art first()->Int{return first()} art main()->Int{return 1}',
    'system art z()->Int{if 0{z()}else{}return 1}art main()->Int{return z()}'];
  const cases=valid.map(text=>{
    const input=Buffer.from(text), expected=bootstrap(input);
    assert.equal(expected.status,0);
    stack.checkAssembly(input,expected.bytes,'boundary');
    assert.deepEqual(pass(input),expected);
    return {input,...expected};
  });
  const excess=Buffer.from(historical.toString().replace('sub(ch(),96)','mul(ch(),96)'));
  assert.equal(excess.length,15986);
  assert.equal(bootstrap(excess).bytes.length,29375);
  const prefix='system art a()->Int{', suffix='}art main()->Int{return a()}';
  const rejects=[excess,Buffer.concat([historical,Buffer.of(32)]),chain(56),nest(10),scratch(21),
    main('return get('+tree(16)+')'),main('return main()'),main('return unknown()'),
    prefix+'return a(1)'+suffix,prefix+'return main()'+suffix,prefix+'return a('+suffix,
    prefix+'return eq(0,a())'+suffix,prefix+'return a()',
    prefix+'return b()}art b()->Int{return a()'+suffix,
    prefix+'return 1}art a()->Int{return a()'+suffix,
    prefix.replace('a()','a(x:Int)')+'return a()'+suffix,
    prefix.replace('a()','get()')+'return 0'+suffix,
    prefix.replace('Int','Bool')+'return a()'+suffix,
    main('return 2147483648'),main('return -2147483649'),main('return 1')+'!',
    'system limit 1 art main()->Int{return 0}'];
  for (const bad of rejects) {
    const input=Buffer.from(bad), expected={status:2,bytes:Buffer.alloc(0)};
    assert.deepEqual(pass(input),expected);
    cases.push({input,...expected});
  }

  function verify(dir,fixtures,rejected,invalid) {
    const env={PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:dir};
    const read = name => fs.readFileSync(join(dir,name));
    for (const stage of ['stage2','stage3']) assert.deepEqual(read('recursive.'+stage),images.recursive);
    stack.linked(dir,images.recursive,'recursive');
    function run(file,input,bytes,status=0) {
      const p=spawnSync(join(dir,file),[],{input,cwd:dir,env,timeout:5000,maxBuffer:65536});
      if (p.error) throw p.error;
      assert.equal(p.status,status,file);
      assert.equal(p.stderr.length,0);
      assert.deepEqual(p.stdout,bytes);
      return p.stdout;
    }
    const linked={};
    function rebuild(generation,name,actual) {
      // The comparison covers every byte, including all relative targets.
      assert.deepEqual(actual,images[name]);
      const cwd=join(dir,generation);
      fs.mkdirSync(cwd,{recursive:true});
      fs.writeFileSync(join(cwd,'code.bin'),actual);
      const p=spawnSync('cc',['../runtime.o','../entry.o','../blob.s','-Wl,-z,noexecstack','-o',name],
        {cwd,env,timeout:5000});
      if (p.error) throw p.error;
      assert.equal(p.status,0);
      stack.linked(cwd,actual,name);
      const exe=generation+'/'+name;
      linked[exe]=read(exe);
      if (name!=='descent') assert.deepEqual(linked[exe],read(name));
      return exe;
    }
    const second=rebuild('second','recursive',run('recursive',source,images.recursive));
    const third=rebuild('third','recursive',run(second,source,images.recursive));
    for (const [name,input] of Object.entries(targets)) {
      if (name==='recursive') continue;
      rebuild('third',name,run(third,input,images[name]));
    }
    run('third/stage2',historical,compilerBytes);
    for (const row of cases) run(third,row.input,row.bytes,row.status);

    // The outer call owns frame one. Each recursive call retains both
    // the put index and the left operand across the guarded call.
    const model=decode(images.descent,true);
    for (const [mode,n,status] of [[0,510,0],[0,511,0],[0,512,5],[1,511,3],[1,512,5],[2,512,3]]) {
      const input=Buffer.of(mode,Math.min(n-256,255),Math.max(n-511,0));
      const bytes=status ? Buffer.alloc(0) : Buffer.of(n&255,n>>8), u={};
      if (status) assert.throws(()=>model(input,false,u),status===5 ? /bootstrap depth/ : /bootstrap overflow/);
      else assert.deepEqual(model(input,false,u),{status,bytes});
      assert.equal(u.calls,mode===2 ? 1 : Math.min(512,n+1));
      assert.equal(u.operands,mode===2 ? 3 : Math.min(1024,2*n+1));
      run('third/descent',input,bytes,status);
    }
    const objects=[];
    for (const [text,,,object,prefix] of fixtures) {
      const tree=run('third/parse',Buffer.from(text),prefix);
      objects.push(run('third/root',tree,object));
    }
    for (const text of rejected) run('third/parse',Buffer.from(text),Buffer.alloc(0),2);
    for (const prefix of invalid) run('third/root',prefix,Buffer.alloc(0),2);
    console.log('Recursive native fixed point, historical compiler, parse and root reproduced,',
      valid.length,'boundary matches,',rejects.length,'refusals, 6 depth/order cases,',
      fixtures.length,'objects and',rejected.length+invalid.length,'rejections replayed');
    return {linked,objects};
  }
  return {source,verify};
}
module.exports={prepare};
