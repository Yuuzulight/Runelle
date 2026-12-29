'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { parse, parseScalar, run } = require('./runelle/pure');
const { check } = require('./runelle/check');
const read = path => readFileSync(path + '.runelle','utf8');
const example = name => read('examples/system/' + name);
const fails = (fn,code,line) => assert.throws(fn,e => e.detail?.code === code &&
  (line === undefined || e.detail.line === line));

assert.deepEqual(parse(example('earliest')),parse(read('examples/traits/earliest')));
assert.equal(run(example('earliest')),42);
const incantation = example('incantation');
assert.equal(example('hero'),incantation,'The previous CLI path must stay in sync');
const choose = example('choose');
const strongest = example('strongest');
for (const source of [incantation,choose,strongest]) assert.equal(run(source),250);
assert.equal(run(incantation.replace('Incantation(25, 100, 50)','Incantation(7, 100, 50)')),70);
assert.equal(run(incantation.replace('spell.tier','spell.mana')),1000);
assert.equal(run(incantation.replace('spell.tier','spell.duration')),500);
assert.equal(run(choose.replace('true,','false,')),120);
assert.equal(run(choose.replace('.potency','.stability')),60);

// Exercise both grants in one program, with both argument orders. Equal
// potencies select the second catalyst, observable through its stability.
const grants = strongest.slice(0,strongest.lastIndexOf('return strongest<Catalyst>'));
for (const [ints,catalysts,expected] of [
  ['17, 3','generate Catalyst(99, 5), generate Catalyst(20, 8)',1705],
  ['4, 23','generate Catalyst(20, 8), generate Catalyst(99, 6)',2306],
  ['-2, -7','generate Catalyst(40, 1), generate Catalyst(40, 9)',-191],
]) {
  const expr = 'add(mul(strongest<Int>('+ints+'),100),strongest<Catalyst>('+catalysts+').stability)';
  assert.equal(run(grants+'return '+expr),expected);
}
assert.deepEqual(check(example('greet')),check(read('example')));
assert.equal(run(example('main'),undefined,[example('math')]),41);
assert.equal(run('program import math.twice return twice(2)',undefined,[example('math')]),4);
assert.equal(run('system access math.twice return twice(2)',undefined,
  ['module math export fn twice(x:Int)->Int { return add(x,x) }']),4);
assert.equal(run('system input Bytes return byte(input(),0)',Buffer.from([7])),7);
assert.equal(run('system strings rune art:Int = 2; return "authority requires // generate ${art}"'),
  'authority requires // generate 2');
for (const name of 'system art form element domain access rune bind grant generate authority requires'.split(' '))
  assert.equal(run('program fn '+name+'(x:Int)->Int { return x } return '+name+'(1)'),1);
assert.equal(run('program fn f(x:Int)->Int requires true { return x } return f(2)'),2);
fails(() => parse('system\nart f(x:Int)->Int requires true { return x } return f(2)'), 'Reserved',2);
fails(() => parse('system\nrune authority:Int = 1; return 0'),'Reserved',2);
for (const name of ['generate','authority','requires']) {
  const importer = 'program import '+name+'.x return x()';
  const body = name+' export fn x()->Int { return 7 }';
  assert.equal(run(importer,undefined,['module '+body]),7);
  for (const [separator,line] of [[' ',1],['\n\n',3]]) {
    assert.throws(() => parse(importer,['domain'+separator+body]),e =>
      e.detail?.code === 'Reserved' && e.detail.module === name && e.detail.line === line);
  }
  fails(() => parse('system\nart '+name+'()->Int { return 1 } return 0'),'Reserved',2);
  fails(() => parse('system\naccess '+name+'.x return x()'),'Reserved',2);
}
for (const name of ['authority','requires'])
  fails(() => check(example('greet').replaceAll('greeting',name)),'Reserved',3);
fails(() => parse('system return generate add(1,2)'), 'Type');
fails(() => parse('system form P(x:Int) return generate P(true).x'), 'Type');
fails(() => parse('system return 0'+' '.repeat(8192)), 'Source');
fails(() => parse('system // art\nreturn 1'),'Syntax',1);
fails(() => parseScalar(example('earliest')), 'UnsupportedTraits');
fails(() => parseScalar(example('main')), 'UnsupportedModules');
fails(() => parseScalar(example('math')), 'UnsupportedModules');
for (const [mode,out] of [['inspect','OK'],['invoke','42'],['generate'],['build'],['enhance'],['release']]) {
  const result = spawnSync(process.execPath,['--permission','--allow-fs-read=.','cli.js',mode,'examples/system/earliest.runelle'],{encoding:'utf8'});
  assert.equal(result.status,out ? 0 : 1,result.stderr);
  if (out) assert.equal(result.stdout.trim(),out);
  else assert.match(result.stderr,/Usage/);
}

// Exercise the same binary CLI path for both sources and the original libraries.
const fs = require('node:fs');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'runelle-system-'));
const input = path.join(dir,'input.bin');
function statistics(folder) {
  const {status,stdout,stderr} = spawnSync(process.execPath,[
    '--permission','--allow-fs-read=.','--allow-fs-read='+input,'cli.js','run-modules','examples/'+folder+'/digits.runelle','--input',input,
    'stdlib/ascii.runelle','stdlib/bounds.runelle',
  ],{encoding:'utf8'});
  return {status,stdout,stderr};
}
try {
  for (const [bytes,expected] of [
    [Buffer.alloc(0),'bytes=0 digits=0 digitSum=0'],
    [readFileSync('examples/statistics/sample.txt'),'bytes=10 digits=4 digitSum=12'],
    [Buffer.from('\u00e97\u732b2'),'bytes=7 digits=2 digitSum=9'],
    [Buffer.from([255,49,0,57,128]),'bytes=5 digits=2 digitSum=10'],
    [Buffer.alloc(256,57),'bytes=256 digits=256 digitSum=2304'],
    [Buffer.alloc(257,57),null],
  ]) {
    fs.writeFileSync(input,bytes);
    const classic = statistics('statistics');
    assert.deepEqual(statistics('system'),classic);
    assert.equal(classic.status,expected === null ? 1 : 0);
    assert.equal(classic.stdout.trim(),expected ?? '');
    assert.equal(classic.stderr.trim(),expected === null ? 'InputLimit' : '');
  }
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
