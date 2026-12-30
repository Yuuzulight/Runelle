'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const { isDeepStrictEqual } = require('node:util');
const { tokenize, check } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const { parse } = require('../../runelle/pure');
const { MAX_MODULES } = require('../../runelle/modules');

const limit = 8192;
const usage = 'Usage: node tools/format [--check | --write] [--library] ENTRY [LIBRARY ...]';
const opens = new Set(['{', '(', '[', '<']);
const closes = new Set(['}', ')', ']', '>']);
const tightLeft = new Set(['(', ')', '<', '>', ']', '.', ',', ':', ';', '?']);
const tightRight = new Set(['(', '<', '[', '.', '&', '-']);
const clauses = new Set(['geis', 'requires', 'ensures']);

function gap(previous, word) {
  if (word === '(' && previous === 'match') return ' ';
  return tightLeft.has(word) || tightRight.has(previous) ? '' : ' ';
}

// Recover spelling from the checked source. tokenizePure masks literals,
// so decoded template parts cannot be used to reconstruct their escapes.
function layout(source, tokens) {
  const lines = source.split(/(\r?\n)/);
  const indents = [];
  let index = 0, units = 0;
  const literal = /"(?:\\[^\r\n]|[^"\\\r\n])*"/y;
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i];
    let offset = 0, output = '', previous;
    let indent = (indents.at(-1) ?? -1) + 1;
    while (index < tokens.length && tokens[index].line === i/2 + 1) {
      const { word, template } = tokens[index++];
      while (line[offset] === ' ' || line[offset] === '\t') offset++;
      let raw = word;
      if (template) {
        literal.lastIndex = offset;
        raw = literal.exec(line)?.[0];
      }
      if (!raw || !line.startsWith(raw,offset)) throw Error('UnsupportedSyntax');
      offset += raw.length;
      // Store each opener's indentation so a multiline call in a
      // contract closes at the clause's indentation, even at top level.
      if (closes.has(word)) {
        indent = indents.pop();
        if (indent === undefined) throw Error('UnsupportedSyntax');
      }
      if (!previous) {
        if (word === '.' || (!indents.length && clauses.has(word))) indent++;
        output = '  '.repeat(indent);
      } else output += gap(previous,word);
      output += raw;
      if (opens.has(word)) {
        if (word === '{' && !indents.length) indent = 0;
        indents.push(indent++);
      }
      previous = word;
    }
    if (!/^[ \t]*$/.test(line.slice(offset))) throw Error('UnsupportedSyntax');
    units += output.length + (lines[i+1]?.length || 0);
    if (units > limit) throw Error('FormattedSourceLimit');
    lines[i] = output;
  }
  if (index !== tokens.length || indents.length !== 0) throw Error('UnsupportedSyntax');
  return lines.join('');
}

function format(entry, libraries = [], library = false) {
  if (libraries.length > MAX_MODULES || (library && !libraries.length)) throw Error(usage);
  const pure = /^[ \t\r\n]*(?:program|system)\b/.test(entry);
  if (!pure && libraries.length) throw Error('UnsupportedSyntax');
  const inspect = (source,libs) => pure ? parse(source,libs) : check(source);
  const before = inspect(entry,libraries);
  const selected = library ? libraries[0] : entry;
  const scan = pure ? tokenizePure : tokenize;
  const original = scan(selected);
  const output = layout(selected,original.tokens);
  const after = library ? inspect(entry,[output,...libraries.slice(1)]) : inspect(output,libraries);
  const next = scan(output);
  if (!isDeepStrictEqual(original,next) || !isDeepStrictEqual(before,after) ||
      layout(output,next.tokens) !== output) throw Error('FormatMismatch');
  return output;
}

const statOptions = { bigint:true };
const windows = process.platform === 'win32';

function writePath(file) {
  const parts = file.split(windows ? /[\\/]/ : '/');
  if (parts.includes('..') || ['', '.'].includes(parts.at(-1))) throw Error('File');
  if (windows) {
    // Local drive paths only. Reject namespaces, alternate streams and
    // components that Windows silently trims or treats as device names.
    if (/^[\\/]{2}|^[a-z]:(?![\\/])/i.test(file)) throw Error('File');
    if (/^[a-z]:$/i.test(parts[0])) parts.shift();
    if (parts.some(part=>part !== '.' && (/:|[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)))) throw Error('File');
  }
  const absolute = path.resolve(file);
  // Walk links without expanding ordinary Windows short names.
  if (path.relative(absolute,fs.realpathSync(absolute)) !== '') throw Error('File');
  return absolute;
}

function identity({dev,ino}) { return {dev,ino}; }

function version({dev,ino,uid,gid,mode,nlink,size,mtimeNs,ctimeNs}) {
  return {dev,ino,uid,gid,mode,nlink,size,mtimeNs,ctimeNs};
}

