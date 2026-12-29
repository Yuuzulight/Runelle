'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
assert.equal(process.cwd(),join(__dirname,'../..'),'Run from the trusted checkout root');
const { run } = require('../../runelle/pure');
const { cases, invalid } = require('../scalar-cases');
const { lower, verify } = require('../scalar');
const { sysvText } = require('../x64');
const { assembly } = require('./reference');
const { compile } = require('./linux-x64');

assert.equal(process.platform,'linux');
assert.equal(process.arch,'x64');
assert.equal(process.argv.length,2);
const build = source => compile(source,'linux-x64');
assert.throws(() => compile('program return 0','linux-arm64'),/Unsupported target/);
for (const bad of [null,Buffer.alloc(1),' '.repeat(65537)])
  assert.throws(() => build(bad),/Invalid source/);
for (const [s,code] of [...invalid,
  ['input Bytes return length(input())','UnsupportedBytes'],
  ['strings return "a"','UnsupportedStrings'],
  ['const x:Int = 0; return x','UnsupportedConstants'],
  ['collection N(Int,64) return 1','UnsupportedCollection'],
  ['struct A(x:Int) return 1','UnsupportedData'],
  ['trait Order {fn before(Self,Self)->Bool} return 0','UnsupportedTraits'],
  ['fn id<T>(x:T)->T{return x} return 1','UnsupportedGenerics'],
]) assert.throws(() => build('program '+s),e => e.detail?.code === code,s);
assert.throws(() => build('module m'),e => e.detail?.code === 'UnsupportedModules');
for (const node of [['call','Int',0,[]],['const','Bool',2,[]],
  ['const','Int',2147483648,[]],['read','Int',null,[]],['param','Int',0,[]]])
  assert.throws(() => sysvText([[[],node[1],node]]),/Invalid scalar IR/);

const { validate, validateLinked } = require('./validate');

const params = Array.from({length:16},(_,i) => 'x'+i+':Int');
const fixtures = [...cases,
  ['fn s(x:Int,i:Int)->Int{return add(i,x)} return repeat(4,-5,s)',1],
  ['fn s(x:Int,i:Int)->Int{return add(i,i)} return repeat(4,100,s)',6],
  ['fn s(x:Int,i:Int)->Int{return add(x,x)} return repeat(4,-3,s)',-48],
  ['fn s(x:Int,i:Int)->Int{return add(x,x)} return repeat(1,2147483647,s)','Overflow'],
  ['fn s(x:Int,i:Int)->Int{return add(x,i)} return repeat(0,-17,s)',-17],
  ['fn s(x:Int,i:Int)->Int{return add(x,i)} return repeat(-1,17,s)','Limit'],
  ['fn s(x:Int,i:Int)->Int{return add(x,i)} return repeat(10001,div(1,0),s)','Division'],
  ['fn s(x:Int,i:Int)->Int{return add(x,i)} return add(1,repeat(3,repeat(2,7,s),s))',12],
  ['fn s(x:Int,i:Int)->Int{return add(x,i)} return repeat(3332,0,s)',5549446],
  ['fn s(x:Int,i:Int)->Int{return add(x,i)} return add(repeat(3332,0,s),0)','Limit'],
  ['fn s(x:Int,i:Int)->Int{return add(x,i)} return repeat(3333,0,s)','Limit'],
  ['fn last('+params.join(',')+')->Int{return sub(x0,x15)} return last(1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16)',-15],
  ['system art double(x:Int)->Int{return add(x,x)} return double(5)',10],
  ['return div(7,-2)',-3],
  ['return false',false],
  ['fn f()->Int{return 17} return f()',17],
  ['fn flip(x:Bool,i:Int)->Bool{return not(x)} return repeat(3,false,flip)',true],
  ['fn d(x:Int)->Int{return div(1,x)} fn f()->Int{return add(1,d(0))} return f()','Division'],
  ['fn s(x:Int,i:Int)->Int{return add(x,i)} return repeat(0,-42,s)',-42],
];
function expected(source) {
  try { return run(source); }
  catch (e) {
    if (!['Overflow','Division','Limit'].includes(e.detail?.code)) throw e;
    return e.detail.code;
  }
}
function decode(out,type) {
  assert.equal(out.length,8);
  const n = out.readBigInt64LE();
  if (n >= 2147483648n && n <= 2147483650n)
    return ['Overflow','Division','Limit'][Number(n-2147483648n)];
  assert(n >= -2147483648n && n <= 2147483647n);
  if (type === 'Int') return Number(n);
  assert(type === 'Bool' && (n === 0n || n === 1n));
  return n === 1n;
}
assert.throws(() => decode(Buffer.alloc(8,255),'Bool'));
assert.throws(() => decode(Buffer.alloc(8,127),'Int'));

const cwd = fs.mkdtempSync('/tmp/runelle-elf-');
function tool(file,args,input) {
  return execFileSync(file,args,{ cwd,input,timeout:5000,maxBuffer:262144,
    env:{ PATH:'/usr/bin:/bin', LC_ALL:'C' } });
}
try {
  tool('cc',['-std=c11','-Wall','-Werror','-O2','-c','-x','c','-','-o','host.o'],`
#include <stdint.h>
#include <stdio.h>
extern int64_t execute(void);
int main(void) {
  int64_t result = execute();
  return fwrite(&result, sizeof result, 1, stdout) != 1;
}
`);
  for (const [s,want] of fixtures) {
    const source = /^(program|system)\b/.test(s) ? s : 'program '+s;
    const oracle = expected(source);
    assert.equal(oracle,want,source);
    const ir = lower(source);
    verify(ir);
    const asm = assembly(ir);
    assert.equal(asm,assembly(lower(source)));
    tool('as',['--64','-o','ref.o'],asm);
    assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code = fs.readFileSync(join(cwd,'ref.bin'));
    const { object,type } = build(source);
    assert.deepEqual(build(source),{ object,type });
    validate(object,code);
    for (const at of [18,136,152,196,232,414,432,480,496,497,object.length-1]) {
      const bad = Buffer.from(object);
      bad[at] ^= 1;
      assert.throws(() => validate(bad,code),assert.AssertionError);
    }
    assert.throws(() => validate(object.subarray(1),code),assert.AssertionError);
    fs.writeFileSync(join(cwd,'main.o'),object);
    tool('cc',['host.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
    validateLinked(cwd,tool,code);
    assert.equal(decode(tool('./main',[]),type),oracle,source);
  }
  console.log(fixtures.length,'validated Linux x64 executions matched the interpreter');
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
