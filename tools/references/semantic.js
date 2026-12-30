'use strict';

const {Fault,checkForEditor} = require('../../runelle/check');
const {parseForEditor} = require('../../runelle/pure');
const {tokenizePure} = require('../../runelle/strings');
const {positionedTokens} = require('../token-positions');

const legend = {
  tokenTypes:['keyword','function','struct','type','parameter','property','variable','string','number'],
  tokenModifiers:['declaration'],
};
const identifier = /^[A-Za-z_]\w*$/;
const operators = new Set(['add','sub','mul','div','lt','eq','not']);
const keywords = new Set(['if','else','return','repeat','generate','geis','ensures']);

// Classification runs only on accepted units. Let checked binding identities
// override spelling, including parameters and fields literally named geis.
function spell(text,words,tags,uses) {
  const unit = parseForEditor(text,[],null,uses);
  if (unit.hasInput || unit.hasTraits || unit.hasGenerics ||
      [...unit.data.values()].some(t=>t.kind !== 'struct')) return false;
  tags[0] = 'keyword';
  let i = 1;
  const weaves = words[i] === 'weaves';
  if (weaves || unit.hasWards) tags[i++] = 'keyword';
  if (unit.hasStrings) tags[i++] = 'keyword';
  const constants = new Set();
  while (words[i] === 'rune' || words[i] === 'const') {
    tags[i] = 'keyword';
    constants.add(words[i+1]);
    tags[i+1] = 'variable!';
    tags[i+3] = 'type';
    i = words.indexOf(';',i)+1;
    if (!i) return false;
  }
  // An unlinked constant with a contextual name is ambiguous in this
  // lightweight view. Leave the unit to ordinary editor highlighting.
  for (const name of constants) if (keywords.has(name) || name === 'invoke') return false;

  for (;i<words.length;i++) {
    const word = words[i];
    const form = word === 'form' || word === 'struct';
    const weave = weaves && word === 'weave';
    if (!(form || weave || word === 'fn' || word === 'art') ||
        !identifier.test(words[i+1]) || words[i+2] !== '(') continue;
    tags[i] = 'keyword';
    tags[i+1] = form ? 'struct!' : 'function!';
    i += 3;
    while (i < words.length && words[i] !== ')') {
      tags[i] = form ? 'property!' : 'parameter!';
      tags[i+2] = unit.data.has(words[i+2]) ? 'struct' : 'type';
      i += 3;
      if (words[i] === ',') i++;
    }
    if (!form) tags[i+2] = unit.data.has(words[i+2]) ? 'struct' : 'type';
    if (weave) {
      // A checked weave has a nonempty sequence of named stages.
      for (let stage = i+4; stage<words.length; stage+=2) {
        tags[stage] = 'function';
        if (words[stage+1] === ';') break;
      }
    }
  }
  for (const [use,decl] of uses) {
    if (!tags[decl]) return false;
    tags[use] = tags[decl].replace('!','');
  }
  for (const [j,word] of words.entries()) {
    if (tags[j]) continue;
    const next = words[j+1];
    if (unit.functions.has(word) && (next === '(' || (next === ')' && words[j-1] === ',')))
      tags[j] = 'function';
    else if (unit.data.has(word) && next === '(') tags[j] = 'struct';
    else if (operators.has(word)) tags[j] = 'function';
    else if (constants.has(word) || word === 'result') tags[j] = 'variable';
    else if (unit.hasWards && word === 'ward' && next === '[') tags[j] = 'keyword';
    else if (keywords.has(word) || (word === 'invoke' && words[j+2] === '(')) tags[j] = 'keyword';
  }
  return true;
}

function job(text,words,tags,uses) {
  checkForEditor(text,uses);
  const names = new Set();
  for (const [i,word] of words.entries()) {
    if (tags[i]) continue;
    if (['art','fn','job'].includes(word) && words[i+2] === '(') {
      tags[i] = 'keyword';
      tags[i+1] = 'function!';
      names.add(words[i+1]);
    } else if (['bind','let'].includes(word) && words[i+2] === '=') {
      tags[i] = 'keyword';
      tags[i+1] = 'variable!';
    } else if (words[i+1] === ':') tags[i] = 'parameter!';
    else if (words[i-1] === '=' && names.has(word) && words[i+1] === '(') tags[i] = 'function';
    else if (['return','move','await','release','drop','parallel','limit','authority'].includes(word))
      tags[i] = 'keyword';
  }
  for (const [use,decl] of uses) tags[use] = tags[decl].replace('!','');
  return true;
}

function full(doc,buffers) {
  const buffer = buffers.get(doc?.uri);
  if (!buffer?.current || ('version' in doc && doc.version !== buffer.version)) return null;
  const {text} = buffer;
  if (text.length > 8192 || /\r(?!\n)/.test(text)) return null;
  try {
    const raw = tokenizePure(text).tokens;
    const words = raw.map(t=>t.word);
    const classify = words[0] === 'system' ? spell : job;
    const tags = [];
    if (!classify(text,words,tags,new Map())) return null;
    const tokens = [...positionedTokens(text,raw)];
    const data = [];
    let line = 0, column = 0;
    for (const [i,{start,word}] of tokens.entries()) {
      let length = word.length, tag = tags[i];
      if (raw[i].template) {
        // The scanner masks strings. Use the original UTF-16 span including
        // quotes and escapes, excluding whitespace before the next token.
        const end = tokens[i+1]?.start.offset ?? text.length;
        length = text.slice(start.offset,end).trimEnd().length;
        tag = 'string';
      } else if (/^\d/.test(word)) tag = 'number';
      if (!tag) continue;
      const row = start.line-1, col = start.column-1;
      const type = legend.tokenTypes.indexOf(tag.replace('!',''));
      data.push(row-line,row === line ? col-column : col,length,type,Number(tag.endsWith('!')));
      line = row;
      column = col;
    }
    return {data};
  } catch (error) {
    if (error instanceof Fault) return null;
    throw error;
  }
}

module.exports = {legend,full};
