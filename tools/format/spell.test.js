'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parse, run } = require('../../runelle/pure');
const { tokenizePure } = require('../../runelle/strings');
const { format } = require('./index');

const golden = `system
form Spark(level: Int)
form Wand(core: Spark, charge: Int)
art step(w: Wand, i: Int) -> Wand
  geis invoke lt(
    i, 20
  )
{
  return generate Wand(
    w.core,
    add(w.charge, w.core.level)
  )
}
return repeat(
  3,
  generate Wand(generate Spark(2), 1),
  step
)
  .charge`;

function messy(source) {
  return source.replace(/^[ ]*(?=\S)/gm,'\t').replace(/[:,] /g,s=>s[0]).replaceAll('.', ' . ');
}

test('multiline geis, nested forms, repeat and projection have stable layout',()=>{
  for (const ending of ['','\n','\r\n']) {
    const expected = golden.replace('system\n','system\r\n') + ending;
    assert.equal(format(messy(expected)),expected);
    assert.equal(format(expected),expected);
    assert.equal(run(expected),7);
  }
});

test('generated spells retain exact checked tokens, trees, results and refusals',()=>{
  for (let i=0; i<48; i++) {
    const count = i%12, power = i-24;
    let expected = golden.replace('  3,','  '+count+',').replace('Spark(2)','Spark('+power+')');
    if (i%2) expected = expected.replaceAll('\n','\r\n');
    if (i%3) expected += '\n';
    const source = messy(expected);
    const output = format(source);
    assert.equal(output,expected);
    assert.deepEqual(tokenizePure(output),tokenizePure(source));
    assert.deepEqual(parse(output),parse(source));
    assert.equal(run(output),1+count*power);
    assert.equal(format(output),output);
    const invalid = [
      source.replace(/step(?=\r?\n)/,'missing'),
      source.replace('Spark('+power+')','Spark(true)'),
      source.replace('geis','requires'),
      source.replace('repeat(', 'repeat( /* note */ ')
    ][i%4];
    const fault = assertFault(()=>parse(invalid));
    assert.deepEqual(assertFault(()=>format(invalid)),fault);
  }
});

function assertFault(fn) {
  let detail;
  assert.throws(fn,error=>Boolean(detail=error.detail));
  return detail;
}

function session(t) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'spell format ')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3}));
  const root = path.resolve(__dirname,'../..');
  function invoke(args,status=0,standalone=false) {
    const tool = standalone ? [__dirname] : [path.join(root,'cli.js'),'format'];
    const p = spawnSync(process.execPath,['--permission','--allow-fs-read='+root,
      '--allow-fs-read='+cwd,'--allow-fs-write='+cwd,...tool,...args],{cwd,timeout:10000});
    if (p.error) throw p.error;
    assert.equal(p.status,status,p.stderr.toString()+p.stdout.toString());
    if (args.includes('--format=json')) {
      assert.equal(p.stderr.length,0);
      return JSON.parse(p.stdout);
    }
    assert.equal(p.stdout.length,0);
    if (!status) assert.equal(p.stderr.length,0);
    return p.stderr.toString();
  }
  return {cwd,invoke};
}

test('write is explicit, preserves literal bytes and skips unchanged files',t=>{
  const {cwd,invoke} = session(t);
  const name = 'spoken words.runelle', file = path.join(cwd,name);
  for (const expected of [golden, 'system strings\r\nreturn "星 //  /* */ # -- \\u{41}"\n']) {
    const source = '\t'+expected.replace('return ','return   ');
    fs.writeFileSync(file,source);
    assert.equal(invoke(['--check',name],1),'NeedsFormatting\n');
    assert.deepEqual(fs.readFileSync(file),Buffer.from(source));
    assert.equal(invoke(['--format=json','--write',name]).result,'OK');
    assert.deepEqual(fs.readFileSync(file),Buffer.from(expected));
    const info = fs.statSync(file);
    invoke(['--write',name],0,true);
    assert.equal(fs.statSync(file).ino,info.ino);
    invoke(['--check',name]);
  }
  assert.deepEqual(fs.readdirSync(cwd),[name]);
});

test('failed writes retain exact original bytes and parser diagnostics',t=>{
  const {cwd,invoke} = session(t);
  const name = 'spell.runelle', file = path.join(cwd,name);
  for (const bad of ['// note','/* note */','# note','-- note','invoke missing()']){
    const source = messy(golden)+'\r\n'+bad;
    const {code,line} = assertFault(()=>parse(source));
    fs.writeFileSync(file,source);
    const report = invoke(['--format=json','--write',name],1);
    assert.equal(report.diagnostic.code,code);
    assert.equal(report.diagnostic.line,line);
    assert(!('result' in report));
    assert.equal(invoke(['--write',name],1),code+' line '+line+'\n');
    assert.equal(invoke(['--write',name],2,true),code+' at line '+line+'\n');
    assert.deepEqual(fs.readFileSync(file),Buffer.from(source));
  }
  assert.deepEqual(fs.readdirSync(cwd),[name]);
});

test('only the selected library changes, and only with a valid graph',t=>{
  const {cwd,invoke} = session(t);
  const entry = path.join(cwd,'main.runelle'), lib = path.join(cwd,'words.runelle');
  const source = 'system access words.cast return   invoke cast(1)';
  const domain = 'domain words\r\nexport art cast(x:Int)->Int{return x}';
  fs.writeFileSync(entry,source);
  fs.writeFileSync(lib,domain);
  invoke(['--write','--library',entry,lib],0,true);
  assert.equal(fs.readFileSync(entry,'utf8'),source);
  assert.equal(fs.readFileSync(lib,'utf8'),'domain words\r\nexport art cast(x: Int) -> Int { return x }');
  fs.writeFileSync(lib,domain+' // invalid');
  invoke(['--write',entry,lib],1);
  assert.equal(fs.readFileSync(entry,'utf8'),source);
  assert.equal(fs.readFileSync(lib,'utf8'),domain+' // invalid');
});

test('write refuses linked files, malformed UTF-8 and oversized output',t=>{
  const {cwd,invoke} = session(t);
  const file = path.join(cwd,'input.runelle');
  for (const [bytes,code] of [
    [Buffer.from([0xc0,0xaf]),'InvalidUtf8'],
    [Buffer.from('program return add(1,2)'.padEnd(8192,'\n')),'FormattedSourceLimit']
  ]) {
    fs.writeFileSync(file,bytes);
    assert.equal(invoke(['--write',file],1),code+'\n');
    assert.deepEqual(fs.readFileSync(file),bytes);
  }
  const source = messy(golden);
  fs.writeFileSync(file,source);
  fs.linkSync(file,path.join(cwd,'alias.runelle'));
  assert.equal(invoke(['--write',file],1),'File\n');
  assert.equal(fs.readFileSync(file,'utf8'),source);
  assert.equal(fs.readdirSync(cwd).length,2);
});
