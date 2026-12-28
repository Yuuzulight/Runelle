'use strict';

const { check } = require('../../runelle/check');
const { parse } = require('../../runelle/pure');
const { fromRunelleFault } = require('../diagnostics');
const { encodeMessage, createMessageParser } = require('./protocol');

const MAX_DOCUMENTS = 64;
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

function diagnoseDocument(uri, text) {
  const trimmed = typeof text === 'string' ? text : '';
  const isPureProgram = /^[ \t\r\n]*(?:program|system)\b/.test(trimmed);
  const isPureModule = /^[ \t\r\n]*(?:module|domain)\b/.test(trimmed);
  let probeRef = null;
  try {
    if (isPureProgram) {
      parse(trimmed);
    } else if (isPureModule) {
      // Force full module parsing and type checking via a synthetic import probe
      // so all function bodies, signatures, and return types are validated.
      const match = /^[ \t\r\n]*(?:module|domain)\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (match) {
        let probeName = '__lsp_probe';
        while (trimmed.includes(probeName)) probeName += '_';
        probeRef = match[1] + '.' + probeName;
        parse('program import ' + probeRef + ' return 0', [trimmed]);
      } else {
        parse(trimmed);
      }
    } else {
      check(trimmed);
    }
    return [];
  } catch (err) {
    // Only ignore the synthetic probe MissingExport after the module itself type-checked cleanly.
    if (isPureModule && probeRef &&
        err?.detail?.code === 'MissingExport' &&
        err?.detail?.reference === probeRef) {
      return [];
    }
    return [toLspDiagnostic(fromRunelleFault(err, { file: uri, source: trimmed }))];
  }
}

function createLspServer({ send, onExit } = {}) {
  if (typeof send !== 'function') {
    throw new TypeError('send callback is required');
  }
  const documents = new Map();
  let initialized = false;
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
    }
    documents.set(uri, text);
  }

  function publishDiagnostics(uri, text) {
    const diagnostics = text === null ? [] : diagnoseDocument(uri, text);
    notify('textDocument/publishDiagnostics', { uri, diagnostics });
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
      initialized = true;
      reply(id, {
        capabilities: {
          textDocumentSync: 1,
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
      case 'initialized':
        return;
      case 'shutdown':
        shutdownRequested = true;
        reply(id, null);
        return;
      case 'textDocument/didOpen': {
        const doc = params?.textDocument;
        if (!doc || typeof doc.uri !== 'string' || typeof doc.text !== 'string') return;
        setDocument(doc.uri, doc.text);
        publishDiagnostics(doc.uri, doc.text);
        return;
      }
      case 'textDocument/didChange': {
        const uri = params?.textDocument?.uri;
        const changes = params?.contentChanges;
        if (typeof uri !== 'string' || !Array.isArray(changes) || !changes.length) return;
        const nextText = changes[changes.length - 1]?.text;
        if (typeof nextText !== 'string') return;
        setDocument(uri, nextText);
        publishDiagnostics(uri, nextText);
        return;
      }
      case 'textDocument/didClose': {
        const uri = params?.textDocument?.uri;
        if (typeof uri !== 'string') return;
        documents.delete(uri);
        publishDiagnostics(uri, null);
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
  const server = createLspServer({
    send(payload) {
      stdout.write(encodeMessage(payload));
    },
    onExit(code) {
      if (onExit) onExit(code);
      else process.exit(code);
    },
  });

  const parser = createMessageParser(
    msg => server.handleMessage(msg),
    err => {
      stdout.write(encodeMessage({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: ' + err.message },
      }));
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
