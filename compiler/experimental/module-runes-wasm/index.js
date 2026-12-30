'use strict';
const {lowerModulesWithConstants} = require('../../scalar');
const {fromScalarIR} = require('../../../ir/schema');
const {compileTyped} = require('../typed-wasm');

// Trusted source strings only. Keep the original closed linker and slot limits.
function compileModulesWithConstants(entry, libraries, target) {
  if (arguments.length !== 3 || target !== 'wasm32-unknown-unknown')
    throw Error('Unsupported Wasm target or options');
  if (typeof entry !== 'string' || !Array.isArray(libraries) || !libraries.length)
    throw Error('Invalid module sources');
  return compileTyped(fromScalarIR(lowerModulesWithConstants(entry, libraries)), target);
}

module.exports = {compileModulesWithConstants};
