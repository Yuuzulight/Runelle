'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runResult } = require('../runelle/pure');
const { adapt:flat } = require('../lowering/bridge');
const { verify } = require('../compiler/scalar');

// Link fixed sections of trusted compiler text only. Preserve the original
// scalar entry and its exact fuel costs on the parent branch.
const read = file => fs.readFileSync(path.join(__dirname,file),'utf8');
const parser = read('../parser/parser.runelle');
const lowering = read('../lowering/lower.runelle');
function part(text,from,to) {
  const start = from ? text.indexOf(from) : 0;
  const stop = text.indexOf(to);
  if (start < 0 || stop <= start) throw new Error('Compiler layout');
  return text.slice(start,stop);
}
const prefix = [
  part(parser,null,'collection Nodes('), read('types.runelle'),
  part(parser,'fn digit(','fn close('),
  part(parser,'fn number(','fn consume('), read('parse.runelle'),
  part(parser,'fn step(','fn evaluate('),
  part(lowering,'fn span(','fn sumNode('), read('validate.runelle'),
  part(lowering,'fn lower(','fn readInst('),
].join('\n').replace(/\s+/g,' ').replace(/\s*([(){}:,])\s*/g,'$1');
const source = prefix+'return lower(tree())';

// Check the wire format before indexing. The two permitted five-row
// shapes have fixed postorder child IDs. All spans remain in records.
function adapt(records,size) {
  if (!Array.isArray(records) || ![3,5].includes(records.length)) return flat(records,size);
  return adaptRows(records,size,false);
}
function adaptInt32(records,size) {
  return adaptRows(records,size,true);
}
function adaptWide(records,size) {
  return adaptRows(records,size,true,43);
}
function adaptRows(records,size,wide,limit=32) {
  function check(ok) { if (!ok) throw new Error('Invalid lowering'); }
  check(Array.isArray(records) && [1,3,5].includes(records.length));
  check(Number.isInteger(size) && size >= 0 && size <= limit);
  const values = [];
  const stack = [];
  for (const [i,row] of records.entries()) {
    check(Array.isArray(row) && row.length === 7 && [...row].every(Number.isInteger));
    const [op,ty,imm,l,r,start,stop] = row;
    check(ty === 1 && start >= 0 && start < stop && stop <= size);
    if (op === 10) {
      check(l === 0 && r === 0);
      if (wide) check((imm|0) === imm && String(imm).length <= stop-start);
      else check(imm >= 0 && imm <= 999 && stop-start <= 3);
      values.push(['const','Int',imm,[]]);
    } else {
      check((op === 11 || op === 12) && imm === 0 && stack.length >= 2);
      check(r === stack.pop() && l === stack.pop());
      check(start < records[l-1][5] && records[l-1][6] < records[r-1][5] && records[r-1][6] < stop);
      values.push([op === 11 ? 'add' : 'sub','Int',null,[values[l-1],values[r-1]]]);
    }
    stack.push(i+1);
  }
  check(stack.length === 1);
  const ir = [[[],'Int',values.at(-1)]];
  verify(ir);
  return ir;
}

const lengthOf = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),'length').get;
function compile(bytes) {
  const out = runResult(source,bytes,'Output');
  if (out.fault < 0) return { fault:out.fault };
  if (out.fault !== 0) throw new Error('Invalid lowering status');
  const records = out.code.map(n => [n.op,n.ty,n.imm,n.l,n.r,n.start,n.stop]);
  return { records, ir:adapt(records,lengthOf.call(bytes)) };
}
module.exports = { compile, adapt, adaptInt32, adaptWide, prefix, source };
