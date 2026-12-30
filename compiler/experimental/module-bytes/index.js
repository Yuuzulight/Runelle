'use strict';

const { LIMITS, planBytesModule, lowerModuleBytes } = require('./plan');
const { VERSION, HEADER, FRAME_BYTES, MAX_BYTES, encodeFrame, validateFrame, openFrame } = require('./frame');
const { SYMBOL_NAME, MAX_TEXT, encodeLinuxX64, packElf, compileLinuxModuleBytes } = require('./linux-x64');
const { validateElf, assertReadOnlyR13 } = require('./linux-object-check');
const {
  targetName: WASM_TARGET,
  MAX_WASM,
  encodeWasm,
  validateWasm,
  decodePacked,
  compileWasmModuleBytes,
  bindWasmModuleBytes,
} = require('./wasm');

module.exports = {
  LIMITS,
  VERSION,
  HEADER,
  FRAME_BYTES,
  MAX_BYTES,
  SYMBOL_NAME,
  MAX_TEXT,
  WASM_TARGET,
  MAX_WASM,
  planBytesModule,
  lowerModuleBytes,
  encodeFrame,
  validateFrame,
  openFrame,
  encodeLinuxX64,
  packElf,
  compileLinuxModuleBytes,
  validateElf,
  assertReadOnlyR13,
  encodeWasm,
  validateWasm,
  decodePacked,
  compileWasmModuleBytes,
  bindWasmModuleBytes,
};
