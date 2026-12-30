'use strict';

const { checkModule, extractModuleName } = require('./check-module');
const { definition } = require('./definition');
const { check } = require('../../runelle/check');
const { MAX_MODULES } = require('../../runelle/modules');
const { parse } = require('../../runelle/pure');
const { fromRunelleFault } = require('../diagnostics');
const { recoverDelimiters } = require('../delimiters');
const { encodeMessage, createMessageParser, MAX_MESSAGE_BYTES } = require('./protocol');

const MAX_DOCUMENTS = 64;
const HEADER_START_RE = /^[ \t\r\n]*(?:(program|system)\b(?:\s+input\s+Bytes\b)?|(module|domain)\s+[A-Za-z_]\w*)(?:\s+strings\b)?/;

function extractImportedModules(text) {
  if (typeof text !== 'string') return [];
  const header = HEADER_START_RE.exec(text);
  if (!header) return [];
  const themed = header[1] === 'system' || header[2] === 'domain';
  const importClauseRe = themed
    ? /^[ \t\r\n]*(?:import|access)\s+([A-Za-z_]\w*)\s*\.\s*[A-Za-z_]\w*\b/
    : /^[ \t\r\n]*import\s+([A-Za-z_]\w*)\s*\.\s*[A-Za-z_]\w*\b/;
  const mods = [];
  const seen = new Set();
  let pos = header[0].length;
  while (pos < text.length) {
    const match = importClauseRe.exec(text.slice(pos));
    if (!match) break;
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      mods.push(name);
    }
    pos += match[0].length;
  }
  return mods;
}

function uriDir(uri) {
  if (typeof uri !== 'string') return '';
  const idx = uri.lastIndexOf('/');
  return idx >= 0 ? uri.slice(0, idx) : '';
}

function collectDependencyDocuments(uri, text, workspaceDocs, { excludeModule = null, limit = MAX_MODULES } = {}) {
  if (!workspaceDocs || typeof workspaceDocs.entries !== 'function') return [];
  const targetDir = uriDir(uri);
  const byName = new Map();
  for (const [docUri, docText] of workspaceDocs.entries()) {
    if (docUri === uri || typeof docText !== 'string') continue;
    const modName = extractModuleName(docText);
    if (!modName || modName === excludeModule) continue;
    const isSibling = uriDir(docUri) === targetDir;
    const existing = byName.get(modName);
    if (!existing || (!existing.isSibling && isSibling)) {
      byName.set(modName, { uri: docUri, text: docText, isSibling });
    }
  }

  const deps = [];
  const visited = new Set();
  if (excludeModule) visited.add(excludeModule);
  const queue = extractImportedModules(text);
  while (queue.length > 0 && deps.length < limit) {
    const modName = queue.shift();
    if (visited.has(modName)) continue;
    visited.add(modName);
    const found = byName.get(modName);
    if (!found) continue;
    deps.push({ name: modName, uri: found.uri, text: found.text });
    for (const nextMod of extractImportedModules(found.text)) {
      if (!visited.has(nextMod)) queue.push(nextMod);
    }
  }
  return deps;
}

function truncateUtf8(str, maxBytes) {
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  const buf = Buffer.from(str, 'utf8');
  let end = Math.max(0, maxBytes - 3);
  // Avoid splitting a multi-byte UTF-8 code point (continuation bytes 10xxxxxx).
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8') + '...';
}

