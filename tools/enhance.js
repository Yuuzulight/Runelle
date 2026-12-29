'use strict';

const { createHash } = require('node:crypto');
const scalar = require('../compiler/scalar');
const { fromScalarIR, IR_VERSION, MAX_FUEL } = require('../ir/schema');
const { validateModule } = require('../ir/validator');
const { optimizeModule, verifyEquivalence } = require('../ir/optimizer');

const MAX_ROUNDS = 8;
const PROBE_FUELS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 16, 32, 64, 128,
  256, 512, 1024, 2048, 4096, 8192, MAX_FUEL]);

// A deterministic report for a closed scalar source, not a compiler output.
function enhanceReport(source) {
  if (/^[ \t\r\n]*(?:module|domain)\b/.test(source)) throw new Error('UnsupportedModules');
  if (!/^[ \t\r\n]*(?:program|system)\b/.test(source)) throw new Error('UnsupportedJob');

  const lowered = scalar.lower(source);
  scalar.verify(lowered);
  const before = fromScalarIR(lowered);
  validateModule(before);
  const { module: after, stats } = optimizeModule(before, { maxRounds: MAX_ROUNDS });
  validateModule(after);
  const compared = verifyEquivalence(before, after, {
    fuel: MAX_FUEL, probeFuels: PROBE_FUELS,
  });
  // Never present a candidate whose closed-entry outcomes disagree.
  if (!compared.equivalent) throw new Error('EnhanceMismatch');

  return {
    reportVersion: 'runelle-enhance-report/1',
    scope: 'closed-scalar-entry',
    sourceSha256: createHash('sha256').update(source, 'utf8').digest('hex'),
    irVersion: IR_VERSION,
    preset: 'typed-ir-default',
    maxRounds: MAX_ROUNDS,
    stats,
    checkedFuels: [...new Set([MAX_FUEL, ...compared.checkedFuels])].sort((a, b) => a - b),
    equivalentAtCheckedFuels: true,
    defaultOutcome: compared.outcome,
    formalProof: false,
    emittedArtifact: false,
    measuredPerformance: false,
  };
}

module.exports = { enhanceReport };
