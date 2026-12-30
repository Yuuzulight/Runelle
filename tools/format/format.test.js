'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { check } = require('../../runelle/check');
const { parse, run } = require('../../runelle/pure');
const { tokenizePure } = require('../../runelle/strings');
const { verify } = require('../../runelle/verify');
const { format } = require('./index');

const root = path.resolve(__dirname,'../..');
const read = name => fs.readFileSync(path.join(root,name),'utf8');
const example = name => read('examples/system/'+name+'.runelle');

test('classic and themed sources get consistent layout without moving lines',()=>{
  const original = '  system  \r\nart kindle( x:Int )->Int\r\n geis lt(x, 9)\r\n{\r\n'+
    '\treturn if lt(x,8){invoke add(x,1)}else{ -1 }  \r\n}\r\n return invoke kindle(3)';
  const expected = 'system\r\nart kindle(x: Int) -> Int\r\n  geis lt(x, 9)\r\n{\r\n'+
    '  return if lt(x, 8) { invoke add(x, 1) } else { -1 }\r\n}\r\nreturn invoke kindle(3)';
  assert.equal(format(original),expected);
  assert.equal(format(expected),expected);
  assert.equal(run(expected),4);
  const classic = original.replace('system','program').replace('art ','fn ')
    .replace('geis','requires').replaceAll('invoke ','');
  assert.deepEqual(parse(format(classic)),parse(classic));
  assert.equal(run(format(classic)),4);
  assert.equal(format('program return add(\n1,\n-2\n)\n'),'program return add(\n  1,\n  -2\n)\n');
  for (const source of [example('geis-invoke'),read('contract.runelle')])
    assert.deepEqual(verify(format(source)),verify(source));
});

test('exact raw strings, interpolation, escapes and comment-like text survive',()=>{
  const raw = '"  //  /* */  { }  \\" \\\\ \\n \\u{000041} \\$ '+'${mana} 🌙  "';
  const source = 'system strings\n rune mana:Int=7;\n   return   '+raw+'   \n';
  const output = format(source);
  assert.equal(output,'system strings\nrune mana: Int = 7;\nreturn '+raw+'\n');
  assert.deepEqual(tokenizePure(output),tokenizePure(source));
  assert.equal(run(output),run(source));
  assert.equal(format(output),output);
});

test('entries and host plans preserve checked structure and values',()=>{
  const sources = ['sum.runelle','span.runelle','records.runelle','scan.runelle','token.runelle',
    'examples/strings/label.runelle','examples/strings/report.runelle'].map(read);
  sources.push(...['choose','earliest','hero','strongest','ward','weave','geis-invoke'].map(example));
  sources.push('system form Incantation(tier:Int,mana:Int,duration:Int) '+
    'art cast(spell:Incantation)->Int{return mul(spell.tier,10)} '+
    'return invoke cast(generate Incantation(25,100,50))');
  for (const source of sources) {
    const output = format(source);
    assert.deepEqual(parse(output),parse(source));
    assert.equal(format(output),output);
    const input = parse(source).hasInput ? Buffer.from('abc123') : undefined;
    assert.equal(run(output,input),run(source,input));
  }
  for(const source of [read('example.runelle'),example('greet'),
    example('greet').replace('input:', 'authority input:')]) {
    const messy = source.replaceAll('  ','\t').replace('max = 64B','max=64B');
    const output = format(messy);
    assert.deepEqual(check(output),check(source));
    assert.equal(format(output),output);
  }
});

test('format each selected library only with the complete checked graph',()=>{
  for(const [name,libs] of [
    ['main',[example('math')]],
    ['digits',['ascii','bounds'].map(n=>read('stdlib/'+n+'.runelle'))],
    ['decimal',['signed','decimal','scalar','bounds','ascii'].map(n=>read('stdlib/'+n+'.runelle'))]
  ]){
    const source = example(name);
    const output = format(source,libs);
    const input = parse(source,libs).hasInput ? Buffer.from('123') : undefined;
    assert.equal(format(output,libs),output);
    const pretty = libs.map((s,i)=>{
      const rest = libs.filter((_,j)=>i!==j);
      const result = format(source,[s,...rest],true);
      assert.equal(format(source,[result,...rest],true),result);
      return result;
    });
    assert.deepEqual(parse(output,pretty),parse(source,libs));
    assert.equal(run(output,input,pretty),run(source,input,libs));
  }
  assert.throws(()=>format(example('main')),e=>e.detail.code==='MissingModule');
});

function fixture(t) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'Runelle format ')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  function cli(args,status=0,tool=__dirname) {
    const p = spawnSync(process.execPath,['--permission','--allow-fs-read='+root,
      '--allow-fs-read='+cwd,tool,...args],{cwd,encoding:'utf8',timeout:10000});
    if (p.error) throw p.error;
    assert.equal(p.status,status,p.stderr+p.stdout);
    if(status) assert.equal(p.stdout,'');
    else assert.equal(p.stderr,'');
    return status ? p.stderr : p.stdout;
  }
  return {cwd,cli};
}

