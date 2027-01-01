'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {adapt} = require('./cdylib-records.cjs');

const row = 'int32_t rn6_test(int64_t a0, int32_t a1, int32_t *out);';
const header = `#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
/* 0 success, 2 invalid output or safety trap, 3 arithmetic trap. Output written on success only. */
${row}
#ifdef __cplusplus
}
#endif
`;
const fields = [['x','i64'],['on','bool']];
const result = [['ok','bool','test']];
const spec = [['probe',fields,result]];

test('match every scalar parameter and result exactly once', () => {
  const generated = adapt(spec,header);
  assert.ok(generated.source.includes(row));
  assert.match(generated.header,/rnt6_probe_call/);
  for (const wrong of [
    row.replace('int64_t','uint64_t'), row.replace('int32_t *','int64_t *'),
    row.replace('int32_t a1, ',''), row.replace('test','other'),
    row+'\n'+row, row+'\n#include "other.h"', row.replace('a0','a1'),
  ]) assert.throws(() => adapt(spec,header.replace(row,wrong)),/record adapter/);
});

test('reject nonportable or ambiguous schemas before rendering', () => {
  const many = Array.from({length:9},(_,n)=>['x'+n,'i64']);
  for (const bad of [
    [], [...spec,...spec], Array(33).fill(spec[0]), [['probe',[],result]],
    [['probe',many,result]], [['probe',fields,[]]], [['probe',fields,[...result,...result]]],
    [['probe',[fields[0],fields[0]],result]], [['probe',fields,result,'extra']],
    [['probe',fields,[['ok','ptr','test']]]], [['probe',fields,[['ok','bool','test()']]]],
    [['probe',fields,[['ok','bool','test','extra']]]], [['probe',[['x','Handle']],result]],
    ...['','a__b','a_',null,42,'@','x;','x\n','x'.repeat(41)].flatMap(k => [
      [[k,fields,result]], [['probe',[[k,'i64'],fields[1]],result]],
    ]),
  ]) assert.throws(() => adapt(bad,header),/record adapter/);
});

test('Windows DLL definitions and prototypes share linkage before the first declaration', () => {
  const {header: h, source: c} = adapt(spec,header);
  const signature = 'RNT6_RECORDS_API int32_t rnt6_probe_call(rnt6_probe_input in, rnt6_probe_output *out)';
  assert.ok(c.startsWith('#define RNT6_RECORDS_BUILD 1\n#include "rn6_records.h"\n'));
  assert.match(h,/#ifdef _WIN32\n#ifdef RNT6_RECORDS_BUILD\n#define RNT6_RECORDS_API __declspec\(dllexport\)\n#else\n#define RNT6_RECORDS_API __declspec\(dllimport\)\n#endif/);
  assert.ok(h.indexOf(signature+';') > h.indexOf('__declspec(dllimport)'));
  assert.ok(c.includes(signature+' {'));
});
