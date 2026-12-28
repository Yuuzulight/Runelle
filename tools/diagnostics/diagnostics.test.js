'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { check } = require('../../runelle/check');
const { parse, run } = require('../../runelle/pure');
const {
  SCHEMA_VERSION,
  createDiagnostic,
  validateDiagnostic,
  validateDiagnosticReport,
  fromRunelleFault,
  createDiagnosticReport,
} = require('./index');

test('diagnostic schema validates canonical records and rejects malformed inputs', () => {
  const valid = createDiagnostic({
    code: 'OWN02',
    severity: 'error',
    span: {
      file: 'example.runelle',
      start: { line: 4, column: 3, offset: 42 },
      end: { line: 4, column: 18, offset: 57 },
    },
    message: 'Use of dropped owned value',
    fix_hint: {
      summary: 'Remove the premature drop statement',
      replacement: '',
    },
  });
  assert.deepEqual(validateDiagnostic(valid), { valid: true, errors: [] });

  // Inverted span
  const badSpan = {
    ...valid,
    span: {
      file: 'example.runelle',
      start: { line: 5, column: 10, offset: 80 },
      end: { line: 4, column: 2, offset: 40 },
    },
  };
  assert.equal(validateDiagnostic(badSpan).valid, false);

  // Invalid severity & code
  assert.equal(validateDiagnostic({ ...valid, severity: 'fatal' }).valid, false);
  assert.equal(validateDiagnostic({ ...valid, code: '123 bad code' }).valid, false);
  assert.equal(validateDiagnostic({ ...valid, message: '' }).valid, false);
});

test('converts real Runelle job and pure faults into validated JSON diagnostic fixtures', () => {
  const exampleSource = fs.readFileSync(path.join(__dirname, '..', '..', 'example.runelle'), 'utf8');
  const cases = [
    {
      name: 'job OWN02 drop before move',
      file: 'example.runelle',
      source: exampleSource.replace('return', 'drop greeting\n  return'),
      run: src => check(src),
      expectedCode: 'OWN02',
    },
    {
      name: 'job invalid unit',
      file: 'example.runelle',
      source: exampleSource.replace('64B', '1GB'),
      run: src => check(src),
      expectedCode: 'Unit',
    },
    {
      name: 'pure type mismatch',
      file: 'bad_type.runelle',
      source: 'program\nreturn add(1, true)\n',
      run: src => parse(src),
      expectedCode: 'Type',
    },
    {
      name: 'pure overflow trap',
      file: 'overflow.runelle',
      source: 'program\nreturn add(2147483647, 1)\n',
      run: src => run(src),
      expectedCode: 'Overflow',
    },
    {
      name: 'pure division by zero',
      file: 'divzero.runelle',
      source: 'program\nreturn div(10, 0)\n',
      run: src => run(src),
      expectedCode: 'Division',
    },
  ];

  const collected = [];
  for (const tc of cases) {
    let caught;
    try { tc.run(tc.source); } catch (err) { caught = err; }
    assert.ok(caught, 'expected fault for ' + tc.name);
    const diag = fromRunelleFault(caught, { file: tc.file, source: tc.source });
    assert.equal(diag.code, tc.expectedCode);
    assert.equal(diag.severity, 'error');
    assert.ok(diag.fix_hint && typeof diag.fix_hint.summary === 'string');
    assert.deepEqual(validateDiagnostic(diag), { valid: true, errors: [] });
    collected.push(diag);
  }

  const json = createDiagnosticReport(collected, { pretty: true });
  const parsed = JSON.parse(json);
  assert.equal(parsed.schema, SCHEMA_VERSION);
  assert.equal(parsed.diagnostics.length, cases.length);
  assert.deepEqual(validateDiagnosticReport(parsed), { valid: true, errors: [] });
  // Deterministic ordering by file, then start offset.
  assert.equal(parsed.diagnostics[0].span.file, 'bad_type.runelle');
  assert.equal(createDiagnosticReport([...collected].reverse(), { pretty: true }), json);
});

test('regression P1-6: handles URIs longer than 260 and 2048 chars cleanly without throwing', () => {
  let fault;
  const src = 'program\nreturn add(1, true)';
  try { parse(src); } catch (err) { fault = err; }
  const uri300 = 'file:///' + 'segment/'.repeat(38) + 'file.runelle';
  assert.equal(uri300.length > 260, true);
  const d300 = fromRunelleFault(fault, { file: uri300, source: src });
  assert.deepEqual(validateDiagnostic(d300), { valid: true, errors: [] });

  const uri3000 = 'file:///' + 'longdir/'.repeat(380) + 'file.runelle';
  assert.equal(uri3000.length > 2048, true);
  const d3000 = fromRunelleFault(fault, { file: uri3000, source: src });
  assert.deepEqual(validateDiagnostic(d3000), { valid: true, errors: [] });
  assert.equal(d3000.span.file.length <= 2048, true);
});
