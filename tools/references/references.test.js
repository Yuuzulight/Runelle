'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {encodeMessage,createMessageParser} = require('../lsp/protocol');

const root = path.resolve(__dirname,'../..');
const entry = 'untitled:/book/spell';
const math = 'untitled:/book/math';
const other = 'untitled:/other/math';
const open = (uri,text)=>({method:'textDocument/didOpen',params:{
  textDocument:{uri,text,version:1,languageId:'runelle'},
}});
const change = (uri,text,version)=>({method:'textDocument/didChange',params:{
  textDocument:{uri,version},contentChanges:[{text}],
}});
const close = uri=>({method:'textDocument/didClose',params:{textDocument:{uri}}});
const refs = (id,uri,line,character,includeDeclaration=true,version=undefined)=>({
  id,method:'textDocument/references',params:{
    textDocument:{uri,version},position:{line,character},context:{includeDeclaration},
  },
});
const loc = (uri,line,character,width=4)=>({uri,range:{
  start:{line,character},end:{line,character:character+width},
}});

function session(steps,references=true,command=['tools/references'],renamePreview=false,semanticTokens=false) {
  const messages = [
    {id:'start',method:'initialize',params:{capabilities:{},initializationOptions:{references,renamePreview,semanticTokens}}},
    {method:'initialized',params:{}},...steps,
    {id:'stop',method:'shutdown'},{method:'exit'},
  ];
  const input = Buffer.concat(messages.map(m=>encodeMessage({jsonrpc:'2.0',...m})));
  const p = spawnSync(process.execPath,['--permission','--allow-fs-read=.',
    '--require','./tools/references/guard.js',...command],{input,cwd:root,timeout:10000});
  assert.ifError(p.error);
  assert.equal(p.status,0,p.stderr.toString());
  assert.equal(p.stderr.length,0);
  const diagnostics = [], replies = new Map();
  createMessageParser(m=>{
    if (m.method) {
      assert.equal(m.method,'textDocument/publishDiagnostics');
      diagnostics.push(m.params);
    } else {
      assert(!replies.has(m.id));
      replies.set(m.id,m);
    }
  },assert.fail).feed(p.stdout);
  assert.deepEqual([...replies.keys()],messages.filter(m=>m.id).map(m=>m.id));
  assert.equal(replies.get('stop').result,null);
  return {caps:replies.get('start').result.capabilities,replies,diagnostics,
    result:id=>{assert.equal(replies.get(id).error,undefined);return replies.get(id).result;}};
}

const domain = 'domain math\r\nexport art step(x:Int,i:Int)->Int {return add(x,i)}';
const spell = 'system\r\naccess math.step\r\nreturn add(invoke step(1,2),repeat(3,0,step))';
const uses = [loc(entry,1,12),loc(entry,2,18),loc(entry,2,39)];

test('the ordinary CLI and non-boolean options do not advertise references',()=>{
  for (const [opt,command] of [[false],['true'],[true,['cli.js','lsp']]]) {
    const s = session([refs(1,entry,0,0)],opt,command);
    assert.equal(s.caps.referencesProvider,undefined);
    assert.equal(s.replies.get(1).error.code,-32601);
  }
});

test('import, invoke and repeat resolve to the same checked sibling, never a namesake',()=>{
  const s = session([open(other,domain),open(entry,spell),open(math,domain),
    refs(1,entry,2,40),refs(2,math,1,12,false),refs(3,entry,2,19),refs(4,other,1,12),
    close(math),refs(5,entry,1,13),close(other),refs(6,entry,2,39)]);
  assert.equal(s.caps.referencesProvider,true);
  assert.deepEqual(s.result(1),[loc(math,1,11),...uses]);
  assert.deepEqual(s.result(2),uses);
  assert.deepEqual(s.result(3),s.result(1));
  assert.deepEqual(s.result(4),[]);
  assert.deepEqual(s.result(5),[loc(other,1,11),...uses]);
  assert.deepEqual(s.result(6),[]);
  assert.equal(s.diagnostics.at(-1).diagnostics[0].code,'MissingModule');
});

