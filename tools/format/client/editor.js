'use strict';

function endings(text) {
  return (text.match(/\r\n|\r|\n/g) ?? []).join('|');
}

// One in-memory buffer. The transport handles request IDs and diagnostics.
// This client accepts only Runelle's whole-document UTF-16 edit shape.
async function createEditor({ request, notify }, optIn = false) {
  const { capabilities } = await request('initialize',{
    processId:null,rootUri:null,
    capabilities:{general:{positionEncodings:['utf-16']},textDocument:{formatting:{}}},
    initializationOptions:{documentFormatting:optIn === true},
  });
  notify('initialized',{});
  const enabled = optIn === true && capabilities.documentFormattingProvider === true &&
    capabilities.textDocumentSync === 1 && (capabilities.positionEncoding ?? 'utf-16') === 'utf-16';
  let buffer;

  function open(uri,text) {
    if (buffer) throw Error('AlreadyOpen');
    buffer = Object.freeze({uri,text,version:1});
    notify('textDocument/didOpen',{textDocument:{...buffer,languageId:'runelle'}});
  }

  function change(text) {
    const { uri,version } = buffer;
    if (version === 2147483647) throw Error('VersionLimit');
    buffer = Object.freeze({uri,text,version:version+1});
    notify('textDocument/didChange',{
      textDocument:{uri,version:buffer.version},contentChanges:[{text}],
    });
  }

  function close() {
    const { uri } = buffer;
    buffer = undefined;
    notify('textDocument/didClose',{textDocument:{uri}});
  }

  async function format() {
    if (!enabled || !buffer) return 'unavailable';
    const snapshot = buffer;
    const { uri,version,text } = snapshot;
    const edits = await request('textDocument/formatting',{
      textDocument:{uri,version},options:{tabSize:2,insertSpaces:true},
    });
    // Each open/change creates a fresh object, even for identical bytes.
    // No asynchronous work between this check and the in-memory update.
    if (buffer !== snapshot) return 'stale';
    if (!Array.isArray(edits)) return 'invalid';
    if (!edits.length) return 'unchanged';
    const {range,newText} = edits[0] ?? {};
    const lines = text.split(/\r?\n/);
    if (edits.length !== 1 || range?.start?.line !== 0 || range.start.character !== 0 ||
        range.end?.line !== lines.length-1 || range.end.character !== lines.at(-1).length ||
        typeof newText !== 'string' || newText.length > 8192 || !newText.isWellFormed() ||
        endings(newText) !== endings(text) || newText.endsWith('\n') !== text.endsWith('\n'))
      return 'invalid';
    if (text === newText) return 'unchanged';
    change(newText);
    return 'applied';
  }

  return { enabled,open,change,close,format,get buffer() { return buffer; } };
}

module.exports = { createEditor };
