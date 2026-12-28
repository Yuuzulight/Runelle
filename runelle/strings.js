'use strict';

const { tokenize, Fault } = require('./check');
const MAX_TEXT = 4096;
const escapes = new Map([['n','\n'],['t','\t'],['r','\r'],['"','"'],['\\','\\'],['$','$']]);

// Only pure source opts in. Preserve token boundaries and line locations
// by masking each single-line literal except its opening quote.
function tokenizePure(source) {
  if (typeof source !== 'string' || source.length > 8192) throw new Fault('Source');
  const header = /^\s*(?:(?:program|system)(?:\s+input\s+Bytes)?|(?:module|domain)\s+([A-Za-z_]\w*))\s+strings\b/.exec(source);
  if (!header)
    return tokenize(source);
  const templates = [];
  const masked = source.split('');
  let line = 1;
  function fail(code) {
    const error = new Fault(code,line);
    if (header[1]) error.detail.module = header[1];
    throw error;
  }
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') line++;
    if (source[i] !== '"') continue;
    const start = i;
    const names = [], parts = [];
    let bytes = 0, text = '';
    while (++i < source.length && source[i] !== '"') {
      let cp = source.codePointAt(i);
      if (cp < 32 || cp === 127) fail('StringControl');
      if (source[i] === '\\') {
        const key = source[++i];
        if (key === 'u') {
          const match = /^\{([0-9a-fA-F]{1,6})\}/.exec(source.slice(i+1,i+9));
          if (!match) fail('StringEscape');
          cp = Number.parseInt(match[1],16);
          i += match[0].length;
        } else {
          if (!escapes.has(key)) fail('StringEscape');
          cp = escapes.get(key).codePointAt(0);
        }
      } else if (source[i] === '$' && source[i+1] === '{') {
        if (names.length >= 32) fail('StringHoles');
        const begin = i+2;
        const end = source.indexOf('}',begin);
        if (end < 0) fail('Interpolation');
        const name = source.slice(begin,end);
        if (!/^[A-Za-z_]\w*$/.test(name)) fail('Interpolation');
        names.push(name);
        parts.push(text);
        text = '';
        i = end;
        continue;
      } else if (cp > 0xffff) i++;
      if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) fail('StringUnicode');
      bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      if (bytes > MAX_TEXT) fail('StringLimit');
      text += String.fromCodePoint(cp);
    }
    if (i === source.length) fail('StringEnd');
    parts.push(text);
    templates.push({names,parts,bytes});
    masked.fill(' ',start+1,i+1);
  }
  const unit = tokenize(masked.join(''));
  let index = 0;
  for (const token of unit.tokens)
    if (token.word === '"') token.template = templates[index++];
  return unit;
}

// Decimal width includes the minus sign and requires no temporary string.
function width(type,value) {
  if (type === 'Bool') return value ? 4 : 5;
  let digits = value < 0 ? 2 : 1;
  for (let n = Math.abs(value); n >= 10; n = Math.trunc(n/10)) digits++;
  return digits;
}

function render(n,values) {
  const output = [n.parts[0]];
  for (let i = 0; i < values.length; i++) {
    const value = n.args[i].type === 'Bool' ? Boolean(values[i]) : values[i];
    output.push(String(value), n.parts[i+1]);
  }
  return output.join('');
}

module.exports = { tokenizePure, width, render, MAX_TEXT };
