'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync, readdirSync } = require('node:fs');
const { parse, run } = require('../../runelle/pure');
const { createDiagnosticReport } = require('../diagnostics');
const { diagnoseDelimiters, recoverDelimiters } = require('./index');

test('preserve the enclosing art and locate a second error after CRLF', () => {
  const source = 'system\r\nart f(x:Int)->Int {\r\n\treturn add(x,mul(2,3}\r\nreturn f(1]';
  const findings = recoverDelimiters(source);
  assert.deepEqual(findings.map(d => d.code), ['MismatchedCloser', 'MismatchedCloser']);
  const [first, second] = findings;
  assert.deepEqual(first.span.start, { line: 3, column: 22, offset: 50 });
  assert.deepEqual(first.span.end, { line: 3, column: 23, offset: 51 });
  assert.equal(first.message, "Expected ')' for '(' at 3:18, found '}'.");
  assert.equal(first.fix_hint.replacement, '))');
  assert.deepEqual(first.fix_hint.span.start, first.span.start);
  assert.deepEqual(first.fix_hint.span.end, first.span.start);
  assert.deepEqual(second.span.start, { line: 4, column: 11, offset: 63 });
  assert.equal(second.fix_hint, null);
  assert.deepEqual(diagnoseDelimiters(source), [{ ...first, fix_hint: null }]);
  assert.equal(createDiagnosticReport(findings), createDiagnosticReport(recoverDelimiters(source)));
});

test('all system fixtures are quiet and a suggested insertion restores hero semantics', () => {
  const dir = __dirname + '/../../examples/system/';
  for (const name of readdirSync(dir).filter(name => name.endsWith('.runelle'))) {
    assert.deepEqual(recoverDelimiters(readFileSync(dir + name, 'utf8')), [], name);
  }
  const hero = readFileSync(dir + 'hero.runelle', 'utf8').replaceAll('\r\n', '\n');
  const broken = hero.replace('10)\n}', '10\n}');
  assert.throws(() => parse(broken));
  const findings = recoverDelimiters(broken);
  assert.equal(findings.length, 1);
  const { span, replacement } = findings[0].fix_hint;
  const repaired = broken.slice(0, span.start.offset) + replacement + broken.slice(span.end.offset);
  assert.equal(repaired, hero.replace('10)\n}', '10\n)}'));
  assert.deepEqual(parse(repaired), parse(hero));
  assert.equal(run(repaired), 250);
  assert.throws(() => parse(broken));
});

test('strings, unsupported comment markers and tokenizer faults retain their meaning', () => {
  const prefix = 'system strings rune art:Int = 2; return "🪄 // } \\" ( ${art}"';
  assert.equal(run(prefix), '🪄 // } " ( 2');
  const source = prefix + '] // }';
  assert.deepEqual(recoverDelimiters(source).map(d => d.span.start.column),
    [prefix.length + 1, source.length]);
  assert.throws(() => parse(source));
  for (const input of ['system strings return ) "(', 'program strings return "${x"', '('.repeat(8193)]) {
    assert.deepEqual(recoverDelimiters(input), diagnoseDelimiters(input));
  }
});

test('nearest ancestor wins, insertions use stack order and recovery is bounded', () => {
  const [nested, extra] = recoverDelimiters('{{([}})');
  assert.equal(nested.fix_hint.replacement, '])');
  assert.equal(extra.code, 'UnexpectedCloser');
  assert.deepEqual(recoverDelimiters('domain math art f(){ add(').map(d => d.span.start.column), [25, 20]);
  assert.equal(recoverDelimiters('('.repeat(8192)).length, 16);
  assert.equal(recoverDelimiters(']'.repeat(8192)).length, 16);
  const deep = recoverDelimiters('{' + '('.repeat(513) + '}');
  assert.equal(deep.length, 1);
  assert.equal(deep[0].fix_hint, null);
});
