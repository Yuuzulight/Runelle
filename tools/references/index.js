'use strict';

const { createLspServer, createMessageParser, encodeMessage, MAX_DOCUMENTS } = require('../lsp');
const { tokenizePure } = require('../../runelle/strings');
const { positionedTokens } = require('../token-positions');

// Bound both the scan and the number of checked definition requests. No
// identifier index survives a request. Never send a truncated reference list.
function references(params, buffers, resolve) {
  const doc = params?.textDocument;
  const pos = params?.position;
  const selected = buffers.get(doc?.uri);
  const include = params?.context?.includeDeclaration;
  if (!selected || typeof include !== 'boolean' ||
      ('version' in doc && doc.version !== selected.version) ||
      !Number.isInteger(pos?.line) || !Number.isInteger(pos?.character) ||
      pos.line < 0 || pos.character < 0) return null;
  let size = 0;
  for (const [uri,{text,current}] of buffers) {
    size += text.length;
    if (!current || uri.length > 1024 || text.length > 8192 || size > 32768) return null;
  }

  function tokens(text) {
    return positionedTokens(text, tokenizePure(text).tokens);
  }
  function location(uri,{word,start}) {
    const line = start.line - 1, character = start.column - 1;
    return {uri,range:{start:{line,character},end:{line,character:character+word.length}}};
  }
  function same(a,b) {
    return a?.uri === b.uri && a.range.start.line === b.range.start.line &&
      a.range.start.character === b.range.start.character;
  }

  const token = [...tokens(selected.text)].find(({word,start})=>
    start.line === pos.line + 1 && start.column - 1 <= pos.character &&
    pos.character < start.column - 1 + word.length);
  if (!token || !/^[A-Za-z_]\w*$/.test(token.word)) return null;
  // A declaration need not link to itself. In that case require evidence
  // from at least one checked use pointing to this exact URI and position.
  const candidates = [];
  for (const [uri,{text}] of buffers) {
    if (!text.includes(token.word)) continue;
    for (const candidate of tokens(text)) {
      if (candidate.word !== token.word) continue;
      if (candidates.length >= 128) return null;
      candidates.push(location(uri,candidate));
    }
  }
  const target = resolve(doc.uri,pos) ?? location(doc.uri,token);
  const uses = candidates.filter(use=>
    !same(use,target) && same(resolve(use.uri,use.range.start),target));
  if (!uses.length) return [];
  return include ? [target,...uses] : uses;
}

function createReferenceServer(send,onExit) {
  const buffers = new Map();
  let enabled = false, renamePreview = false, semantic;
  // createLspServer processes each message synchronously. Route internal
  // definition replies to the caller without putting them on the wire.
  let probe;
  const server = createLspServer({onExit,send(message) {
    if (probe) { probe.reply = message; return; }
    if (enabled && message.result?.capabilities) {
      message.result.capabilities.referencesProvider = true;
      if (semantic) message.result.capabilities.semanticTokensProvider = {legend:semantic.legend,full:true};
      if (renamePreview) message.result.capabilities.experimental = {runelleRenamePreview:true};
    }
    send(message);
  }});
  function resolve(uri,position) {
    probe = {};
    try {
      server.handleMessage({jsonrpc:'2.0',id:0,method:'textDocument/definition',
        params:{textDocument:{uri},position}});
      return probe.reply.result;
    } finally { probe = undefined; }
  }

  return function handle(message) {
    const state = server.getState();
    if (message?.jsonrpc !== '2.0' || state.shutdownRequested) return server.handleMessage(message);
    const {method,params,id} = message;
    if (enabled && method === 'initialize') {
      if (Object.hasOwn(message,'id')) send({jsonrpc:'2.0',id,error:{code:-32600,message:'Already initialized'}});
      return;
    }
    if (method === 'initialize' && !state.initialized &&
        params?.initializationOptions?.references === true) {
      enabled = true;
      if (params.initializationOptions.semanticTokens === true) semantic = require('./semantic');
      renamePreview = params.initializationOptions.renamePreview === true;
      params.initializationOptions.repeatDefinitions = true;
    }
    if (!enabled || !state.initialized) return server.handleMessage(message);
    if (semantic && method === 'textDocument/semanticTokens/full') {
      if (!Object.hasOwn(message,'id')) return;
      return send({jsonrpc:'2.0',id,result:semantic.full(params?.textDocument,buffers)});
    }
    if (renamePreview && method === 'runelle/renamePreview') {
      if (!Object.hasOwn(message,'id')) return;
      let result;
      try {
        result = require('./preview').preview(params,buffers,()=>{
          const uri = params.textDocument.uri;
          return references({...params,context:{includeDeclaration:true}},
            new Map([[uri,buffers.get(uri)]]),resolve);
        });
      } catch (error) {
        if (!error.detail) throw error;
        result = {reason:error.detail.code,edits:[]};
      }
      return send({jsonrpc:'2.0',id,result});
    }
    if (method === 'textDocument/references') {
      if (!Object.hasOwn(message,'id')) return;
      let result;
      try { result = references(params,buffers,resolve); }
      catch (error) {
        if (!error.detail) throw error;
        result = null;
      }
      return send({jsonrpc:'2.0',id,result});
    }

    const doc = params?.textDocument;
    const uri = doc?.uri;
    if (typeof uri === 'string') {
      if (method === 'textDocument/didClose') buffers.delete(uri);
      if (method === 'textDocument/didOpen' || method === 'textDocument/didChange') {
        const opening = method === 'textDocument/didOpen';
        const old = buffers.get(uri);
        if (opening ? !!old : !old) return;
        const version = doc.version;
        const known = Number.isInteger(version) && version >= -2147483648 && version <= 2147483647;
        if (old && known && version <= old.version) return;
        const changes = opening ? [{text:doc.text}] : params.contentChanges;
        if (!Array.isArray(changes) || !changes.length ||
            changes.some(c=>typeof c?.text !== 'string' || 'range' in c || 'rangeLength' in c)) {
          if (old) {
            old.current = false;
            if (known) old.version = version;
            // Invalidate the optional formatter snapshot too. An empty list
            // carries the version without forwarding partial text to the server.
            server.handleMessage({...message,params:{textDocument:doc,contentChanges:[]}});
          }
          return;
        }
        const text = changes.at(-1).text;
        if (opening && buffers.size >= MAX_DOCUMENTS) buffers.delete(buffers.keys().next().value);
        buffers.set(uri,{text,version:known ? version : old?.version ?? -Infinity,
          current:known && text.isWellFormed()});
      }
    }
    server.handleMessage(message);
  };
}

if (require.main === module) {
  const send = message=>process.stdout.write(encodeMessage(message));
  const handle = createReferenceServer(send,code=>{
    process.stdin.pause();
    process.stdout.end(()=>process.exit(code));
  });
  const error = (id,code,message)=>send({jsonrpc:'2.0',id,error:{code,message}});
  const parser = createMessageParser(message=>{
    try { handle(message); }
    catch { error(message?.id ?? null,-32603,'Internal server error'); }
  },()=>error(null,-32700,'Parse error'));
  process.stdin.on('data',chunk=>parser.feed(chunk));
}
