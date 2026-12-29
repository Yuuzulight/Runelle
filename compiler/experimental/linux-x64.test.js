'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
assert.equal(process.cwd(),join(__dirname,'../..'),'Run from the trusted checkout root');
const { run } = require('../../runelle/pure');
const { cases, invalid } = require('../scalar-cases');
const { lower, verify } = require('../scalar');
const { object: coff, sysvText } = require('../x64');
const { assembly } = require('./reference');
const { compile } = require('./linux-x64');

function requireLinux(platform,arch) {
  if (platform !== 'linux' || arch !== 'x64') throw Error('Requires Linux x64');
}
for (const [os,cpu] of [['win32','x64'],['darwin','arm64'],['darwin','x64'],['linux','arm64']])
  assert.throws(() => requireLinux(os,cpu),/Requires Linux x64/);
// From the checkout root: node compiler/experimental/linux-x64.test.js --bridge
const bridge = process.argv[2] === '--bridge';
assert.equal(process.argv.length,bridge ? 3 : 2);
if (bridge) requireLinux(process.platform,process.arch);
const build = source => compile(source,'linux-x64');
for (const target of [undefined,'linux-arm64','win32-x64','darwin-x64'])
  assert.throws(() => compile('program return 0',target),/Unsupported target/);
assert.throws(() => build('system wards return 0'),e => e.detail?.code === 'UnsupportedWard');
assert.throws(() => build('program import math.gcd return gcd(12,4)'),e => e.detail?.code === 'UnsupportedModules');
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

// Decode every field as little-endian words, including zero padding and
// high halves. No extra sections, symbols, data, relocations or trailing bytes.
function validate(obj,code) {
  const n = code.length;
  assert(n > 0 && n <= 65536 && obj.length === 480+n);
  const words = Array.from({ length:108 },(_,i) => obj.readUInt32LE(4*i));
  assert.deepEqual(words,[
    0x464c457f,0x10102,0,0,0x3e0001,1,0,0,0,0,64,0,0,64,64<<16,0x30005,
    ...Array(16).fill(0),
    1,1,6,0,0,0,480,0,n,0,0,0,16,0,0,0,
    7,2,0,0,0,0,384,0,48,0,3,1,8,0,24,0,
    15,3,0,0,0,0,432,0,47,0,0,0,1,0,0,0,
    23,1,0,0,0,0,480,0,0,0,0,0,1,0,0,0,
    0,0,0,0,0,0,39,0x10012,0,0,n,0,
  ]);
  assert.equal(obj.toString('latin1',432,480),'\0.text\0.symtab\0.strtab\0.note.GNU-stack\0execute\0\0');
  assert(obj.subarray(480).equals(code),'instruction or branch mismatch');
}

