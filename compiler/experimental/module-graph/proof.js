'use strict';
const assert = require('node:assert/strict');
const {execFileSync,spawnSync} = require('node:child_process');
const fs = require('node:fs');
const {join} = require('node:path');
const {graphs,graphs16} = require('./graphs');
const {refusals,check} = require('./checks');
const {fromScalarIR} = require('../../../ir/schema');
const {assembly} = require('../typed-slots/linux-assembly');
const {validate} = require('../typed-slots/linux-object-check');

assert.equal(process.platform+'-'+process.arch,'linux-x64');
const wide = process.argv[3]==='--module16';
assert.deepEqual(process.argv.slice(2),wide?['--linux-x64','--module16']:['--linux-x64']);
refusals(wide);
const cwd = fs.mkdtempSync('/tmp/rn-graph-');
const read = file => fs.readFileSync(join(cwd,file));
const write = (file,data) => fs.writeFileSync(join(cwd,file),data);
const opts = {cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:10000,maxBuffer:524288};
const tool = (name,args,input) => execFileSync(name,args,{...opts,input});

function cli({entry,libs,want},first) {
  write('entry.runelle',entry);
  const paths = libs.map((source,i) => {
    const file = 'unit'+i+'.runelle';
    write(file,source);
    return file;
  });
  function invoke(mode,args,expected,status) {
    const p = spawnSync(process.execPath,[require.resolve('../../../cli'),mode,'entry.runelle',...args],
      {...opts,encoding:'utf8'});
    assert.equal(p.status,status,p.stderr);
    assert.equal((p.stdout+p.stderr).trim(),String(expected));
  }
  if (first) {
    invoke('check-modules',paths,'OK',0);
    invoke('native',[],'UnsupportedModules',1);
    invoke('build',['stock'],'UnsupportedModules',1);
    assert(!fs.existsSync(join(cwd,'stock')));
  }
  invoke('run-modules',paths.reverse(),want,typeof want==='string'?1:0);
}

// All graph functions take just the i32 fuel word and return a packed i64.
// Only execute has no parameters. Check the exact fixed-size section prefix.
function load(bytes,n) {
  assert(n>=6 && n<=(wide?16:8) && bytes.length<=65536 && WebAssembly.validate(bytes));
  const prefix = Buffer.from([0,97,115,109,1,0,0,0,
    1,5*n+5,n+1,...Array(n).fill([96,1,127,1,126]).flat(),96,0,1,126,
    3,n+2,n+1,...Array(n+1).keys(),
    7,21,2,7,...Buffer.from('execute'),0,n,7,...Buffer.from('observe'),0,n-1,
    10]);
  assert.deepEqual(bytes.subarray(0,prefix.length),prefix);
  let p = prefix.length, size = 0;
  for (let shift=0;;shift+=7) {
    assert(shift<=14 && p<bytes.length);
    const b = bytes[p++];
    size += (b&127)<<shift;
    if (!(b&128)) break;
  }
  assert.equal(p+size,bytes.length);
  assert.equal(bytes[p],n+1);
  const mod = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod),[]);
  return new WebAssembly.Instance(mod).exports;
}

function native(ir,object) {
  tool('as',['--64','-o','ref.o'],assembly(fromScalarIR(ir),false,true));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code = read('ref.bin');
  validate(object,code);
  write('slots.o',object);
  tool('cc',['host.o','slots.o','-Wl,-z,noexecstack,--fatal-warnings','-o','probe']);
  const info = tool('readelf',['-W','-S','-s','probe']).toString();
  const sym = info.match(/^\s*\d+:\s+([0-9a-f]+)\s+(\d+)\s+FUNC\s+GLOBAL\s+DEFAULT\s+(\d+)\s+runelle_slots$/m);
  const text = info.match(/^\s*\[\s*(\d+)\]\s+\.text\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+\w+\s+AX\s/m);
  assert(sym && text && sym[3]===text[1] && Number(sym[2])===code.length);
  const delta = parseInt(sym[1],16)-parseInt(text[2],16), offset = parseInt(text[3],16)+delta;
  assert(delta>=0 && delta+code.length<=parseInt(text[4],16));
  assert.deepEqual(read('probe').subarray(offset,offset+code.length),code);
  return tool('./probe',[]);
}

try {
  tool('cc',['-std=c11','-Wall','-Werror','-O2','-c','-x','c','-','-o','host.o'],`
#include <stdint.h>
#include <stdio.h>
typedef struct { int64_t result; uint64_t remaining; } observation;
extern observation runelle_slots(uint32_t);
int main(void) {
  for(uint32_t i=0;i<=10000;i++) {
    observation o=runelle_slots(i);
    if(fwrite(&o,sizeof o,1,stdout)!=1) return 1;
  }
  return fflush(stdout)!=0;
}`);
  let count = 0, orders = 0;
  for (const graph of (wide?graphs16:graphs)()) {
    const {name,want,cost} = graph;
    cli(graph,count===0);
    const {ir,object,bytes} = check(graph,wide);
    const api = load(bytes,ir.length);
    const out = native(ir,object);
    assert.equal(out.length,16*10001);
    const raw = want==='Limit'?2147483650n:want==='Division'?2147483649n:want==='Overflow'?2147483648n:BigInt(want);
    assert.equal(api.execute(),raw);
    for (let fuel=0;fuel<=10000;fuel++) {
      const value = fuel<cost ? 2147483650n : raw;
      const left = BigInt(Math.max(0,fuel-cost));
      assert.equal(out.readBigInt64LE(16*fuel),value);
      assert.equal(out.readBigUInt64LE(16*fuel+8),left);
      assert.equal(api.observe(fuel),(value<<16n)+left);
    }
    console.log(name,want,cost,'visits');
    count++;
    orders += 1+graph.libs.length;
  }
  assert.equal(count,wide?33:40);
  console.log(count,'graphs,',orders,'order checks,',count*10001,'observations per backend');
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
