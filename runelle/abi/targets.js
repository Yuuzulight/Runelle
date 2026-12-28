'use strict';

const { Fault } = require('../check');

const FFI_ERROR_CODES = Object.freeze({
  FFI_OK: 0,
  FFI_RAW_POINTER_FORBIDDEN: 1,
  FFI_LENGTH_EXCEEDED: 2,
  FFI_TYPE_MISMATCH: 3,
  FFI_RANGE_ERROR: 4,
  FFI_FLOAT_NONFINITE: 5,
  FFI_INVALID_UTF8: 6,
  FFI_INTERIOR_NUL: 7,
  FFI_ALIGNMENT_ERROR: 8,
  FFI_SHARED_BUFFER_FORBIDDEN: 9,
  FFI_VARIADIC_FORBIDDEN: 10,
  FFI_CONTRACT_VIOLATION: 11,
  FFI_BUDGET_EXCEEDED: 12,
  FFI_ALIASING_VIOLATION: 13,
  FFI_UNKNOWN_TARGET: 14,
});

const FFI_ERROR_NAMES = Object.freeze(
  Object.fromEntries(Object.entries(FFI_ERROR_CODES).map(([k, v]) => [v, k])),
);

class FfiFault extends Fault {
  constructor(symbol, detail = {}) {
    const code = FFI_ERROR_CODES[symbol] ?? FFI_ERROR_CODES.FFI_CONTRACT_VIOLATION;
    super(symbol, detail.line);
    this.errno = code;
    this.symbol = symbol;
    this.detail = { code: symbol, errno: code, ...detail };
  }
}