test('real CLI supports read-only stdout and check mode, with linked entry and domain',t=>{
  const {cwd,cli} = fixture(t);
  const file = 'spell source.runelle', lib = 'math.runelle';
  fs.writeFileSync(path.join(cwd,file),example('main'));
  fs.writeFileSync(path.join(cwd,lib),example('math'));
  assert.equal(cli(['--check',file,lib],1),'NeedsFormatting\n');
  const driver = path.join(root,'cli.js');
  const reference = cli(['run-modules',file,lib],0,driver);
  assert.equal(reference,'41\n');
  const output = cli([file,lib]), domain = cli(['--library',file,lib]);
  assert.match(domain,/domain math\nexport art twice\(x: Int\) -> Int/);
  assert.equal(fs.readFileSync(path.join(cwd,file),'utf8'),example('main'));
  assert.equal(fs.readFileSync(path.join(cwd,lib),'utf8'),example('math'));
  fs.writeFileSync(path.join(cwd,file),output);
  fs.writeFileSync(path.join(cwd,lib),domain);
  assert.equal(cli(['--check',file,lib]),'');
  assert.equal(cli(['--check','--library',file,lib]),'');
  assert.equal(cli(['check-modules',file,lib],0,driver),'OK\n');
  assert.equal(cli(['run-modules',file,lib],0,driver),reference);
});

test('invalid input never produces a rewrite', t=>{
  const {cwd,cli} = fixture(t);
  const file = path.join(cwd,'source.runelle');
  for(const bad of ['program return 2 // note','system /* note */ return 2',
    'program strings return "unfinished','system return add(true,1)','system return invoke unknown()',
    'program return 1\n'.padEnd(8193),'program return add(1,2)'.padEnd(8192,'\n'),
    Buffer.from([255]),Buffer.alloc(32769)]) {
    fs.writeFileSync(file,bad);
    cli([file],2);
    assert.deepEqual(fs.readFileSync(file),Buffer.from(bad));
  }
  for(const args of [[],['--write','--check',file],['--write','--write',file],['--check','--check',file],['--library',file],
    ['.'],Array(18).fill(file)]) cli(args,2);
});

test('comments are rejected by the real grammars and formatter, including in a dependency',()=>{
  for(const marker of ['// note','/* note */','# note','-- note']){
    for(const source of ['program return 1','system return 1',read('example.runelle'),example('greet')]){
      const marked = source+'\n'+marker+'\n';
      const inspect = /^(program|system)/.test(source) ? parse : check;
      assert.throws(()=>inspect(marked),e=>e.detail?.code==='Syntax');
      assert.throws(()=>format(marked),e=>e.detail?.code==='Syntax');
    }
    const libs = [example('math')+'\n'+marker];
    assert.throws(()=>parse(example('main'),libs));
    for(const selected of [false,true])
      assert.throws(()=>format(example('main'),libs,selected));
  }
});

test('CLI retains UTF-8 literal bytes and mixed line endings in paths with spaces',t=>{
  const {cwd,cli} = fixture(t);
  const entry = 'incantation source.runelle', lib = 'spoken words.runelle';
  const raw = '"星🌙 //  /*  */ # -- \\" \\\\ \\u{0041} \\$ '+'${mana}"';
  const source = 'system strings\r\naccess  words.cast\nart say(mana:Int)->String{\r\n'+
    'return   '+raw+'  \n}\nreturn  invoke say(invoke cast(7))\r\n';
  const domain = 'domain words\r\nexport art cast(mana:Int)->Int{\r\nreturn mana\n}';
  const file = name=>path.join(cwd,name);
  fs.writeFileSync(file(entry),source);
  fs.writeFileSync(file(lib),domain);
  const pretty = cli([entry,lib]), prettyLib = cli(['--library',entry,lib]);
  assert.deepEqual(Buffer.from(pretty),Buffer.from(
    'system strings\r\naccess words.cast\nart say(mana: Int) -> String {\r\n'+
    '  return '+raw+'\n}\nreturn invoke say(invoke cast(7))\r\n'));
  assert.equal(prettyLib,'domain words\r\nexport art cast(mana: Int) -> Int {\r\n  return mana\n}');
  assert.equal(run(pretty,undefined,[prettyLib]),run(source,undefined,[domain]));
  assert.deepEqual(fs.readFileSync(file(lib)),Buffer.from(domain));
  assert.deepEqual(fs.readFileSync(file(entry)),Buffer.from(source));
  fs.writeFileSync(file('formatted library.runelle'),prettyLib);
  assert.equal(cli(['--check','--library',entry,'formatted library.runelle']),'');
  for(const bad of [Buffer.from([0xc0,0xaf]),Buffer.from([0xed,0xa0,0x80]),Buffer.from([0xf0,0x9f])]){
    fs.writeFileSync(file(lib),bad);
    assert.equal(cli(['--library',entry,lib],2),'InvalidUtf8\n');
    assert.deepEqual(fs.readFileSync(file(lib)),bad);
  }
  fs.writeFileSync(file(lib),domain+'\n// trailing');
  cli(['--check',entry,lib],2);
  assert.equal(fs.readFileSync(file(entry),'utf8'),source);
});
