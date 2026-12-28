'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runResult } = require('../runelle/pure');
const { adaptInt32:adapt } = require('../nested/bridge');

// Link only fixed trusted compiler fragments. Input never enters source text.
const read = name => fs.readFileSync(path.join(__dirname,name),'utf8');
const p = read('../parser/parser.runelle');
const l = read('../lowering/lower.runelle');
function part(text,from,to) {
  const start = from ? text.indexOf(from) : 0;
  const end = text.indexOf(to);
  if (start < 0 || end <= start) throw new Error('Compiler layout');
  return text.slice(start,end);
}
const prefix = [
  part(p,null,'collection Nodes('),read('../nested/types.runelle'),read('types.runelle'),
  part(p,'fn digit(','fn advance('),part(p,'fn pack(','fn resume('),
  part(p,'fn width(','fn decimal('),part(p,'fn store(','fn close('),
  read('literal.runelle'),read('../nested/parse.runelle'),
  part(l,'fn span(','fn literal('),read('step.runelle'),
  part(p,'fn resultOf(','fn evaluate('),part(l,'fn ordered(','fn sumNode('),
  read('../nested/validate.runelle'),part(l,'fn lower(','fn readInst('),
].join('\n').replace(/\s+/g,' ').replace(/\s*([(){}:,])\s*/g,'$1');
const source = prefix+'return lower(tree())';
const lengthOf = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),'length').get;

function compile(bytes) {
  const out = runResult(source,bytes,'Output');
  if (out.fault < 0) return { fault:out.fault };
  if (out.fault !== 0) throw new Error('Invalid lowering status');
  const records = out.code.map(n => [n.op,n.ty,n.imm,n.l,n.r,n.start,n.stop]);
  return { records, ir:adapt(records,lengthOf.call(bytes)) };
}
module.exports = { compile, adapt, prefix, source };
