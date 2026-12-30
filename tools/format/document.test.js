'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { encodeMessage, createMessageParser, MAX_DOCUMENTS } = require('../lsp');

const root = path.resolve(__dirname,'../..');
const cli = path.join(root,'cli.js');
const uri = 'untitled:spell';
const message = (method,params,id)=>({jsonrpc:'2.0',method,params,id});
const open = (text,version=1,target=uri)=>message('textDocument/didOpen',{
  textDocument:{uri:target,text,version,languageId:'runelle'}
});
const change = (text,version,target=uri)=>message('textDocument/didChange',{
  textDocument:{uri:target,version},contentChanges:[{text}]
});
const request = (id,version,target=uri)=>message('textDocument/formatting',{
  textDocument:{uri:target,version},options:{tabSize:2,insertSpaces:true}
},id);
const close = target=>message('textDocument/didClose',{textDocument:{uri:target}});

function exchange(messages,documentFormatting=true,command=[cli,'lsp'],cwd=root,readRoot=root) {
  const packets = [
    message('initialize',{capabilities:{},initializationOptions:{documentFormatting}},0),
    message('initialized',{}),...messages,message('shutdown',null,'done'),message('exit'),
  ];
  const p = spawnSync(process.execPath,['--permission','--allow-fs-read='+readRoot,...command],{
    input:Buffer.concat(packets.map(encodeMessage)),cwd,timeout:15000,
  });
  assert.ifError(p.error);
  assert.equal(p.status,0,p.stderr.toString());
  assert.equal(p.stderr.length,0);
  const diagnostics = [], replies = new Map();
  createMessageParser(msg=>{
    if (msg.method) {
      assert.equal(msg.method,'textDocument/publishDiagnostics');
      diagnostics.push(msg.params);
    } else {
      assert(!replies.has(msg.id));
      replies.set(msg.id,msg);
    }
  },err=>{throw err;}).feed(p.stdout);
  assert.equal(replies.get('done').result,null);
  assert.equal(replies.size,2+messages.filter(m=>m.id !== undefined).length);
  return {diagnostics,replies,result:id=>replies.get(id).result};
}

test('formatting stays unavailable without explicit boolean opt-in',()=>{
  for (const value of [false,'true',null]) {
    const {result,replies} = exchange([open('program return  1'),request(1)],value);
    assert(!('documentFormattingProvider' in result(0).capabilities));
    assert.equal(replies.get(1).error.code,-32601);
  }
});

test('stdio edits match CLI bytes for unsaved spells and leave disk and diagnostics alone',t=>{
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'buffer with spaces ')));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3}));
  const file = path.join(cwd,'spell file.runelle'), target = pathToFileURL(file).href;
  const disk = 'system\r\nreturn 99';
  fs.writeFileSync(file,disk);
  const sources = [
    'system\r\nart step(x:Int,i:Int)->Int\ngeis lt(\r\ni,9\n)\n{return add(x,i)}\r\nreturn repeat(3,0,step)\r\n',
    'system strings\r\nreturn   "🌙  //  #  \\u{41}"',
    'program return    div(1,0)',
    fs.readFileSync(path.join(root,'examples/system/greet.runelle'),'utf8').replace('max = 64B','max=64B'),
  ];
  for(const source of sources) {
    const input = path.join(cwd,'reference.runelle');
    fs.writeFileSync(input,source);
    const p = spawnSync(process.execPath,[cli,'format',input],{cwd,timeout:10000});
    assert.equal(p.status,0,p.stderr.toString());
    const expected = p.stdout.toString();
    assert.notEqual(expected,source);
    const {diagnostics,result} = exchange([open(source,7,target),request(1,undefined,target),
      request(2,7,target),change(expected,8,target),request(3,8,target)],true,[cli,'lsp'],cwd);
    assert.equal(result(0).capabilities.documentFormattingProvider,true);
    const lines = source.split('\n');
    assert.deepEqual(result(1),[{range:{start:{line:0,character:0},
      end:{line:lines.length-1,character:lines.at(-1).length}},newText:expected}]);
    assert.deepEqual(result(2),result(1));
    assert.deepEqual(result(3),[]);
    assert.deepEqual(diagnostics,[{uri:target,diagnostics:[]},{uri:target,diagnostics:[]}]);
    assert.equal(fs.readFileSync(file,'utf8'),disk);
    assert.equal(fs.readFileSync(input,'utf8'),source);
    assert.equal(fs.readdirSync(cwd).length,2);
  }
});

