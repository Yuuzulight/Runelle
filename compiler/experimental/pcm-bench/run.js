'use strict';
const fs = require('node:fs');
const {join} = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {run} = require('../../../runelle/pure');
const {compile,compileExpression} = require('../bytes-native-v1');
const {reference} = require('../bytes-expression-reference');
const {encodeFrame,executeWire} = require('../bytes-frame-v1');
const {validate,linked,pcmInputs,pcmOracle,malformed} = require('../bytes-native-checks');

assert.equal(process.platform,'linux');
assert.equal(process.arch,'x64');
assert(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--confirm'));
const rounds=process.argv.length===2 ? 6 : 12;
const cwd=fs.mkdtempSync('/tmp/runelle-pcm-');
function tool(name,args,input) {
  return execFileSync(name,args,{cwd,input,timeout:30000,env:{...process.env,LC_ALL:'C'}});
}
const read=file=>fs.readFileSync(join(cwd,file));
function records(source,wire) {
  const inputs=pcmInputs();
  assert.equal(inputs.shift(),undefined);
  assert.equal(inputs.length,576);
  // A fixed permutation mixes odd, quiet, early and late loud cases.
  const frames=inputs.map((_,i)=>encodeFrame(inputs[(i*229+17)%576]));
  frames.push(encodeFrame(),...malformed());
  assert.equal(frames.length,591);
  const data=[];
  for(const [i,frame] of frames.entries()) {
    const size=Buffer.alloc(4);
    size.writeUInt32LE(frame.length);
    data.push(size,frame);
    const expected=Buffer.alloc(16);
    if (i>576) {
      assert.throws(()=>executeWire(wire,frame),e=>e.detail?.code==='InvalidBytesFrame');
      continue;
    }
    if (i===576) {
      for (const f of [()=>run(source),()=>executeWire(wire,frame)])
        assert.throws(f,e=>e.detail?.code==='MissingInput');
      expected.writeUInt32LE(2147483652);
    } else {
      const input=inputs[(i*229+17)%576];
      const result=pcmOracle(input);
      assert.deepEqual(executeWire(wire,frame),result);
      assert.equal(run(source,input),result.value);
      expected.writeUInt32LE(Number(result.value));
      expected.writeUInt32LE(result.fuel,8);
      expected.writeUInt32LE(result.byteReads,12);
    }
    data.push(expected);
  }
  return Buffer.concat(data);
}
try {
  const {source}=compile('pcm16'); // exact #83 source identity gate only
  const {object,wire}=compileExpression(source);
  const input=records(source,wire);
  tool('as',['--64','-o','ref.o'],reference(source));
  assert.match(String(tool('readelf',['-r','ref.o'])),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  const code=read('ref.bin');
  validate(object,code);
  fs.writeFileSync(join(cwd,'runelle.o'),object);
  const flags=['-std=c11','-O3','-Wall','-Werror','-c'];
  tool('gcc',[...flags,join(__dirname,'checked.c'),'-o','c.o']);
  tool('gcc',[...flags,'-DROUNDS='+rounds,join(__dirname,'host.c'),'-o','host.o']);
  tool('rustc',['--crate-type','lib','--emit','obj','-C','opt-level=3','-C','overflow-checks=yes',
    '-C','panic=abort',join(__dirname,'checked.rs'),'-o','rust.o']);
  tool('gcc',['host.o','runelle.o','c.o','rust.o','-Wl,-z,noexecstack,--fatal-warnings','-o','bench']);
  const exe=read('bench');
  const symbols=String(tool('readelf',['-Ws','bench']));
  const sections=String(tool('readelf',['-WS','bench']));
  linked(exe,symbols,sections,code);
  // Compare each trusted compiler's relocation-free function section with
  // its complete linked symbol, independent of the Runelle reference.
  for(const [id,section] of [['c','.text'],['rust','.text.checked_rust']]) {
    const file=id+'.o';
    assert.doesNotMatch(String(tool('readelf',['-Wr',file])),/\.rel[a]?\.text/);
    tool('objcopy',['-O','binary','-j',section,file,id+'.bin']);
    const body=read(id+'.bin');
    assert(body.length>0);
    const symbol='checked_'+id;
    const line=symbols.split('\n').filter(s=>s.endsWith(' '+symbol));
    assert.equal(line.length,1);
    const match=line[0].match(/^\s*\d+: ([0-9a-f]+)\s+(\d+) FUNC\s+GLOBAL DEFAULT\s+(\d+) /);
    const text=sections.match(/^\s*\[\s*(\d+)\] \.text\s+PROGBITS\s+(\w+) (\w+) (\w+) 00\s+AX\s/m);
    assert(match && text && match[3]===text[1] && Number(match[2])===body.length);
    const delta=parseInt(match[1],16)-parseInt(text[2],16);
    assert(delta>=0 && delta+body.length<=parseInt(text[4],16));
    const start=parseInt(text[3],16)+delta;
    assert(exe.subarray(start,start+body.length).equals(body));
  }
  process.stdout.write(tool('./bench',[],input));
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
