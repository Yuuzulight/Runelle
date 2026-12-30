'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { createEditor } = require('./editor');
const { encodeMessage,createMessageParser } = require('../../lsp/protocol');

const root = path.resolve(__dirname,'../../..');
const uri = 'untitled:spells/bright%20moon.runelle';
const source = 'system strings\r\nreturn    "🌙  //  #  \\u{41}"';
const expected = source.replace('return    ','return ');

async function session(t,enabled) {
  const child = spawn(process.execPath,[
    '--permission','--allow-fs-read='+root,'--require',path.join(__dirname,'no-execution.js'),
    path.join(root,'cli.js'),'lsp',
  ],{cwd:root,timeout:15000});
  const closed = once(child,'close');
  let stderr = '', id = 0;
  const pending = new Map(), diagnostics = [], formats = [];
  child.stderr.on('data',chunk=>{ stderr += chunk; });
  function fail(error) {
    for (const {reject} of pending.values()) reject(error);
    pending.clear();
  }
  child.stdin.on('error',fail);
  child.on('close',()=>fail(Error(stderr || 'Server closed')));
  const parser = createMessageParser(msg=>{
    if (msg.method === 'textDocument/publishDiagnostics') {
      diagnostics.push(msg.params);
      return;
    }
    const call = pending.get(msg.id);
    if (!call) return fail(Error('Unexpected response'));
    pending.delete(msg.id);
    if (msg.error) return call.reject(Error(msg.error.message));
    if (call.method === 'textDocument/formatting') formats.push(msg.result);
    call.resolve(msg.result);
  },fail);
  child.stdout.on('data',chunk=>parser.feed(chunk));
  function notify(method,params) {
    child.stdin.write(encodeMessage({jsonrpc:'2.0',method,params}));
  }
  function request(method,params) {
    if (pending.size >= 4) throw Error('RequestLimit');
    return new Promise((resolve,reject)=>{
      pending.set(++id,{resolve,reject,method});
      child.stdin.write(encodeMessage({jsonrpc:'2.0',id,method,params}));
    });
  }
  t.after(async()=>{
    try {
      if (child.exitCode === null && !child.killed) {
        assert.equal(await request('shutdown',null),null);
        notify('exit');
      }
      const [code] = await closed;
      assert.equal(code,0,stderr);
      assert.equal(stderr,'');
    } finally { if (child.exitCode === null) child.kill(); }
  });
  const editor = await createEditor({request,notify},enabled);
  return {editor,formats,diagnostics};
}

test('default client does not send a formatting request',async t=>{
  const {editor,formats} = await session(t);
  assert.equal(editor.enabled,false);
  editor.open(uri,source);
  assert.equal(await editor.format(),'unavailable');
  assert.equal(editor.buffer.text,source);
  assert.equal(formats.length,0);
  editor.close();
});

test('an accepted UTF-16 edit preserves CRLF and resynchronizes for a clean second pass',async t=>{
  const {editor,formats,diagnostics} = await session(t,true);
  assert.equal(editor.enabled,true);
  editor.open(uri,source);
  assert.equal(await editor.format(),'applied');
  const last = source.split('\r\n')[1];
  assert.equal(last.length,[...last].length+1);
  assert.deepEqual(formats[0][0].range.end,{line:1,character:last.length});
  assert.deepEqual(editor.buffer,{uri,text:expected,version:2});
  assert.equal(await editor.format(),'unchanged');
  assert.deepEqual(formats[1],[]);
  assert.deepEqual(diagnostics,[{uri,diagnostics:[]},{uri,diagnostics:[]}]);
  editor.change('system\r\nreturn    div(1,0)\r\n');
  assert.equal(await editor.format(),'applied');
  assert.deepEqual(formats[2][0].range.end,{line:2,character:0});
  assert.equal(editor.buffer.text,'system\r\nreturn div(1, 0)\r\n');
  editor.close();
});

test('typing, undo and reopening invalidate genuinely nonempty replies',async t=>{
  const {editor,formats} = await session(t,true);
  editor.open(uri,source);
  // The request is already on the wire. Synchronous local actions happen
  // before the event loop can deliver its response, without sleeps.
  const first = editor.format();
  editor.change('system return  7');
  assert.equal(await first,'stale');
  assert.equal(editor.buffer.text,'system return  7');
  const second = editor.format();
  editor.change(source);
  editor.change('system return  7');
  assert.equal(await second,'stale');
  assert.equal(editor.buffer.version,4);
  editor.close();
  editor.open(uri,source);
  const third = editor.format();
  editor.close();
  editor.open(uri,source);
  assert.equal(await third,'stale');
  assert.deepEqual(editor.buffer,{uri,text:source,version:1});
  assert.deepEqual(formats.map(edits=>edits[0].newText),[expected,'system return 7',expected]);
  const a = editor.format(), b = editor.format();
  assert.deepEqual(await Promise.all([a,b]),['applied','stale']);
  assert.equal(editor.buffer.version,2);
  assert.equal(editor.buffer.text,expected);
  editor.close();
});

test('malformed spell retains its diagnostic until the user repairs the buffer',async t=>{
  const {editor,diagnostics} = await session(t,true);
  const bad = 'system\r\nreturn   3 // note';
  editor.open(uri,bad);
  assert.equal(await editor.format(),'unchanged');
  assert.deepEqual(editor.buffer,{uri,text:bad,version:1});
  assert.equal(diagnostics.length,1);
  assert.equal(diagnostics[0].diagnostics[0].code,'Syntax');
  assert.equal(diagnostics[0].diagnostics[0].range.start.line,1);
  editor.change('system\r\nart cast(x:Int)->Int\r\ngeis lt(x,9)\r\n{return x}\r\nreturn invoke cast(3)');
  assert.equal(await editor.format(),'applied');
  assert.match(editor.buffer.text,/\r\n  geis lt\(x, 9\)\r\n/);
  assert.deepEqual(diagnostics.at(-1),{uri,diagnostics:[]});
  editor.close();
});

test('a client requesting formatting still requires server support and UTF-16',async()=>{
  for (const capabilities of [
    {textDocumentSync:1},
    {documentFormattingProvider:true,textDocumentSync:1,positionEncoding:'utf-8'},
    {documentFormattingProvider:true,textDocumentSync:2},
  ]) {
    const editor = await createEditor({
      request(method) { assert.equal(method,'initialize'); return {capabilities}; },
      notify() {},
    },true);
    editor.open(uri,source);
    assert.equal(await editor.format(),'unavailable');
    assert.equal(editor.buffer.text,source);
  }
});

test('reject wrong UTF-16 spans, newline changes and multiple edits without notifying a change',async()=>{
  const last = source.split('\r\n')[1];
  const edit = {range:{start:{line:0,character:0},end:{line:1,character:last.length}},newText:expected};
  const responses = [
    [{...edit,range:{...edit.range,end:{line:1,character:[...last].length}}}],
    [{...edit,newText:expected.replace('\r\n','\n')}],
    [edit,edit],
  ];
  const editor = await createEditor({
    request(method) {
      return method === 'initialize'
        ? {capabilities:{documentFormattingProvider:true,textDocumentSync:1}} : responses.shift();
    },
    notify(method) { assert.notEqual(method,'textDocument/didChange'); },
  },true);
  editor.open(uri,source);
  for (let i=0;i<3;i++) assert.equal(await editor.format(),'invalid');
  assert.deepEqual(editor.buffer,{uri,text:source,version:1});
});
