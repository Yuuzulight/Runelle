'use strict';

// Build-time adapter over the closed R6C1 scalar profile. No user-supplied
// source text or paths are interpolated into the generated C.
const fs = require('node:fs');
const path = require('node:path');

const types = new Map(Object.entries({
  bool:'int32_t', i32:'int32_t', i64:'int64_t', u64:'uint64_t', f32:'float', f64:'double',
}));
function check(ok, message) {
  if (!ok) throw new Error('record adapter: '+message);
}
function name(s) {
  check(typeof s === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(s) &&
    !s.includes('__') && !s.endsWith('_'), 'expected lowercase identifier');
  return s;
}
function tuple(row, size) {
  check(Array.isArray(row) && row.length === size, 'invalid tuple');
  return row;
}
function group(rows, max) {
  check(Array.isArray(rows) && rows.length && rows.length <= max, 'invalid group size');
  check(new Set(rows.map(r => name(r?.[0]))).size === rows.length, 'duplicate name');
  return rows;
}
function scalarDeclarations(header) {
  const lines = header.split('\n');
  check(lines.splice(0,6).join('\n') === [
    '#pragma once','#include <stdint.h>','#ifdef __cplusplus','extern "C" {','#endif',
    '/* 0 success, 2 invalid output or safety trap, 3 arithmetic trap. Output written on success only. */',
  ].join('\n') && lines.splice(-4).join('\n') === '#ifdef __cplusplus\n}\n#endif\n',
  'expected native CLI header');
  const declarations = new Map();
  for (const line of lines) {
    const match = /^int32_t rn6_([A-Za-z0-9_]+)\(([A-Za-z0-9_, *]+)\);$/.exec(line);
    check(match && !declarations.has(match[1]), 'ambiguous scalar declarations');
    declarations.set(match[1],line);
  }
  return declarations;
}
function adapt(spec, header) {
  const declarations = scalarDeclarations(header);
  // MSVC requires the first declaration to carry the same DLL linkage as the definition.
  const h = ['#pragma once','#include <stdint.h>',
    '#ifdef _WIN32','#ifdef RNT6_RECORDS_BUILD','#define RNT6_RECORDS_API __declspec(dllexport)',
    '#else','#define RNT6_RECORDS_API __declspec(dllimport)','#endif',
    '#else','#define RNT6_RECORDS_API __attribute__((visibility("default")))','#endif',
    '#ifdef __cplusplus','extern "C" {','#endif'];
  const c = ['#define RNT6_RECORDS_BUILD 1','#include "rn6_records.h"'];
  for (const item of group(spec,32)) {
    const [id,inputs,outputs] = tuple(item,3);
    const fn = 'rnt6_'+id;
    for (const [fields,role,n] of [[inputs,'input',2],[outputs,'output',3]]) {
      h.push('typedef struct {');
      for (const field of group(fields,8)) {
        const [key,type] = tuple(field,n);
        check(types.has(type),'unknown scalar type');
        h.push('    '+types.get(type)+' v_'+key+';');
      }
      h.push('} '+fn+'_'+role+';');
    }
    const signature = 'RNT6_RECORDS_API int32_t '+fn+'_call('+fn+'_input in, '+fn+'_output *out)';
    h.push(signature+';');
    const body = [signature+' {','    if (!out) return 2;',
      '    '+fn+'_output next = {0};','    int32_t status;'];
    const boolCheck = field => body.push('    if ('+field+' != 0 && '+field+' != 1) return 2;');
    for (const [key,type] of inputs) if (type === 'bool') boolCheck('in.v_'+key);
    for (const [key,type,symbol] of outputs) {
      const args = inputs.map(([,t],i) => types.get(t)+' a'+i);
      args.push(types.get(type)+' *out');
      const proto = 'int32_t rn6_'+name(symbol)+'('+args.join(', ')+');';
      check(declarations.get(symbol) === proto,'scalar signature mismatch for '+symbol);
      // Reconstruct only the matched declaration. Never copy header content.
      c.push(proto);
      const values = inputs.map(([k]) => 'in.v_'+k);
      const result = 'next.v_'+key;
      values.push('&'+result);
      body.push('    status = rn6_'+symbol+'('+values.join(', ')+');',
        '    if (status) return status;');
      if (type === 'bool') boolCheck(result);
    }
    c.push(...body,'    *out = next;','    return 0;','}');
  }
  h.push('#ifdef __cplusplus','}','#endif');
  return {header:h.join('\n')+'\n', source:c.join('\n')+'\n'};
}
function read(file, limit) {
  const stat = fs.statSync(file);
  check(stat.isFile() && stat.size <= limit,'expected bounded regular file');
  return fs.readFileSync(file,'utf8');
}
if (require.main === module) {
  const [schema,header,dir] = process.argv.slice(2);
  check(process.argv.length === 5,'usage: schema.json scalar.h fresh-directory');
  const result = adapt(JSON.parse(read(schema,65536)),read(header,1048576));
  fs.mkdirSync(dir,{mode:0o700});
  fs.writeFileSync(path.join(dir,'rn6_records.h'),result.header,{flag:'wx'});
  fs.writeFileSync(path.join(dir,'rn6_records.c'),result.source,{flag:'wx'});
}
module.exports = {adapt};
