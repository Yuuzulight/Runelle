'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runResult } = require('../runelle/pure');
const { adaptWide:adapt } = require('../nested/bridge');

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
const calls = read('../nested/parse.runelle');
const prefix = [
  part(p,null,'collection Tokens('),part(p,'struct Node(','collection Nodes('),
  read('../nested/types.runelle'),read('../int32/types.runelle'),read('types.runelle'),
  part(p,'fn digit(','fn words('),part(p,'fn pack(','fn append('),
  part(p,'fn width(','fn decimal('),part(p,'fn store(','fn close('),
  read('../int32/literal.runelle'),part(calls,null,'fn enter('),
  part(calls,'fn left(','fn finishCall('),read('calls.runelle'),
  calls.slice(calls.indexOf('fn consume(')),
  part(l,'fn span(','fn literal('),read('../int32/step.runelle'),read('scan.runelle'),
  part(l,'fn ordered(','fn sumNode('),read('../nested/validate.runelle'),
  part(l,'fn lower(','fn readInst('),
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
