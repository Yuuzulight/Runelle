'use strict';

const fs = require('node:fs');
const { isUtf8 } = require('node:buffer');
const { isDeepStrictEqual } = require('node:util');
const { tokenize, check } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const { parse } = require('../../runelle/pure');
const { MAX_MODULES } = require('../../runelle/modules');

const limit = 8192;
const usage = 'Usage: node tools/format [--check] [--library] ENTRY [LIBRARY ...]';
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
  let depth = 0, index = 0, units = 0;
  const literal = /"(?:\\[^\r\n]|[^"\\\r\n])*"/y;
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i];
    let offset = 0, output = '', previous;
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
      if (closes.has(word)) depth--;
      if (depth < 0) throw Error('UnsupportedSyntax');
      if (!previous) {
        const indent = depth + (depth === 0 && clauses.has(word) ? 1 : 0);
        output = '  '.repeat(indent);
      } else output += gap(previous,word);
      output += raw;
      if (opens.has(word)) depth++;
      previous = word;
    }
    if (!/^[ \t]*$/.test(line.slice(offset))) throw Error('UnsupportedSyntax');
    units += output.length + (lines[i+1]?.length || 0);
    if (units > limit) throw Error('FormattedSourceLimit');
    lines[i] = output;
  }
  if (index !== tokens.length || depth !== 0) throw Error('UnsupportedSyntax');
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

function read(file) {
  if (!fs.lstatSync(file).isFile()) throw Error('File');
  const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    if (!fs.fstatSync(fd).isFile()) throw Error('File');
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
    return text;
  } finally { fs.closeSync(fd); }
}

function formatFiles(argv, help = usage) {
  const args = argv.slice();
  const flags = new Set();
  while (args[0]?.startsWith('-')) {
    const flag = args.shift();
    if (!['--check','--library'].includes(flag) || flags.has(flag)) throw Error(help);
    flags.add(flag);
  }
  const library = flags.has('--library');
  if (args.length < (library ? 2 : 1) || args.length > MAX_MODULES+1 ||
      args.some(arg=>!arg || arg.startsWith('-'))) throw Error(help);
  const [entry,...libs] = args.map(read);
  const output = format(entry,libs,library);
  return { output, check:flags.has('--check'), changed:output !== (library ? libs[0] : entry) };
}

function main(args) {
  const { output, check, changed } = formatFiles(args);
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
