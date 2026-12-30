'use strict';

const { MAX_TEXT, alignUp, packElf, packElfMulti } = require('./elf');
const { AsmX64Avx2, GPR, XMM, YMM, CC } = require('./asm-x64-avx2');
const {
  FAULT_OVERFLOW,
  FAULT_LIMIT,
  FAULT_BOUNDS,
  INT32_MAX,
  emitCheckedAddI32Avx2,
  emitCheckedSumI32Avx2,
  emitCheckedDotI32Avx2,
  emitBytesScanJsonAvx2,
  buildAllKernels,
} = require('./kernels');

function buildSimdElf() {
  const { text, symbols } = buildAllKernels();
  const object = packElfMulti(text, symbols);
  return { text, symbols, object };
}

function buildKernelElf(emitter) {
  const asm = new AsmX64Avx2();
  const sym = emitter(asm);
  const text = asm.finalize();
  return { text, symbols: [sym], object: packElf(text, sym.name) };
}

module.exports = {
  MAX_TEXT,
  alignUp,
  packElf,
  packElfMulti,
  AsmX64Avx2,
  GPR,
  XMM,
  YMM,
  CC,
  FAULT_OVERFLOW,
  FAULT_LIMIT,
  FAULT_BOUNDS,
  INT32_MAX,
  emitCheckedAddI32Avx2,
  emitCheckedSumI32Avx2,
  emitCheckedDotI32Avx2,
  emitBytesScanJsonAvx2,
  buildAllKernels,
  buildSimdElf,
  buildKernelElf,
};
