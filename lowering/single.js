'use strict';

const { runResult } = require('../runelle/pure');
const { prefix, adapt } = require('./bridge');

// Only trusted compiler text is linked here. The caller supplies raw bytes.
const source = prefix + 'return lower(tree())';
const lengthOf = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),'length').get;

function compile(bytes) {
  const output = runResult(source,bytes,'Output');
  if (output.fault < 0) return { fault:output.fault };
  if (output.fault !== 0) throw new Error('Invalid lowering status');
  // Preserve the reference wire order. All opcodes, types, operands and
  // spans were produced by the Runelle fold before detachment.
  const records = output.code.map(n => [n.op,n.ty,n.imm,n.l,n.r,n.start,n.stop]);
  return { records, ir:adapt(records,lengthOf.call(bytes)) };
}

module.exports = { compile, source };