const ABI_TARGETS = Object.freeze({
  'arm64-apple-darwin': Object.freeze({
    triple: 'arm64-apple-darwin',
    arch: 'arm64',
    os: 'darwin',
    posix: true,
    abi: 'AAPCS64-Darwin',
    endianness: 'little',
    pointerSize: 8,
    pointerAlign: 8,
    sizeTSize: 8,
    sizeTAlign: 8,
    stackAlign: 16,
    redZoneBytes: 128,
    maxNaturalAlign: 16,
    cTypes: Object.freeze({
      bool: Object.freeze({ size: 1, align: 1 }),
      char: Object.freeze({ size: 1, align: 1 }),
      short: Object.freeze({ size: 2, align: 2 }),
      int: Object.freeze({ size: 4, align: 4 }),
      long: Object.freeze({ size: 8, align: 8 }),
      'long long': Object.freeze({ size: 8, align: 8 }),
      size_t: Object.freeze({ size: 8, align: 8 }),
      ssize_t: Object.freeze({ size: 8, align: 8 }),
      intptr_t: Object.freeze({ size: 8, align: 8 }),
      uintptr_t: Object.freeze({ size: 8, align: 8 }),
      float: Object.freeze({ size: 4, align: 4 }),
      double: Object.freeze({ size: 8, align: 8 }),
      'long double': Object.freeze({ size: 8, align: 8 }),
    }),
    callingConvention: Object.freeze({
      name: 'AAPCS64-Darwin',
      intArgRegs: Object.freeze(['x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7']),
      floatArgRegs: Object.freeze(['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7']),
      intRetRegs: Object.freeze(['x0', 'x1']),
      floatRetRegs: Object.freeze(['v0', 'v1', 'v2', 'v3']),
      indirectReturnReg: 'x8',
      calleeSavedInt: Object.freeze(['x19', 'x20', 'x21', 'x22', 'x23', 'x24', 'x25', 'x26', 'x27', 'x28', 'x29', 'x30']),
      calleeSavedFloat: Object.freeze(['v8', 'v9', 'v10', 'v11', 'v12', 'v13', 'v14', 'v15']),
      maxDirectAggregateBytes: 16,
      supportsHfa: true,
      maxHfaElements: 4,
      stackSlotPacking: 'darwin-natural',
      variadicSupported: false,
    }),
  }),

  'x86_64-unknown-linux-gnu': Object.freeze({
    triple: 'x86_64-unknown-linux-gnu',
    arch: 'x86_64',
    os: 'linux',
    posix: true,
    abi: 'SysV-AMD64',
    endianness: 'little',
    pointerSize: 8,
    pointerAlign: 8,
    sizeTSize: 8,
    sizeTAlign: 8,
    stackAlign: 16,
    redZoneBytes: 128,
    maxNaturalAlign: 16,
    cTypes: Object.freeze({
      bool: Object.freeze({ size: 1, align: 1 }),
      char: Object.freeze({ size: 1, align: 1 }),
      short: Object.freeze({ size: 2, align: 2 }),
      int: Object.freeze({ size: 4, align: 4 }),
      long: Object.freeze({ size: 8, align: 8 }),
      'long long': Object.freeze({ size: 8, align: 8 }),
      size_t: Object.freeze({ size: 8, align: 8 }),
      ssize_t: Object.freeze({ size: 8, align: 8 }),
      intptr_t: Object.freeze({ size: 8, align: 8 }),
      uintptr_t: Object.freeze({ size: 8, align: 8 }),
      float: Object.freeze({ size: 4, align: 4 }),
      double: Object.freeze({ size: 8, align: 8 }),
      'long double': Object.freeze({ size: 16, align: 16 }),
    }),
    callingConvention: Object.freeze({
      name: 'SysV-AMD64',
      intArgRegs: Object.freeze(['rdi', 'rsi', 'rdx', 'rcx', 'r8', 'r9']),
      floatArgRegs: Object.freeze(['xmm0', 'xmm1', 'xmm2', 'xmm3', 'xmm4', 'xmm5', 'xmm6', 'xmm7']),
      intRetRegs: Object.freeze(['rax', 'rdx']),
      floatRetRegs: Object.freeze(['xmm0', 'xmm1']),
      indirectReturnReg: 'rdi',
      calleeSavedInt: Object.freeze(['rbx', 'rbp', 'r12', 'r13', 'r14', 'r15']),
      calleeSavedFloat: Object.freeze([]),
      maxDirectAggregateBytes: 16,
      supportsHfa: false,
      maxHfaElements: 0,
      stackSlotPacking: '8-byte-slot',
      variadicSupported: false,
    }),
  }),

  'wasm32-unknown-unknown': Object.freeze({
    triple: 'wasm32-unknown-unknown',
    arch: 'wasm32',
    os: 'unknown',
    posix: false,
    abi: 'wasm32-c',
    endianness: 'little',
    pointerSize: 4,
    pointerAlign: 4,
    sizeTSize: 4,
    sizeTAlign: 4,
    stackAlign: 16,
    redZoneBytes: 0,
    maxNaturalAlign: 16,
    cTypes: Object.freeze({
      bool: Object.freeze({ size: 1, align: 1 }),
      char: Object.freeze({ size: 1, align: 1 }),
      short: Object.freeze({ size: 2, align: 2 }),
      int: Object.freeze({ size: 4, align: 4 }),
      long: Object.freeze({ size: 4, align: 4 }),
      'long long': Object.freeze({ size: 8, align: 8 }),
      size_t: Object.freeze({ size: 4, align: 4 }),
      ssize_t: Object.freeze({ size: 4, align: 4 }),
      intptr_t: Object.freeze({ size: 4, align: 4 }),
      uintptr_t: Object.freeze({ size: 4, align: 4 }),
      float: Object.freeze({ size: 4, align: 4 }),
      double: Object.freeze({ size: 8, align: 8 }),
      'long double': Object.freeze({ size: 16, align: 16 }),
    }),
    callingConvention: Object.freeze({
      name: 'wasm32-c',
      intArgRegs: Object.freeze([]),
      floatArgRegs: Object.freeze([]),
      intRetRegs: Object.freeze([]),
      floatRetRegs: Object.freeze([]),
      indirectReturnReg: null,
      calleeSavedInt: Object.freeze([]),
      calleeSavedFloat: Object.freeze([]),
      maxDirectAggregateBytes: 0,
      supportsHfa: false,
      maxHfaElements: 0,
      stackSlotPacking: 'linear-stack',
      variadicSupported: false,
    }),
  }),
});

function getAbiTarget(triple) {
  if (typeof triple !== 'string' || !Object.hasOwn(ABI_TARGETS, triple)) {
    throw new FfiFault('FFI_UNKNOWN_TARGET', { target: triple });
  }
  return ABI_TARGETS[triple];
}

function getHostTargetTriple() {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'arm64-apple-darwin';
  if (process.platform === 'linux' && process.arch === 'x64') return 'x86_64-unknown-linux-gnu';
  return 'arm64-apple-darwin';
}

module.exports = {
  FFI_ERROR_CODES,
  FFI_ERROR_NAMES,
  FfiFault,
  ABI_TARGETS,
  getAbiTarget,
  getHostTargetTriple,
};