function fitNotificationPayload(method, params) {
  const full = { jsonrpc: '2.0', method, params };
  if (Buffer.byteLength(JSON.stringify(full), 'utf8') <= MAX_MESSAGE_BYTES) {
    return full;
  }

  // Step 1: preserve exact full URI identity; strip optional data/fix_hint and shorten messages.
  const compactDiags = Array.isArray(params?.diagnostics)
    ? params.diagnostics.map(d => ({
        range: d.range,
        severity: d.severity,
        code: d.code,
        source: d.source,
        message: typeof d.message === 'string' ? truncateUtf8(d.message, 256) : 'Diagnostic',
      }))
    : [];
  const withCompactDiags = {
    jsonrpc: '2.0',
    method,
    params: { ...params, diagnostics: compactDiags },
  };
  if (Buffer.byteLength(JSON.stringify(withCompactDiags), 'utf8') <= MAX_MESSAGE_BYTES) {
    return withCompactDiags;
  }

  // Step 2: preserve exact full URI identity, progressively omitting optional diagnostic
  // fields (severity, verbose message) before ever falling back to empty diagnostics.
  if (compactDiags.length) {
    const d0 = compactDiags[0];
    const codeStr = String(d0.code ?? 'Error');
    const candidates = [
      [{ range: d0.range, severity: d0.severity, code: d0.code, message: codeStr }],
      [{ range: d0.range, code: d0.code, message: codeStr }],
      [{ range: d0.range, code: d0.code, message: 'E' }],
      [{ range: d0.range, message: 'E' }],
    ];
    for (const diagnostics of candidates) {
      const candidate = { jsonrpc: '2.0', method, params: { uri: params?.uri, diagnostics } };
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= MAX_MESSAGE_BYTES) {
        return candidate;
      }
    }
  }

  // Step 3: preserve exact full URI identity with empty diagnostics if full URI still fits.
  const withEmptyDiags = {
    jsonrpc: '2.0',
    method,
    params: { uri: params?.uri, diagnostics: [] },
  };
  if (Buffer.byteLength(JSON.stringify(withEmptyDiags), 'utf8') <= MAX_MESSAGE_BYTES) {
    return withEmptyDiags;
  }

  // Step 4: last resort when the URI alone exceeds MAX_MESSAGE_BYTES minus JSON envelope.
  const fallbackDiags = compactDiags.length
    ? [{ range: compactDiags[0].range, code: compactDiags[0].code, message: String(compactDiags[0].code ?? 'Error') }]
    : [];
  const envelopeOverhead = Buffer.byteLength(
    JSON.stringify({ jsonrpc: '2.0', method, params: { uri: '', diagnostics: fallbackDiags } }),
    'utf8',
  );
  const maxUriBytes = Math.max(16, MAX_MESSAGE_BYTES - envelopeOverhead);
  const safeUri = typeof params?.uri === 'string'
    ? truncateUtf8(params.uri, maxUriBytes)
    : params?.uri;
  return {
    jsonrpc: '2.0',
    method,
    params: { uri: safeUri, diagnostics: fallbackDiags },
  };
}
const LSP_SEVERITY = Object.freeze({
  error: 1,
  warning: 2,
  info: 3,
  hint: 4,
});

function toLspDiagnostic(diag) {
  return {
    range: {
      start: {
        line: Math.max(0, diag.span.start.line - 1),
        character: Math.max(0, diag.span.start.column - 1),
      },
      end: {
        line: Math.max(0, diag.span.end.line - 1),
        character: Math.max(0, diag.span.end.column - 1),
      },
    },
    severity: LSP_SEVERITY[diag.severity] ?? 1,
    code: diag.code,
    source: 'runelle',
    message: diag.message,
    ...(diag.fix_hint ? { data: { fix_hint: diag.fix_hint } } : {}),
  };
}

function moduleDependencies(uri, text, workspaceDocs, name) {
  return collectDependencyDocuments(uri, text, workspaceDocs, {
    excludeModule: name,
    limit: MAX_MODULES - 1,
  });
}

function diagnoseDocument(uri, text, workspaceDocs = null, delimiterHints = false) {
  const trimmed = typeof text === 'string' ? text : '';
  const isPureProgram = /^[ \t\r\n]*(?:program|system)\b/.test(trimmed);
  const isPureModule = /^[ \t\r\n]*(?:module|domain)\b/.test(trimmed);
  try {
    if (isPureProgram) {
      const deps = collectDependencyDocuments(uri, trimmed, workspaceDocs, { limit: MAX_MODULES });
      parse(trimmed, deps.map(doc => doc.text));
    } else if (isPureModule) {
      const name = extractModuleName(trimmed);
      if (name) checkModule(name, trimmed, moduleDependencies(uri, trimmed, workspaceDocs, name));
      else parse(trimmed);
    } else {
      check(trimmed);
    }
    return [];
  } catch (err) {
    const diagnostics = [toLspDiagnostic(fromRunelleFault(err, { file: uri, source: trimmed }))];
    // Keep the checked error first. Never infer locations in an importing
    // buffer for a fault raised while checking a dependency.
    if (delimiterHints === true && err?.detail?.code === 'Syntax' &&
        (!err.detail.module || err.detail.module === extractModuleName(trimmed))) {
      for (const finding of recoverDelimiters(trimmed)) {
        // Hints describe the editor buffer. Do not publish <memory> edits.
        const insertion = finding.fix_hint?.replacement;
        const suggestion = insertion && insertion.length <= 32
          ? ` Consider inserting '${insertion}' before this delimiter.` : '';
        diagnostics.push(toLspDiagnostic({
          ...finding, severity: 'hint', message: finding.message + suggestion, fix_hint: null,
        }));
      }
    }
    return diagnostics;
  }
}

