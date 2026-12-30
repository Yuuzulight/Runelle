'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname,'../..');
const cli = path.join(root,'cli.js');

function session(t) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'Runelle CLI format ')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3}));
  function invoke(args,status=0,entry=cli) {
    const p = spawnSync(process.execPath,[
      '--permission','--allow-fs-read='+root,'--allow-fs-read='+cwd,entry,...args
    ],{cwd,timeout:10000});
    if (p.error) throw p.error;
    assert.equal(p.status,status,p.stdout.toString()+p.stderr.toString());
    if (status && !args.includes('--format=json')) {
      assert.equal(p.stdout.length,0);
      return p.stderr.toString();
    }
    assert.equal(p.stderr.length,0);
    return p.stdout;
  }
  function json(args,status=0,entry=cli) {
    const text = invoke(['--format=json','format',...args],status,entry).toString();
    assert.equal(text.split('\n').length,2);
    const doc = JSON.parse(text);
    assert.equal(doc.command,'format');
    assert.equal(doc.schemaVersion,'1.0');
    assert.equal(doc.exitCode,status);
    assert.equal(doc.ok,!status);
    return doc;
  }
  return {cwd,invoke,json};
}

test('format delegates to the standalone command and preserves raw bytes',t=>{
  const {cwd,invoke,json} = session(t);
  const file = 'spoken spell.runelle', library = 'words library.runelle';
  const source = 'system strings\r\naccess  words.cast\r\nart say(mana:Int)->String{\r\n'+
    'return  "☽🌙 // \\u{2713} ${mana}"\r\n}\r\nreturn invoke say(invoke cast(7))';
  const words = 'domain words\nexport art cast(mana:Int)->Int{return mana}\n';
  fs.writeFileSync(path.join(cwd,file),source);
  fs.writeFileSync(path.join(cwd,library),words);
  const args = [file,library];
  for(const flags of [[],['--library']]){
    const request = [...flags,...args];
    const reference = invoke(request,0,__dirname);
    assert.deepEqual(invoke(['format',...request]),reference);
    assert.deepEqual(invoke(['format','--format','text',...request]),reference);
    assert.equal(json(request).result,reference.toString());
    assert.equal(invoke(['format','--check',...request],1),'NeedsFormatting\n');
    const failed = json(['--check',...request],1);
    assert.equal(failed.diagnostic.code,'NeedsFormatting');
    assert(!('result' in failed));
    fs.writeFileSync(path.join(cwd,flags.length?'pretty lib.runelle':'pretty.runelle'),reference);
  }
  const pretty = ['pretty.runelle','pretty lib.runelle'];
  for(const flags of [[],['--library']]){
    assert.equal(invoke(['format','--check',...flags,...pretty]).length,0);
    assert.equal(json(['--check',...flags,...pretty]).result,'OK');
  }
  assert.deepEqual(invoke(['run-modules',...pretty]),invoke(['run-modules',...args]));
  assert.deepEqual(fs.readFileSync(path.join(cwd,file)),Buffer.from(source));
  assert.deepEqual(fs.readFileSync(path.join(cwd,library)),Buffer.from(words));
});

test('format checks arguments, dependencies and malformed input before emitting source',t=>{
  const {cwd,invoke,json} = session(t);
  const file = 'unformatted source.runelle';
  fs.writeFileSync(path.join(cwd,file),'system return  1');
  for (const args of [[],['--write','--check',file],['--write','--write',file],['--help',file],['--check','--check',file],['--library',file]]){
    const d = json(args,1).diagnostic;
    assert.equal(d.code,'Usage');
    assert.match(d.message,/node cli\.js format /);
  }
  assert.equal(fs.readFileSync(path.join(cwd,file),'utf8'),'system return  1');
  for(const [input,code] of [['system return 1 // note','Syntax'],[Buffer.from([0xed,0xa0,0x80]),'InvalidUtf8'],
    ['program return 1'.padEnd(8193),'Source'],['system access words.cast return cast(1)','MissingModule']]){
    fs.writeFileSync(path.join(cwd,file),input);
    for(const flags of [[],['--check']]){
      invoke(['format',...flags,file],1);
      const doc = json([...flags,file],1);
      assert.equal(doc.diagnostic.code,code);
      assert(!('result' in doc));
    }
    assert.deepEqual(fs.readFileSync(path.join(cwd,file)),Buffer.from(input));
  }
  assert.deepEqual(fs.readdirSync(cwd),[file]);
});

test('help reports checkout scope and a missing tool leaves the interpreter usable',t=>{
  const {cwd,invoke,json} = session(t);
  const help = json(['--help']).result;
  assert(!help.readOnly && help.entryPresent);
  assert.match(invoke(['format','--help']).toString(),/--library/);
  const prefix = path.join(cwd,'partial install');
  fs.mkdirSync(path.join(prefix,'runelle'),{recursive:true});
  for(const name of ['cli.js','runelle/check.js','runelle/index.js','runelle/pure.js',
    'runelle/strings.js','runelle/modules.js','sum.runelle'])
    fs.copyFileSync(path.join(root,name),path.join(prefix,name));
  const installed = path.join(prefix,'cli.js'), input = path.join(prefix,'sum.runelle');
  assert.equal(json(['--help'],0,installed).result.entryPresent,false);
  assert.equal(json([input],1,installed).diagnostic.code,'UnsupportedProfile');
  assert.equal(invoke(['inspect',input],0,installed).toString(),'OK\n');
  assert.equal(invoke(['invoke',input],0,installed).toString(),'10\n');
});