test('form, geis contract, art callback and shadowing parameter keep separate identities',()=>{
  const lines = [
    'system strings',
    'form Glow(n:Int)',
    'art geis(s:Glow,i:Int)->Glow geis lt(i,9) {return generate Glow(add(s.n,i))}',
    'art f(geis:Int)->Int {return geis}',
    'art hint()->String {return "🌙 geis Glow"}',
    'return repeat(2,generate Glow(1),geis).n',
  ];
  const at = (n,name,last=false)=>loc(entry,n,lines[n][last?'lastIndexOf':'indexOf'](name));
  const s = session([open(entry,lines.join('\r\n')),refs(1,entry,1,6),refs(2,entry,2,4),
    refs(3,entry,3,6),refs(4,entry,2,lines[2].lastIndexOf('geis')),
    refs(5,entry,4,lines[4].indexOf('geis'))]);
  assert.deepEqual(s.diagnostics,[{uri:entry,diagnostics:[]}]);
  assert.deepEqual(s.result(1),[at(1,'Glow'),at(2,'Glow'),loc(entry,2,24),at(2,'Glow',true),at(5,'Glow')]);
  assert.deepEqual(s.result(2),[at(2,'geis'),at(5,'geis')]);
  assert.deepEqual(s.result(3),[at(3,'geis'),at(3,'geis',true)]);
  assert.deepEqual(s.result(4),[]);
  assert.equal(s.result(5),null); // Quoted text has no identifier token.
});

test('invalid exports and ill-typed calls retain source diagnostics',()=>{
  const docs = [open(math,domain),open(entry,spell),
    change(math,domain.replace('export ',''),2),refs(1,entry,2,39),
    change(math,domain,3),change(entry,spell.replace('3,0','3,true'),2),refs(2,math,1,11),
    change(entry,spell,3),refs(3,entry,2,39)];
  const s = session(docs);
  const plain = session(docs.filter(m=>!m.id),false,['cli.js','lsp']);
  assert.deepEqual(s.diagnostics,plain.diagnostics);
  assert.deepEqual(s.diagnostics.flatMap(d=>d.diagnostics.map(x=>x.code)),['PrivateExport','Type']);
  assert.deepEqual(s.result(1),[]);
  assert.deepEqual(s.result(2),[]);
  assert.deepEqual(s.result(3),[loc(math,1,11),...uses]);
});

test('stale, partial, unversioned, closed and over-budget snapshots cannot leak old targets',()=>{
  const partial = change(math,domain,4);
  partial.params.contentChanges[0].range = {start:{line:0,character:0},end:{line:0,character:1}};
  const s = session([open(math,domain),open(entry,spell),change(entry,spell,2),
    change(entry,'system return true',1),refs(1,entry,2,39,true,1),refs(2,entry,2,39,true,2),
    partial,refs(3,entry,2,39),change(math,domain,3),refs(4,entry,2,39),
    change(math,domain,5),refs(5,entry,2,39),change(math,domain,null),refs(6,entry,2,39),
    change(math,domain,6),close(entry),refs(7,entry,2,39),open(entry,spell),
    refs(8,entry,-1,0),open(other,'program return 0'.padEnd(8193)),refs(9,math,1,11)]);
  for (const id of [1,3,4,6,7,8,9]) assert.equal(s.result(id),null);
  assert.deepEqual(s.result(2),[loc(math,1,11),...uses]);
  assert.deepEqual(s.result(5),s.result(2));
});

test('candidate budget rejects an oversized set and recovers after close',()=>{
  const docs = Array.from({length:43},(_,i)=>open('untitled:/book/'+i,spell));
  const s = session([open(math,domain),...docs,refs(1,math,1,11),
    close('untitled:/book/42'),refs(2,math,1,11)]);
  assert.equal(s.result(1),null);
  assert.equal(s.result(2).length,127);
  assert.deepEqual(s.result(2)[0],loc(math,1,11));
  assert.deepEqual(s.result(2).at(-1),loc('untitled:/book/41',2,39));
});

test('a bind reference uses its own checked declaration without executing a host job',()=>{
  const job = [
    'job greet(input: Host.Read<Text>) -> Result<Owned<PrivateText>, Fault>',
    'limit { elapsed = 2s, live = 64B, calls = 1, tokens = 0 } {',
    '  bind greeting = await input.read(max = 64B)?',
    '  return Ok(move greeting)',
    '}',
  ].join('\n');
  const s = session([open(entry,job),refs(1,entry,2,7),refs(2,entry,3,18,false)]);
  assert.deepEqual(s.diagnostics,[{uri:entry,diagnostics:[]}]);
  assert.deepEqual(s.result(1),[loc(entry,2,7,8),loc(entry,3,17,8)]);
  assert.deepEqual(s.result(2),[loc(entry,3,17,8)]);
});