function requireSame(before,after) {
  if (!isDeepStrictEqual(before,after)) throw Error('SourceChanged');
}

function read(file,guard) {
  if (guard) file = writePath(file);
  const info = fs.lstatSync(file,statOptions);
  if (!info.isFile()) throw Error('File');
  const directory = guard && identity(fs.lstatSync(path.dirname(file),statOptions));
  const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NONBLOCK |
    (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd,statOptions);
    if (!opened.isFile()) throw Error('File');
    if (guard) requireSame(version(info),version(opened));
    const data = Buffer.alloc(32769);
    let size = 0;
    while (size < data.length) {
      const n = fs.readSync(fd,data,size,data.length-size,null);
      if (!n) break;
      size += n;
    }
    if (size === data.length) throw Error('Source');
    const bytes = data.subarray(0,size);
    if (!isUtf8(bytes)) throw Error('InvalidUtf8');
    const text = bytes.toString('utf8');
    if (text.length > limit) throw Error('Source');
    if (guard) requireSame(version(info),version(fs.fstatSync(fd,statOptions)));
    return {file,text,directory,info:version(info)};
  } finally { fs.closeSync(fd); }
}

function recheck(source) {
  let current;
  try { current = read(source.file,true); }
  catch { throw Error('SourceChanged'); }
  requireSame(source,current);
  requireSame(source.info,version(fs.lstatSync(source.file,statOptions)));
}

function writable({mode,nlink}) {
  if (nlink !== 1n || !(mode & 0o222n) || (mode & 0o7000n)) throw Error('File');
}

// The final comparison and rename are separate operations. Use a trusted
// directory and a single writer. Never unlink a substituted temporary file.
function replaceSource(source, graph, output) {
  const {file,info,directory} = source;
  recheck(source);
  const temp = path.join(path.dirname(file), '.runelle-' + randomUUID() + '.tmp');
  const mode = Number(info.mode & 0o777n);
  const fd = fs.openSync(temp,'wx',mode);
  let created, staged;
  try {
    try {
      created = identity(fs.fstatSync(fd,statOptions));
      fs.writeFileSync(fd,output);
      if (!windows && (fs.fstatSync(fd).mode & 0o777) !== mode) {
        // Never chmod by pathname if the descriptor API is unavailable.
        try { fs.fchmodSync(fd,mode); }
        catch { throw Error('UnsupportedMetadata'); }
      }
      staged = version(fs.fstatSync(fd,statOptions));
      if (staged.uid !== info.uid || staged.gid !== info.gid ||
          staged.mode !== info.mode || staged.nlink !== 1n) throw Error('UnsupportedMetadata');
    } finally { fs.closeSync(fd); }
    // Windows may finalize write timestamps only when the handle closes.
    const closed = version(fs.lstatSync(temp,statOptions));
    if (windows) staged = {...staged,mtimeNs:closed.mtimeNs,ctimeNs:closed.ctimeNs};
    requireSame(staged,closed);
    for (const unit of graph) if (unit !== source) recheck(unit);
    recheck({file:temp,info:staged,directory,text:output});
    recheck(source);
    fs.renameSync(temp,file);
  } catch (error) {
    const current = fs.lstatSync(temp,{...statOptions,throwIfNoEntry:false});
    if (current && isDeepStrictEqual(created,identity(current))) fs.unlinkSync(temp);
    throw error;
  }
}

function formatFiles(argv, help = usage) {
  const args = argv.slice();
  const flags = new Set();
  while (args[0]?.startsWith('-')) {
    const flag = args.shift();
    if (!['--check','--write','--library'].includes(flag) || flags.has(flag)) throw Error(help);
    flags.add(flag);
  }
  const write = flags.has('--write');
  if (write && flags.has('--check')) throw Error(help);
  const library = flags.has('--library');
  if (args.length < (library ? 2 : 1) || args.length > MAX_MODULES+1 ||
      args.some(arg=>!arg || arg.startsWith('-'))) throw Error(help);
  const graph = args.map(file=>read(file,write));
  const selected = graph[library ? 1 : 0];
  if (write) writable(selected.info);
  const [entry,...libs] = graph.map(unit=>unit.text);
  const output = format(entry,libs,library);
  const changed = output !== selected.text;
  if (write && changed) replaceSource(selected,graph,output);
  return { output, check:flags.has('--check'), write, changed };
}

function main(args) {
  const { output, check, write, changed } = formatFiles(args);
  if (write) return;
  if (!check) return process.stdout.write(output);
  if (changed) {
    console.error('NeedsFormatting');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    const d = error.detail;
    console.error(d ? d.code + (d.line ? ' at line '+d.line : '') : error.code || error.message);
    process.exitCode = 2;
  }
}

module.exports = { format, formatFiles };