const params = Array.from({length:16},(_,i) => 'x'+i+':Int');
const fixtures = bridge ? require('./bridge/bridge.test') : [...cases,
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

// Ordered lowercase COFF hashes from #136 Windows job 162374763440.
// Pin the existing encoder independently of the SysV reference.
const sha = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
const coffHashes = cases.map(([s]) => sha(coff(lower(/^(program|system)\b/.test(s) ? s : 'program '+s))));
assert.equal(coffHashes.length,27);
assert.equal(sha(coffHashes.join('\n')),'17ba881d3390da3e45d7d07b61b79edde432b4a385d81159eb4e97758ad65198');
assert.equal(fixtures.length,bridge ? 249 : 35);

if (process.platform !== 'linux' || process.arch !== 'x64') {
  // Explicit native requests fail. Ordinary discovery tests the rejection
  // path and the exact ELF layout without starting Linux tools.
  assert.throws(() => requireLinux(process.platform,process.arch),/Requires Linux x64/);
  for (const [s,want] of fixtures) {
    const source = /^(program|system)\b/.test(s) ? s : 'program '+s;
    assert.equal(expected(source),want);
    const {object,type} = build(source);
    assert.deepEqual(build(source),{object,type});
    assert.equal(type,lower(source).at(-1)[1]);
    validate(object,sysvText(lower(source)));
    const damaged = Buffer.from(object);
    damaged[18] ^= 1;
    assert.throws(() => validate(damaged,sysvText(lower(source))),assert.AssertionError);
  }
  console.log('Rejected Linux execution on',process.platform,process.arch,'and checked',fixtures.length,'objects');
  return;
}
requireLinux(process.platform,process.arch);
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
  for (const [s,want,root,packed,prefix] of fixtures) {
    const source = /^(program|system)\b/.test(s) ? s : 'program '+s;
    const local = bridge && prefix[0] === 4;
    let oracle,asm;
    if (local) {
      const {reference} = require('./bridge/locals');
      const checked = reference(source);
      assert.deepEqual(checked.prefix,prefix);
      oracle = checked.measure(10000)[0];
      asm = checked.asm;
      assert.equal(asm,reference(source).asm);
    } else {
      oracle = expected(source);
      const ir = lower(source);
      verify(ir);
      asm = assembly(ir);
      assert.equal(asm,assembly(lower(source)));
    }
    assert.equal(oracle,want,source);
    tool('as',['--64','-o','ref.o'],asm);
    assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
    tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    const code = fs.readFileSync(join(cwd,'ref.bin'));
    // Version 4 has no public scalar equivalent. Derive its complete
    // expected object from the independently assembled text and ELF layout.
    const direct = local ? {type:'Int',object:require('./bridge/locals').envelope(
      code.subarray(69),code.readInt32LE(17)-48)} : build(source);
    if (!local) assert.deepEqual(build(source),direct);
    const { type } = direct;
    // The bridge supplies every byte, including the ELF metadata and wrapper.
    // The direct JS compiler and GNU assembler are comparison oracles only.
    const object = bridge ? packed : direct.object;
    if (bridge) {
      assert.equal(type,'Int');
      assert(Buffer.isBuffer(root) && root.length > 0 && root.length <= 1488);
      assert.deepEqual(root,code.subarray(69));
      assert.deepEqual(object.subarray(549),root);
      assert.deepEqual(object,direct.object);
      const bad = Buffer.from(object);
      bad[480+69+9] ^= 1; // displacement of first js Limit
      assert.throws(() => validate(bad,code),assert.AssertionError);
    }
    validate(object,code);
    for (const at of [18,136,152,160,196,232,324,328,412,414,424,432,480,496,497,object.length-1]) {
      const bad = Buffer.from(object);
      bad[at] ^= 1;
      assert.throws(() => validate(bad,code),assert.AssertionError);
    }
    assert.throws(() => validate(object.subarray(1),code),assert.AssertionError);
    fs.writeFileSync(join(cwd,'main.o'),object);
    if (bridge) {
      assert.match(tool('readelf',['-r','main.o']).toString(),/There are no relocations/);
    }
    tool('cc',['host.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']);
    // Recheck the exported function's bounds and bytes after system linking.
    const info = tool('readelf',['-W','-S','-s','main']).toString();
    const sym = info.match(/^\s*\d+:\s+([0-9a-f]+)\s+(\d+)\s+FUNC\s+GLOBAL\s+DEFAULT\s+(\d+)\s+execute$/m);
    const section = info.match(/^\s*\[\s*(\d+)\] \.text\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+00\s+AX\s/m);
    assert(sym && section && sym[3] === section[1] && Number(sym[2]) === code.length);
    const delta = parseInt(sym[1],16)-parseInt(section[2],16);
    assert(delta >= 0 && delta+code.length <= parseInt(section[4],16));
    const offset = parseInt(section[3],16)+delta;
    // Retain the independent nm/objdump address and size checks from #148.
    const nm = tool('nm',['-S','main']).toString().match(/^([0-9a-f]+) ([0-9a-f]+) T execute$/m);
    const text = tool('objdump',['-h','main']).toString()
      .match(/^\s*\d+ \.text\s+(\w+)\s+(\w+)\s+\w+\s+(\w+)/m);
    assert(nm && text && parseInt(nm[2],16) === code.length);
    const start = parseInt(nm[1],16)-parseInt(text[2],16);
    assert(start >= 0 && start+code.length <= parseInt(text[1],16));
    assert.equal(offset,parseInt(text[3],16)+start);
    const exe = fs.readFileSync(join(cwd,'main'));
    assert(exe.subarray(offset,offset+code.length).equals(code));
    assert.equal(decode(tool('./main',[]),type),oracle,source);
  }
  if (bridge) console.log('Validated complete Runelle ELF objects from the native stage-three emitter');
  console.log(fixtures.length,'validated Linux x64 executions matched their reference models');
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