const local = [
  'system strings',
  'art hint()->String {return "🌙 step"} art step(x:Int,i:Int)->Int geis lt(i,9) {return add(x,i)}',
  'return add(invoke step(1,2),repeat(3,0,step))',
].join('\r\n');
const decl = local.split('\r\n')[1].indexOf('step(');
const preview = (id,newName='advance',expectedText=local,version=1,line=2,character=39)=>({
  id,method:'runelle/renamePreview',params:{
    textDocument:{uri:entry,version},position:{line,character},newName,expectedText,
  },
});
const review = steps=>session(steps,true,undefined,true);
const refused = reason=>({reason,edits:[]});

test('preview requires explicit opt-in and never exposes an edit-applying method',()=>{
  for (const [references,option] of [[true,false],[true,'true'],[false,true]]) {
    const s = session([open(entry,local),preview(1)],references,undefined,option);
    assert.equal(s.caps.experimental?.runelleRenamePreview,undefined);
    assert.equal(s.replies.get(1).error.code,-32601);
  }
  const s = review([open(entry,local),...['textDocument/rename','workspace/applyEdit'].map(
    (method,i)=>({...preview(i+1),method}))]);
  assert.equal(s.caps.experimental.runelleRenamePreview,true);
  assert.equal(s.caps.renameProvider,undefined);
  for (const i of [1,2]) assert.equal(s.replies.get(i).error.code,-32601);
});

test('preview returns exact local art, invoke and repeat edits without changing the snapshot',()=>{
  const lookup = id=>({id,method:'textDocument/definition',params:{
    textDocument:{uri:entry},position:{line:2,character:40},
  }});
  const s = review([open(math,domain),open(entry,local),refs(1,entry,2,39),lookup(2),
    preview(3),preview(4,'advance',local,1,1,decl),preview(5,'advance',local,1,2,19),
    refs(6,entry,2,39),lookup(7)]);
  const locations = [loc(entry,1,decl),loc(entry,2,18),loc(entry,2,39)];
  const edits = locations.map(({range})=>({range,newText:'advance'}));
  assert.deepEqual(s.result(3),{uri:entry,version:1,oldName:'step',newName:'advance',edits});
  for (const i of [4,5]) assert.deepEqual(s.result(i),s.result(3));
  for (const i of [1,6]) assert.deepEqual(s.result(i),locations);
  for (const i of [2,7]) assert.deepEqual(s.result(i),locations[0]);
  assert.deepEqual(s.diagnostics,[{uri:math,diagnostics:[]},{uri:entry,diagnostics:[]}]);
  // Reconstruct an independent string to verify ranges, CRLF and literal spelling.
  const lines = local.split('\r\n');
  for (const {range:{start,end},newText} of s.result(3).edits.slice().reverse()) {
    const line = lines[start.line];
    assert.equal(line.slice(start.character,end.character),'step');
    lines[start.line] = line.slice(0,start.character)+newText+line.slice(end.character);
  }
  assert.equal(lines.join('\r\n'),local.replace('art step','art advance')
    .replace('invoke step','invoke advance').replace(',step)',',advance)'));
});

test('reject invalid names, reserved spell vocabulary, collisions and result overflow',()=>{
  const cases = [
    ['InvalidIdentifier',['','1step','has space','a.b','a\n','🌙',null,12]],
    ['ReservedName',['geis','art','form','bind','system','invoke','generate','repeat','authority','requires','add']],
    ['Collision',['hint','step','x','i']],
    ['PreviewLimit',['a'.repeat(2800)]],
  ].flatMap(([reason,names])=>names.map(name=>[reason,name]));
  const s = review([open(entry,local),...cases.map(([,name],i)=>preview(i+1,name))]);
  cases.forEach(([reason],i)=>assert.deepEqual(s.result(i+1),refused(reason)));
});

test('no preview for shadowing, nonlocal, malformed or unresolved code',()=>{
  const shadow = local.replace('return add(invoke','art shadow(step:Int)->Int {return step}\r\nreturn add(invoke');
  const invalid = local.replace('repeat(3,0','repeat(3,true');
  const s = review([open(entry,shadow),preview(1,'advance',shadow,1,1,decl),
    change(entry,invalid,2),preview(2,'advance',invalid,2),
    open(math,domain),change(entry,spell,3),preview(3,'advance',spell,3),
    change(entry,domain,4),preview(4,'advance',domain,4,1,11),
    change(entry,local,5),preview(5,'advance',local,5,1,local.split('\r\n')[1].indexOf('step')),
    preview(6,'advance',local,5,2,-1)]);
  assert.deepEqual(s.result(1),refused('Ambiguous'));
  assert.deepEqual(s.result(2),refused('Type'));
  assert.deepEqual(s.result(3),refused('MissingModule'));
  for (const id of [4,5]) assert.deepEqual(s.result(id),refused('LocalArtOnly'));
  assert.deepEqual(s.result(6),refused('InvalidPosition'));
  assert.equal(s.diagnostics[1].diagnostics[0].code,'Type');
});

