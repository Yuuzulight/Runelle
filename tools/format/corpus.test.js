'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parse, run } = require('../../runelle/pure');
const { check, Fault } = require('../../runelle/check');
const { tokenizePure } = require('../../runelle/strings');
const { format } = require('./index');

const root = path.resolve(__dirname,'../..');
const read = name => readFileSync(path.join(root,name+'.runelle'),'utf8');
const crlf = s => s.replace(/\r?\n/g,'\r\n');
const overlap = 'bootstrap/fixtures/overlap/';
const samples = [Buffer.alloc(0),Buffer.from('123'),Buffer.from([0,255,49,128]),Buffer.alloc(256,57)];

function outcome(source,input,libs) {
  try { return {value:run(source,input,libs)}; }
  catch (error) {
    if (!(error instanceof Fault)) throw error;
    return {fault:error.detail};
  }
}

function compare(source,libs=[]) {
  const before = parse(source,libs);
  const output = format(source,libs);
  const formatted = libs.map((file,i)=>{
    const others = libs.filter((_,j)=>i!==j);
    const result = format(source,[file,...others],true);
    assert.deepEqual(tokenizePure(result),tokenizePure(file));
    return result;
  });
  assert.deepEqual(parse(output,formatted),before);
  assert.deepEqual(tokenizePure(output),tokenizePure(source));
  assert.equal(format(output,formatted),output);
  for (const [i,file] of formatted.entries())
    assert.equal(format(output,[file,...formatted.filter((_,j)=>i!==j)],true),file);
  const inputs = before.hasInput ? samples : [undefined];
  for (const input of inputs)
    assert.deepEqual(outcome(output,input,formatted),outcome(source,input,libs));
  return inputs.length;
}

test('checked file corpus preserves values, faults and exact lines under LF and CRLF',()=>{
  const entries = ['contract','records','scan','span','sum','token','lexer/lexer','parser/parser',
    'compiler/digit','compiler/pick','examples/constants/offset',
    'examples/generics/choose','examples/generics/span',
    'examples/strings/label','examples/strings/report','examples/traits/earliest','examples/traits/preferred',
    ...['empty-span','end-offsets','sequential','visible-width'].map(n=>'examples/iterators/'+n),
    ...['choose','earliest','geis-invoke','hero','strongest','ward','weave'].map(n=>'examples/system/'+n)];
  for(const dialect of ['classic','system'])
    for(const name of ['changed','choose','nested','point','swapped','typed','value'])
      entries.push(overlap+'pure/'+dialect+'/'+name);
  let comparisons = 0;
  for(const name of entries){
    const source = read(name);
    comparisons += compare(source) + compare(crlf(source));
  }
  const jobs = ['example','examples/system/greet','compiler/compare','compiler/parallel',
    'compiler/reads','compiler/terminal'];
  for(const name of jobs){
    const source = read(name);
    for(const input of [source,crlf(source)]) {
      const output = format(input);
      assert.deepEqual(check(output),check(input));
      assert.equal(format(output),output);
    }
  }
  console.log('Pure entries',entries.length,'runtime comparisons',comparisons,'host plans',jobs.length);
});

test('explicit graphs preserve results when all selected units are reformatted',()=>{
  const decimal = ['decimal','scalar','ascii','bounds'];
  const graphs = [
    ['examples/modules/main',['examples/modules/scoring','examples/modules/arithmetic']],
    ['examples/system/main',['examples/system/math']],
    ...[
      ['examples/system/decimal',['signed',...decimal]],
      ['examples/system/digits',['ascii','bounds']],
      ['examples/statistics/digits',['ascii','bounds']],
      ['stdlib/examples/csv',['csv']],['stdlib/examples/utf8',['utf8']],
      ['stdlib/examples/first',['bounds','ascii']],
      ...['decimal','minimum','negative'].map(n=>['stdlib/examples/'+n,decimal])
    ].map(([name,libs])=>[name,libs.map(n=>'stdlib/'+n)])
  ];
  let comparisons = 0;
  for(const [name,names] of graphs){
    const entry = read(name), libs = names.map(read);
    comparisons += compare(entry,libs) + compare(crlf(entry),libs.map(crlf));
  }
  compare('system access math.gcd return invoke gcd(120,48)',[read('stdlib/math')]);
  console.log('Example graphs',graphs.length,'runtime comparisons',comparisons);
  const entry = 'program import json.max_depth return max_depth()';
  const libs = [read('stdlib/json')];
  assert.equal(run(entry,undefined,libs),16);
  assert.equal(format(entry,libs),entry);
  assert.throws(()=>format(entry,libs,true),/^Error: FormattedSourceLimit$/);
});

test('published scalar controls retain exact results and first failures',()=>{
  // The legacy corpus loader reads relative to the repository. Keep the
  // caller's working directory unchanged and grant its child read access only.
  const { cases,invalid } = JSON.parse(execFileSync(process.execPath,
    ['--permission','--allow-fs-read='+root,'-e',
      "console.log(JSON.stringify(require('./compiler/scalar-cases')))"],{cwd:root,encoding:'utf8'}));
  const controls = [...cases,...require('../../examples/system/spell-scalar-cases'),
    ...require('../../examples/system/weave-scalar-cases')];
  assert.equal(controls.length,31);
  for(const [text,expected] of controls){
    const source = /^(program|system)\b/.test(text) ? text : 'program '+text;
    const output = format(source);
    assert.equal(format(output),output);
    const result = outcome(output);
    assert.deepEqual(result,outcome(source));
    if(typeof expected === 'string') assert.equal(result.fault.code,expected);
    else assert.equal(result.value,expected);
  }
  for(const [text,code] of invalid)
    assert.throws(()=>format('program '+text),e=>e.detail?.code===code);
  for(const dialect of ['classic','system'])
    for(const name of ['arity','constructor','duplicate','field','result','root','scope','type']){
      const source = read(overlap+'reject/'+dialect+'/'+name);
      assert.throws(()=>parse(source),error=>{
        assert(error instanceof Fault);
        assert.throws(()=>format(source),e=>e instanceof Fault && e.detail.code===error.detail.code &&
          e.detail.line===error.detail.line);
        return true;
      });
    }
});