test('versions reject stale, unknown, partial, closed and evicted buffers',()=>{
  const partial = change('program return   8',5);
  partial.params.contentChanges[0].range = {start:{line:0,character:0},end:{line:0,character:1}};
  const {result} = exchange([
    request(1),open('program return   2',2),request(2,1),request(3,3),
    change('program return  1',1),change('program return  4',2),request(4,2),
    partial,request(5),change('program return   4',4),request(6,4),
    change('program return   6',6),request(7),change('program return   7',null),request(8),
    close(uri),change('program return  9',9),request(9),
    open('program return   0',0),request(10,0),
    ...Array.from({length:MAX_DOCUMENTS},(_,i)=>open('program return 1',1,'untitled:'+i)),
    request(11),open('program return  1',null),request(12),
  ]);
  for (const id of [1,2,3,5,6,8,9,11,12]) assert.deepEqual(result(id),[]);
  for (const [id,value] of [[4,2],[7,6],[10,0]])
    assert.equal(result(id)[0].newText,'program return '+value);
});

test('malformed buffers retain checked diagnostics and offer no edits',()=>{
  const bad = ['system return  1 // note','program return add(true,2)','system strings return "unfinished',
    'system strings return  "\ud800"','program return 1'.padEnd(8193),'program return add(1,2)'.padEnd(8192,'\n')];
  const sync = bad.map((text,i)=>i?change(text,i+1):open(text));
  const baseline = exchange(sync,false);
  const {diagnostics,result} = exchange(sync.flatMap((m,i)=>[m,request(i+1)]));
  assert.deepEqual(diagnostics,baseline.diagnostics);
  assert.equal(diagnostics[0].diagnostics[0].code,'Syntax');
  for(let i=1;i<=bad.length;i++) assert.deepEqual(result(i),[]);
});

test('standalone server uses only current open consumers and dependencies',()=>{
  const lib = 'file:///spells/math.runelle', entry = 'file:///spells/main.runelle';
  const domain = 'domain math\r\nexport art cast(x:Int)->Int{return x}';
  const source = 'system access math.cast return   invoke cast(7)';
  const {result} = exchange([open(domain,1,lib),request(1,1,lib),
    open(source,1,entry),request(2,1,lib),request(3,1,entry),
    change(domain+' // note',2,lib),request(4,1,entry),request(5,2,lib),
    change(domain,null,lib),request(6,1,entry),change(domain,3,lib),request(7,1,entry),
    close(lib),request(8,1,entry)],true,[path.join(root,'tools/lsp/bin.js')]);
  for(const id of [1,4,5,6,8]) assert.deepEqual(result(id),[]);
  assert.equal(result(2)[0].newText,'domain math\r\nexport art cast(x: Int) -> Int { return x }');
  assert.equal(result(3)[0].newText,'system access math.cast return invoke cast(7)');
  assert.deepEqual(result(7),result(3));
});

test('an installation without the formatter still diagnoses and advertises no edits',t=>{
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'partial LSP ')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  // Copy only the already loaded server dependencies, without the
  // optional formatter. The child cannot read the original checkout.
  const bin = path.join(root,'tools/lsp/bin.js');
  for (const file of [bin,...Object.keys(require.cache)]) {
    const rel = path.relative(root,file);
    if (!/^(tools|runelle)[\\/]/.test(rel) || file.startsWith(__dirname+path.sep)) continue;
    const target = path.join(dir,rel);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.copyFileSync(file,target);
  }
  const {result,replies,diagnostics} = exchange([open('program return add(true,2)'),request(1)],
    true,[path.join(dir,'tools/lsp/bin.js')],dir,dir);
  assert(!('documentFormattingProvider' in result(0).capabilities));
  assert.equal(replies.get(1).error.code,-32601);
  assert.equal(diagnostics[0].diagnostics[0].code,'Type');
});