test('preview requires current version and exact source across changes and reopen',()=>{
  const changed = local.replace('step(1,2)','step(2,2)');
  const partial = change(entry,local,3);
  partial.params.contentChanges[0].range = {start:{line:0,character:0},end:{line:0,character:0}};
  const s = review([preview(1),open(entry,local),change(entry,changed,2),
    preview(2),preview(3,'advance',local,2),preview(4,'advance',changed,2),
    partial,preview(5,'advance',changed,3),close(entry),preview(6),
    open(entry,changed),preview(7),preview(8,'advance',changed,null)]);
  for (const id of [1,6]) assert.deepEqual(s.result(id),refused('NotOpen'));
  for (const id of [2,3,5,7,8]) assert.deepEqual(s.result(id),refused('Stale'));
  assert.equal(s.result(4).version,2);
  assert.equal(s.result(4).edits.length,3);
});

const full = (id,version=1)=>({id,method:'textDocument/semanticTokens/full',
  params:{textDocument:{uri:entry,version}}});
const highlight = steps=>session(steps,true,undefined,false,true);

// Decode the actual relative LSP wire format independently, checking that
// every token is a nonempty, nonoverlapping UTF-16 slice of a source line.
function spans(s,id,text) {
  const {legend} = s.caps.semanticTokensProvider;
  const {data} = s.result(id);
  const lines = text.split(/\r?\n/);
  assert.equal(data.length%5,0);
  assert(data.every(n=>Number.isInteger(n) && n>=0));
  const result = [];
  let line = 0, col = 0, end = 0;
  for (let i=0;i<data.length;i+=5) {
    const [dy,dx,width,type,flags] = data.slice(i,i+5);
    line += dy;
    col = dy ? dx : col+dx;
    assert(width>0 && (dy || col>=end) && col+width<=lines[line].length);
    assert(legend.tokenTypes[type] && flags<=1);
    end = col+width;
    result.push({line,col,word:lines[line].slice(col,end),type:legend.tokenTypes[type]+(flags?'!':'')});
  }
  return result;
}

test('full semantic tokens require a separate boolean opt-in',()=>{
  for (const [references,opt,command] of [[true,false],[true,'true'],[false,true],[true,true,['cli.js','lsp']]]) {
    const s = session([open(entry,local),full(1)],references,command,false,opt);
    assert.equal(s.caps.semanticTokensProvider,undefined);
    assert.equal(s.replies.get(1).error.code,-32601);
  }
});

test('contextual spell symbols, nested forms and bare callbacks have checked roles',()=>{
  const text = [
    'system',
    'rune cap:Int=9;',
    'form Glow(geis:Int)',
    'art geis(geis:Glow,i:Int)->Glow geis lt(i,cap) {',
    '  return generate Glow(invoke add(geis.geis,i))',
    '}',
    'art invoke(x:Int)->Int {return x}',
    'return invoke invoke(repeat(2,generate Glow(1),geis).geis)',
  ].join('\r\n');
  const s = highlight([open(entry,text),full(1),refs(2,entry,7,text.split('\n')[7].indexOf('geis'))]);
  assert.deepEqual(s.diagnostics,[{uri:entry,diagnostics:[]}]);
  assert.equal(s.caps.semanticTokensProvider.full,true);
  assert.deepEqual(s.caps.semanticTokensProvider.legend.tokenModifiers,['declaration']);
  const tokens = spans(s,1,text);
  const roles = word=>tokens.filter(t=>t.word===word).map(t=>t.type);
  for (const name of ['system','rune','form','generate','repeat','art','return'])
    assert(roles(name).length && roles(name).every(t=>t==='keyword'));
  assert.deepEqual(roles('geis'),['property!','function!','parameter!','keyword','parameter','property','function','property']);
  assert.deepEqual(roles('invoke'),['keyword','function!','keyword','function']);
  assert.deepEqual(roles('cap'),['variable!','variable']);
  assert.deepEqual(roles('Glow'),['struct!','struct','struct','struct','struct']);
  assert.deepEqual(roles('2'),['number']);
  assert.deepEqual(s.result(2)[0],loc(entry,3,4));
});

