'use strict';

// Private Linux test only. The full suite, including each expected result,
// must match the fixed manifest before any assembler/linker invocation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const image = require('./snapshot-elf');

function pinned(file,hash) {
  const data = fs.readFileSync(join(__dirname,file));
  assert.equal(createHash('sha256').update(data).digest('hex'),hash);
  return data.toString('ascii');
}

function pair({status,look,count,cursor,attempts,mode}) {
  const bytes = Buffer.alloc(16);
  bytes.writeUInt32LE(status,0);
  bytes.writeInt32LE(look,4);
  [count,cursor,attempts,mode].forEach((x,i)=>bytes.writeUInt16LE(x,8+2*i));
  return bytes;
}

function exact(actual,expected) {
  assert(actual.equals(expected),'unexpected snapshot probe image');
}

// Every byte, including headers, access instructions, displacement fields,
// permissions, relocation, payload and padding, must affect acceptance.
// Corruptions are private comparison buffers and never reach a tool.
function mutations(expected) {
  const bad = Buffer.from(expected);
  for (let i=0; i<bad.length; i++) {
    bad[i] ^= 1;
    assert.throws(()=>exact(bad,expected),assert.AssertionError);
    bad[i] ^= 1;
  }
  assert.throws(()=>exact(bad.subarray(1),expected),assert.AssertionError);
  assert.throws(()=>exact(Buffer.concat([bad,Buffer.of(0)]),expected),assert.AssertionError);
  return bad.length+2;
}

module.exports = function prepare(fixtures) {
  assert.equal(fixtures.length,71);
  const digest = createHash('sha256');
  const rows = fixtures.map(({wire,n,end})=>{
    assert([null,0,1,264,265].includes(n));
    assert.equal(wire.length,n === null ? 8208 : 288);
    const frame = Buffer.alloc(wire.length);
    frame.set(wire);
    const result = pair(end);
    digest.update(Buffer.of(n === null ? 1 : 2,n & 255,n >>> 8)).update(frame).update(result);
    return {frame,n,result};
  });
  assert.equal(digest.digest('hex'),'3294650bf2525bb643d2d850224cbfd7c474beaed486af285cd455a3fd8f4d8c');
  return function qualify() {
    assert.equal(process.platform+'-'+process.arch,'linux-x64');
    assert.deepEqual(process.argv.slice(2),['--bridge']);
    const source = pinned('snapshot-probe.S','8d49ae67a2f29493b4c0e126fda5429afe39c8276e53e4104577f08be03d14a7');
    const script = pinned('snapshot-probe.ld','b1f1bd0c518835da5cd211d953d04b8eed3c0e8c85446edc091871f1a1637825');
    const cwd = fs.mkdtempSync('/tmp/runelle-snapshot-');
    function run(file,args,input) {
      return execFileSync(file,args,{cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
        input,timeout:2000,maxBuffer:65536,stdio:[input ? 'pipe' : 'ignore','pipe','pipe']});
    }
    try {
      fs.writeFileSync(join(cwd,'layout.ld'),script,{flag:'wx',mode:0o400});
      const tested = new Set();
      let negatives = 0;
      for (const [i,{frame,n}] of rows.entries()) {
        const asm = source.replaceAll('PROFILE',n === null ? '1' : '2').replaceAll('DEMAND',String(n ?? 0));
        const object = image(n,frame,false);
        const linked = image(n,frame,true);
        if (!tested.has(n)) {
          negatives += mutations(object)+mutations(linked);
          tested.add(n);
        }
        fs.writeFileSync(join(cwd,'frame.bin'),frame,{mode:0o600});
        run('as',['--64','-o','probe.o'],asm);
        exact(fs.readFileSync(join(cwd,'probe.o')),object);
        run('ld',['-s','--build-id=none','-T','layout.ld','probe.o','-o','probe'+i]);
        const path = join(cwd,'probe'+i);
        exact(fs.readFileSync(path),linked);
        fs.chmodSync(path,0o500);
      }
      assert.equal(tested.size,5);
      for (const [i,{frame,n,result}] of rows.entries()) {
        const path = join(cwd,'probe'+i);
        exact(fs.readFileSync(path),image(n,frame,true));
        const out = run(path,[]);
        assert.deepEqual(out,Buffer.concat([result,result]));
      }
      console.log(rows.length,'validated Linux snapshot probes called twice,',negatives,'image controls');
    } finally {
      fs.rmSync(cwd,{recursive:true,force:true});
    }
  };
};
