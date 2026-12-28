'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { types } = require('node:util');
const { run, MAX_BYTES } = require('../runelle/pure');
const { verify } = require('../compiler/scalar');

// Link trusted compiler text only. Input is always passed separately to run.
const read = name => fs.readFileSync(path.join(__dirname,name),'utf8');
const parser = read('../parser/parser.runelle');
const decl = parser.indexOf('fn digit(');
const end = parser.indexOf('fn evaluate(');
if (decl < 0 || end <= decl) throw new Error('Parser layout');
const prefix = [
  parser.slice(0,decl), read('types.runelle'),
  parser.slice(decl,end), read('lower.runelle'),
].join('\n').replace(/\s+/g,' ').replace(/\s*([(){}:,])\s*/g,'$1');

function adapt(records,size) {
  const requireValid = ok => { if (!ok) throw new Error('Invalid lowering'); };
  requireValid(Number.isInteger(size) && size >= 0 && size <= 32);
  requireValid(Array.isArray(records) && [1,3].includes(records.length));
  const values = [];
  for (const [i,row] of records.entries()) {
    requireValid(Array.isArray(row) && row.length === 7);
    const [op,ty,imm,l,r,start,stop] = row;
    requireValid([...row].every(Number.isInteger) && ty === 1);
    requireValid(start >= 0 && start < stop && stop <= size);
    if (i < 2) {
      requireValid(op === 10 && l === 0 && r === 0 && imm >= 0 && imm <= 999 && stop-start <= 3);
      values.push(['const','Int',imm,[]]);
    } else {
      requireValid(op === 11 && imm === 0 && l === 1 && r === 2);
      requireValid(start < records[0][5] && records[0][6] < records[1][5] && records[1][6] < stop);
      values.push(['add','Int',null,[values[l-1],values[r-1]]]);
    }
  }
  const ir = [[[],'Int',values.at(-1)]];
  verify(ir);
  return ir;
}

function compile(bytes) {
  // Keep one bounded snapshot across all scalar queries.
  if (!types.isUint8Array(bytes)) throw new Error('InputType');
  const proto = Object.getPrototypeOf(Uint8Array.prototype);
  const get = key => Object.getOwnPropertyDescriptor(proto,key).get.call(bytes);
  if (types.isSharedArrayBuffer(get('buffer'))) throw new Error('InputType');
  const size = get('length');
  if (size > MAX_BYTES) throw new Error('InputLimit');
  const snapshot = new Uint8Array(size);
  snapshot.set(bytes);
  const query = (id,f) => run(prefix+'return inspect(lower(tree()),'+id+','+f+')',snapshot);
  const count = query(0,0);
  if (count < 0) return { fault:count };
  if (count !== 1 && count !== 3) throw new Error('Invalid count');
  const records = Array.from({length:count},(_,i) =>
    Array.from({length:7},(_,j) => query(i+1,j+1)));
  return { records, ir:adapt(records,size) };
}

module.exports = { compile, adapt, prefix };