test('raw literals retain escapes, emoji, interpolation and comment-like text on mixed endings',()=>{
  const literal = '"🌙 \\" // geis /* art */ # -- \\u{41} ${n}"';
  const line = 'art hint(n:Int)->String {return '+literal+'} art glow(x:Int)->Int {return x}';
  const text = 'system strings\r\n'+line+'\nreturn invoke glow(2)';
  const s = highlight([open(entry,text),full(1),full(2)]);
  assert.deepEqual(s.diagnostics,[{uri:entry,diagnostics:[]}]);
  const got = spans(s,1,text);
  assert.deepEqual(got.filter(t=>t.type==='string'),[{line:1,col:line.indexOf('"'),word:literal,type:'string'}]);
  assert.deepEqual(got.find(t=>t.word==='glow'),{line:1,col:line.indexOf('glow'),word:'glow',type:'function!'});
  assert.equal(got.filter(t=>t.word==='art').length,2);
  assert.deepEqual(s.result(1),s.result(2));
});

test('bind is contextual in checked jobs and no host runner is called',()=>{
  const job = [
    'job greet(input: Host.Read<Text>) -> Result<Owned<PrivateText>, Fault>',
    'limit { elapsed = 2s, live = 64B, calls = 1, tokens = 0 } {',
    '  bind bind = await input.read(max = 64B)?',
    '  return Ok(move bind)',
    '}',
  ].join('\n');
  const s = highlight([open(entry,job),full(1)]);
  assert.deepEqual(s.diagnostics,[{uri:entry,diagnostics:[]}]);
  const got = spans(s,1,job);
  assert.deepEqual(got.filter(t=>t.word==='bind').map(t=>t.type),['keyword','variable!','variable']);
  assert.deepEqual(got.filter(t=>t.word==='input').map(t=>t.type),['parameter!','parameter']);
});

test('comments outside literals, multiline strings and type faults never return stale highlighting',()=>{
  const bad = ['system /* note\r\ncontinued */ return 1','system return 1 // note',
    'system strings return "broken\nstring"','system return add(1,true)'];
  const docs = [open(entry,local),full(1)];
  for (const [i,text] of bad.entries()) docs.push(change(entry,text,i+2),full(i+2,i+2));
  docs.push(change(entry,local,6),full(6,6));
  const s = highlight(docs);
  const plain = session(docs.filter(d=>!d.id),false,['cli.js','lsp']);
  assert.deepEqual(s.diagnostics,plain.diagnostics);
  assert.deepEqual(s.diagnostics.flatMap(m=>m.diagnostics.map(d=>d.code)),['Syntax','Syntax','StringControl','Type']);
  for (let i=2;i<=5;i++) assert.equal(s.result(i),null);
  assert.deepEqual(s.result(6),s.result(1));
});

test('stale, closed, partial, oversized and unversioned snapshots fail closed',()=>{
  const partial = change(entry,local,3);
  partial.params.contentChanges[0].range = {start:{line:0,character:0},end:{line:0,character:1}};
  const unversioned = full(10);
  delete unversioned.params.textDocument.version;
  const s = highlight([full(1),open(entry,local),change(entry,local,2),change(entry,'invalid',1),
    full(2,1),full(3,2),partial,full(4,3),change(entry,local,null),full(5,null),
    change(entry,local.padEnd(8193),4),full(6,4),change(entry,local,5),full(7,5),unversioned,
    close(entry),full(8,5)]);
  for (const i of [1,2,4,5,6,8]) assert.equal(s.result(i),null);
  assert.deepEqual(s.result(3),s.result(7));
  assert.deepEqual(s.result(10),s.result(7));
  assert(spans(s,7,local).length>0);
});

test('checked ward and weave markers retain their contextual roles',()=>{
  const ward = 'system wards art ward(x:Int)->Int {return ward [lt(x,9)] {x}} return invoke ward(3)';
  const weave = 'system weaves art f(x:Int)->Int {return x} weave g(x:Int)->Int = f -> f; return invoke g(2)';
  const s = highlight([open(entry,ward),full(1),change(entry,weave,2),full(2,2)]);
  assert.deepEqual(s.diagnostics.map(d=>d.diagnostics),[[],[]]);
  assert.deepEqual(spans(s,1,ward).filter(t=>t.word==='ward').map(t=>t.type),
    ['function!','keyword','function']);
  assert.deepEqual(spans(s,2,weave).filter(t=>['weave','f','g'].includes(t.word)).map(t=>t.type),
    ['function!','keyword','function!','function','function','function']);
});
