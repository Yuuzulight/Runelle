'use strict';

// Read-only syntax census of the fixed seed-language sources. Count each
// occurrence once, including unreachable code. Never expand calls or loops.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');

function count(file) {
  const source = fs.readFileSync(join(__dirname,file),'ascii');
  const words = source.match(/[a-z]+|Int|[0-9]+|->|[^ \t\r\n]/g);
  const arts = new Set();
  const calls = Object.create(null), recursive = Object.create(null);
  let i=0, current, expressions=0, depth=0, statements=0, discarded=0, earlier=0;
  function take(w) { assert.equal(words[i++],w); }
  function expr(level=1) {
    expressions++;
    depth = Math.max(depth,level);
    if (words[i] === '-') i++;
    const name = words[i++];
    if (/^\d+$/.test(name)) return;
    take('(');
    let args = 0;
    while (words[i] !== ')') {
      if (args++) take(',');
      expr(level+1);
    }
    take(')');
    if (arts.has(name)) {
      assert.equal(args,0);
      if (name === current) recursive[name] = (recursive[name] || 0)+1;
    } else {
      assert.equal(args,({read:0,write:1,get:1,abort:1,put:2,eq:2,lt:2,
        band:2,shr:2,add:2,sub:2,mul:2})[name],name);
      calls[name] = (calls[name] || 0)+1;
    }
    return name;
  }
  function block(outer) {
    take('{');
    while (words[i] !== '}' && words[i] !== 'return') {
      if (words[i] === 'while' || words[i] === 'if') {
        const branch = words[i++];
        expr(); block(false);
        if (branch === 'if') { take('else'); block(false); }
      } else {
        statements++;
        const name = expr();
        if (arts.has(name)) {
          discarded++;
          if (current !== name) earlier++;
        }
      }
    }
    if (outer) { take('return'); expr(); }
    take('}');
  }
  take('system');
  while (i < words.length) {
    take('art'); current = words[i++];
    assert(!arts.has(current) && /^[a-z]{1,6}$/.test(current));
    arts.add(current);
    take('('); take(')'); take('->'); take('Int'); block(true);
  }
  assert(arts.has('main'));
  const tokens = w => words.filter(x => x === w).length;
  return {file,bytes:source.length,arts:arts.size,expressions,depth,statements,discarded,earlier,
    branches:tokens('if'),loops:tokens('while'),binds:tokens('bind'),repeat:tokens('repeat'),
    recursive,calls};
}

const files = ['parse.runelle','root.runelle','../../../bootstrap/compiler.runelle','../../../bootstrap/pack.runelle'];
function inventory() { return files.map(count); }
if (require.main === module) console.log(JSON.stringify(inventory(),null,2));
module.exports = {inventory};