function createLspServer({ send, onExit } = {}) {
  if (typeof send !== 'function') {
    throw new TypeError('send callback is required');
  }
  let formatter;
  const documents = new Map();
  let initialized = false;
  let delimiterHints = false;
  let repeatDefinitions = false;
  let shutdownRequested = false;

  function reply(id, result) {
    send({ jsonrpc: '2.0', id, result });
  }

  function replyError(id, code, message) {
    send({ jsonrpc: '2.0', id, error: { code, message } });
  }

  function notify(method, params) {
    send({ jsonrpc: '2.0', method, params });
  }

  function setDocument(uri, text) {
    if (!documents.has(uri) && documents.size >= MAX_DOCUMENTS) {
      const oldest = documents.keys().next().value;
      documents.delete(oldest);
      formatter?.forget(oldest);
    }
    documents.set(uri, text);
  }

  function publishDiagnostics(uri, text) {
    const diagnostics = text === null ? [] : diagnoseDocument(uri, text, documents, delimiterHints);
    const bounded = fitNotificationPayload('textDocument/publishDiagnostics', { uri, diagnostics });
    send(bounded);
  }

  function republishDependents(changedUri, affectedModules) {
    if (!affectedModules.size) return;
    const dirty = new Set(affectedModules);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [docUri, docText] of documents.entries()) {
        if (docUri === changedUri) continue;
        const docMod = extractModuleName(docText);
        if (!docMod || dirty.has(docMod)) continue;
        if (extractImportedModules(docText).some(m => dirty.has(m))) {
          dirty.add(docMod);
          grew = true;
        }
      }
    }
    for (const [docUri, docText] of documents.entries()) {
      if (docUri === changedUri) continue;
      if (extractImportedModules(docText).some(m => dirty.has(m))) {
        publishDiagnostics(docUri, docText);
      }
    }
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && Object.hasOwn(msg, 'id')) {
        replyError(msg.id, -32600, 'Invalid Request');
      }
      return;
    }

    const isRequest = Object.hasOwn(msg, 'id');
    const { id, method, params } = msg;

    if (method === 'exit') {
      onExit?.(shutdownRequested ? 0 : 1);
      return;
    }

    if (shutdownRequested) {
      if (isRequest) replyError(id, -32600, 'Server is shutting down');
      return;
    }

    if (method === 'initialize') {
      if (!initialized && params?.initializationOptions?.documentFormatting === true) {
        // The offline installation may omit the optional formatter.
        try {
          const { createDocumentFormatter } = require('../format/document');
          formatter = createDocumentFormatter(documents, collectDependencyDocuments, extractModuleName);
        } catch (error) {
          if (error.code !== 'MODULE_NOT_FOUND') throw error;
        }
      }
      initialized = true;
      delimiterHints = params?.initializationOptions?.delimiterHints === true;
      repeatDefinitions = params?.initializationOptions?.repeatDefinitions === true;
      reply(id, {
        capabilities: {
          ...(formatter ? { documentFormattingProvider: true } : {}),
          textDocumentSync: 1,
          definitionProvider: true,
        },
        serverInfo: {
          name: 'runelle-lsp',
          version: '0.1.0',
        },
      });
      return;
    }

    if (!initialized) {
      if (isRequest) replyError(id, -32002, 'ServerNotInitialized');
      return;
    }

    switch (method) {
      case 'textDocument/formatting':
        if (!isRequest) return;
        if (!formatter) return replyError(id, -32601, 'Method not found: ' + method);
        return reply(id, formatter.edits(params));
      case 'initialized':
        return;
      case 'shutdown':
        shutdownRequested = true;
        reply(id, null);
        return;
      case 'textDocument/definition': {
        if (!isRequest) return;
        const uri = params?.textDocument?.uri;
        const text = documents.get(uri);
        if (!text || text.length > 8192) return reply(id, null);
        const name = extractModuleName(text);
        const deps = name ? moduleDependencies(uri, text, documents, name)
          : collectDependencyDocuments(uri, text, documents);
        return reply(id, definition(uri, text, params?.position, deps, repeatDefinitions));
      }
      case 'textDocument/didOpen': {
        const doc = params?.textDocument;
        if (typeof doc?.uri !== 'string' || typeof doc.text !== 'string') return;
        if (formatter && !formatter.update(doc)) return;
        const prevMod = extractModuleName(documents.get(doc.uri));
        setDocument(doc.uri, doc.text);
        publishDiagnostics(doc.uri, doc.text);
        const affected = new Set();
        if (prevMod) affected.add(prevMod);
        const nextMod = extractModuleName(doc.text);
        if (nextMod) affected.add(nextMod);
        republishDependents(doc.uri, affected);
        return;
      }
      case 'textDocument/didChange': {
        const uri = params?.textDocument?.uri;
        const changes = params?.contentChanges;
        if (typeof uri !== 'string') return;
        if (formatter && !formatter.update(params.textDocument, changes ?? null)) return;
        if (!Array.isArray(changes) || !changes.length) return;
        const nextText = changes[changes.length - 1]?.text;
        if (typeof nextText !== 'string') return;
        const prevMod = extractModuleName(documents.get(uri));
        setDocument(uri, nextText);
        publishDiagnostics(uri, nextText);
        const affected = new Set();
        if (prevMod) affected.add(prevMod);
        const nextMod = extractModuleName(nextText);
        if (nextMod) affected.add(nextMod);
        republishDependents(uri, affected);
        return;
      }
      case 'textDocument/didClose': {
        const uri = params?.textDocument?.uri;
        if (typeof uri !== 'string') return;
        const prevMod = extractModuleName(documents.get(uri));
        documents.delete(uri);
        formatter?.forget(uri);
        publishDiagnostics(uri, null);
        if (prevMod) republishDependents(uri, new Set([prevMod]));
        return;
      }
      default:
        if (isRequest) replyError(id, -32601, 'Method not found: ' + method);
    }
  }

  return {
    handleMessage,
    getState: () => ({
      initialized,
      shutdownRequested,
      openDocuments: documents.size,
    }),
  };
}

