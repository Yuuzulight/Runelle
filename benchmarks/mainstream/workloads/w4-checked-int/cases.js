'use strict';

const path = require('node:path');

const PROGRAMS_DIR = path.join(__dirname, 'programs');

const CASES = [
  { id: 'valid', expected: { status: 'ok', value: '8184' } },
  { id: 'boundary_min', expected: { status: 'ok', value: '-2147483648' } },
  { id: 'boundary_max', expected: { status: 'ok', value: '2147483647' } },
  { id: 'overflow_add', expected: { status: 'fault', code: 'Overflow', wasmSentinel: '2147483648' } },
  { id: 'overflow_sub', expected: { status: 'fault', code: 'Overflow', wasmSentinel: '2147483648' } },
  { id: 'overflow_mul', expected: { status: 'fault', code: 'Overflow', wasmSentinel: '2147483648' } },
  { id: 'overflow_div_min', expected: { status: 'fault', code: 'Overflow', wasmSentinel: '2147483648' } },
  { id: 'div_zero', expected: { status: 'fault', code: 'Division', wasmSentinel: '2147483649' } },
].map(entry => ({
  ...entry,
  programPath: path.join(PROGRAMS_DIR, entry.id + '.runelle'),
}));

module.exports = { CASES, PROGRAMS_DIR };
