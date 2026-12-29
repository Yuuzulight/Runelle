'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { parse, run } = require('../../runelle/pure');
const { check } = require('../../runelle/check');
const { validateDiagnosticReport } = require('../diagnostics');
const { diagnoseDelimiters } = require('./index');

test('classic and themed programs keep literal text and contextual identifiers', () => {
  const body = ' art:Int = 2; return "🪄 // } [( \\" \\u{41} ${art}"';
  const classic = 'program strings const' + body;
  const themed = 'system strings rune' + body;
  const before = parse(classic);
  for (const source of [classic, themed]) {
    assert.deepEqual(diagnoseDelimiters(source), []);
    assert.deepEqual(parse(source), before);
    assert.equal(run(source), '🪄 // } [( " A 2');
    const [finding] = diagnoseDelimiters(source + ')');
    assert.equal(finding.code, 'UnexpectedCloser');
    assert.equal(finding.span.start.offset, source.length);
    assert.equal(finding.span.start.column, source.length + 1);
  }
});

test('checked examples retain the same AST or job instructions', () => {
  const read = name => readFileSync(__dirname + '/../../' + name + '.runelle', 'utf8');
  for (const [classic, themed, verify] of [
    ['example', 'examples/system/greet', check],
    ['examples/traits/earliest', 'examples/system/earliest', parse],
  ]) {
    const expected = verify(read(classic));
    for (const name of [classic, themed]) {
      const source = read(name);
      assert.deepEqual(diagnoseDelimiters(source), []);
      assert.deepEqual(verify(source), expected);
      assert.equal(read(name), source);
    }
  }
});

test('first mismatch and innermost unclosed opener have exact spans', () => {
  const source = 'system\r\n\treturn add(1,2} )';
  const [finding] = diagnoseDelimiters(source);
  assert.equal(finding.code, 'MismatchedCloser');
  assert.equal(finding.message, "Expected ')' for '(' at 2:12, found '}'.");
  assert.deepEqual(finding.span, {
    file: '<memory>',
    start: { line: 2, column: 16, offset: 23 },
    end: { line: 2, column: 17, offset: 24 },
  });
  const truncated = 'domain math art twice(x:Int)->Int { return add(x,';
  const [missing] = diagnoseDelimiters(truncated);
  assert.equal(missing.code, 'UnclosedDelimiter');
  assert.equal(missing.span.start.offset, truncated.lastIndexOf('('));
  assert.deepEqual(diagnoseDelimiters('('.repeat(8192))[0].span.start.offset, 8191);
});

test('lexer failures take precedence and balance never grants validity', () => {
  for (const [source, code] of [
    ['program strings return "(', 'StringEnd'],
    ['domain math strings return "${name"', 'Interpolation'],
    [' '.repeat(8193), 'Source'],
    [null, 'Source'],
  ]) assert.equal(diagnoseDelimiters(source)[0].code, code);
  assert.equal(diagnoseDelimiters('program return 1 // }')[0].code, 'UnexpectedCloser');
  for (const source of ['program return 1 // text', 'system return authority', 'program return add(true,2)']) {
    assert.deepEqual(diagnoseDelimiters(source), []);
    assert.throws(() => parse(source));
  }
});

test('stdin reports deterministic schema JSON, rejects path arguments', () => {
  const invoke = (input, ...args) => spawnSync(process.execPath,
    [require.resolve('./stdin'), ...args], { input, encoding: 'utf8', timeout: 5000 });
  for (const input of ['system return 42', 'program return add(1,', ' '.repeat(8193)]) {
    const result = invoke(input);
    const findings = diagnoseDelimiters(input);
    assert.equal(result.status, findings.length ? 1 : 0);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, invoke(input).stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(validateDiagnosticReport(report).valid, true);
    assert.deepEqual(report.diagnostics, findings);
  }
  const rejected = invoke('', 'example.runelle');
  assert.equal(rejected.status, 2);
  assert.equal(rejected.stdout, '');
});