function startStdioServer(stdin = process.stdin, stdout = process.stdout, { onExit } = {}) {
  const safeWrite = payload => {
    try {
      stdout.write(encodeMessage(payload));
    } catch {
      const fallback = {
        jsonrpc: '2.0',
        id: Object.hasOwn(payload ?? {}, 'id') ? payload.id : null,
        error: { code: -32603, message: 'Response exceeded protocol frame limit' },
      };
      stdout.write(encodeMessage(fallback));
    }
  };

  const server = createLspServer({
    send: safeWrite,
    onExit(code) {
      if (onExit) {
        onExit(code);
        return;
      }
      stdin.pause();
      if (typeof stdout.end === 'function') {
        stdout.end(() => process.exit(code));
      } else {
        process.exit(code);
      }
    },
  });

  const parser = createMessageParser(
    msg => {
      try {
        server.handleMessage(msg);
      } catch {
        safeWrite({
          jsonrpc: '2.0',
          id: Object.hasOwn(msg ?? {}, 'id') ? msg.id : null,
          error: { code: -32603, message: 'Internal server error' },
        });
      }
    },
    err => {
      safeWrite({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: ' + err.message },
      });
    },
  );

  stdin.on('data', chunk => parser.feed(chunk));
  return server;
}

module.exports = {
  MAX_DOCUMENTS,
  diagnoseDocument,
  createLspServer,
  startStdioServer,
};
