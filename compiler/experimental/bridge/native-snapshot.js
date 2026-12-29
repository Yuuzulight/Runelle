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

function matches(actual,expected) {
  return actual.equals(expected);
}

function exact(actual,expected) {
  assert(matches(actual,expected),'unexpected snapshot probe image');
}

// Every byte, including headers, access instructions, displacement fields,
// permissions, relocation, payload and padding, must affect acceptance.
// Corruptions are private comparison buffers and never reach a tool.
function mutations(expected) {
  const bad = Buffer.from(expected);
  for (let i=0; i<bad.length; i++) {
    bad[i] ^= 1;
    assert.equal(matches(bad,expected),false);
    bad[i] ^= 1;
  }
  assert.throws(()=>exact(bad.subarray(1),expected),assert.AssertionError);
  assert.throws(()=>exact(Buffer.concat([bad,Buffer.of(0)]),expected),assert.AssertionError);
  return bad.length+2;
}

module.exports = function prepare(fixtures,spaces) {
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
  const hash = createHash('sha256');
  const prefixes = spaces.map(({wire,end})=>{
    const frame = Buffer.from(wire), result = pair(end);
    hash.update(frame).update(result);
    return {frame,result,n:null};
  });
  assert.equal(hash.digest('hex'),'a4e744560e356719520656ac38eadb6d0e4af01d6ede80e81b0f0dc736662d75');
  return function qualify(reader) {
    assert.equal(process.platform+'-'+process.arch,'linux-x64');
    assert.deepEqual(process.argv.slice(2),['--bridge']);
    const source = pinned('snapshot-probe.S','3781ee1b026d39cb04b5f0be79df5e5249dc8f5a43ffc1d6c2bfa962f785dcf0');
    const script = pinned('snapshot-probe.ld','b1f1bd0c518835da5cd211d953d04b8eed3c0e8c85446edc091871f1a1637825');
    const {rows:tokenRows,fields:fieldRows,decimals:decimalRows,numbers:numberRows,prefixes:limitRows,fixes:fixRows} = require('./token-snapshot')();
    const cwd = fs.mkdtempSync('/tmp/runelle-snapshot-');
    function run(file,args,input) {
      return execFileSync(file,args,{cwd,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
        input,timeout:2000,maxBuffer:65536,stdio:[input ? 'pipe' : 'ignore','pipe','pipe']});
    }
    try {
      fs.writeFileSync(join(cwd,'layout.ld'),script,{flag:'wx',mode:0o400});
      fs.writeFileSync(join(cwd,'number.ld'),script.replace('0x402000','0x403000'),{flag:'wx',mode:0o400});
      const specialize = require('./snapshot-lowering');
      const lowered = specialize(reader,cwd,run,pinned);
      assert.equal(reader.scanners.length,2);
      const scanners = reader.scanners.map((s,i)=>specialize(s,cwd,run,pinned,i+1));
      // Replace only the original handwritten parser loop. All header and
      // padding checks, the driver and the returned pair remain unchanged.
      const start = source.indexOf('# bump consumes first');
      const stop = source.indexOf('.else',start);
      assert(start > 0 && stop > start);
      const adapted = source.slice(0,start)+`
    push rbp
    push r13
    push r14
    xor r13d,r13d
    lea rbp,[rsp-8]
    call .Lreader
    mov ecx,r13d
    pop r14
    pop r13
    pop rbp
    {disp32} jmp .Lresult
.Lreader:
    .incbin "reader.bin"
`+source.slice(stop);
      const generated = rows.filter(row=>row.n === null).map(row=>({...row,body:lowered.expected}));
      assert.equal(generated.length,43);
      const whitespace = scanners.flatMap(probe=>prefixes.map(row=>({...row,body:probe.expected,probe})));
      const token = specialize(reader.token,cwd,run,pinned,3);
      const tokens = tokenRows.map(row=>({...row,body:token.expected,probe:token}));
      const field = specialize(reader.field,cwd,run,pinned,4);
      const fields = fieldRows.map(row=>({...row,body:field.expected,probe:field}));
      const decimal = specialize(reader.decimal,cwd,run,pinned,5);
      const decimals = decimalRows.map(row=>({...row,body:decimal.expected,probe:decimal}));
      const number = specialize(reader.number,cwd,run,pinned,6);
      const numbers = numberRows.map(row=>({...row,body:number.expected,probe:number}));
      const limit = specialize(reader.prefix,cwd,run,pinned,7);
      const limits = limitRows.map(row=>({...row,body:limit.expected,probe:limit}));
      const fix = specialize(reader.fix,cwd,run,pinned,8);
      // Assemble an independent expected jump as data only. No fixture
      // bytes enter the assembler and this reference is never linked.
      run('as',['--64','-o','jump.o'],'.text\n{disp32} jmp 1f\nret\n1: ret\n');
      assert.match(run('readelf',['-r','jump.o']).toString(),/no relocations/);
      run('objcopy',['-O','binary','-j','.text','jump.o','jump.bin']);
      const jump = fs.readFileSync(join(cwd,'jump.bin'));
      assert.equal(jump.toString('hex'),'e901000000c3c3');
      for (const row of fixRows) {
        if (!row.result[0]) assert.deepEqual(row.trace.subarray(8,15),jump);
      }
      const fixes = fixRows.map(row=>({...row,body:fix.expected,probe:fix}));
      const suite = [...rows,...generated,...whitespace,...tokens,...fields,...decimals,...numbers,...limits,...fixes];
      const tested = new Set();
      let negatives = 0;
      for (const [i,{frame,n,body,capacity,probe=lowered}] of suite.entries()) {
        const output = n === 'fix' || n === 'number' || n === 'prefix';
        const width = n === 'fix' ? 7 : n === 'prefix' ? 6 : 5;
        if (output) assert(Number.isInteger(capacity) && capacity>=0 && capacity<=width);
        const asm = (body ? adapted.replace('reader.bin',probe.file) : source)
          .replaceAll('OUTLEN',String(width))
          .replaceAll('CAPACITY',String(capacity ?? 0))
          .replaceAll('TRACE',output ? '3' : n === 'decimal' ? '2' : n === 'field' ? '1' : '0')
          .replaceAll('PROFILE',output || n === 'decimal' || n === 'token' || n === 'field' ? '3' : n === null ? '1' : '2').replaceAll('DEMAND',String(Number.isInteger(n) ? n : 0));
        const object = image(n,frame,false,body,capacity);
        const linked = image(n,frame,true,body,capacity);
        const layout = body ? probe.file : n;
        if (!tested.has(layout)) {
          negatives += mutations(object)+mutations(linked);
          tested.add(layout);
        }
        fs.writeFileSync(join(cwd,'frame.bin'),frame,{mode:0o600});
        run('as',['--64','-o','probe.o'],asm);
        exact(fs.readFileSync(join(cwd,'probe.o')),object);
        run('ld',['-s','--build-id=none','-T',output ? 'number.ld' : 'layout.ld','probe.o','-o','probe'+i]);
        const path = join(cwd,'probe'+i);
        const actual = fs.readFileSync(path);
        exact(actual,linked);
        if (body) probe.verifyLinked(actual);
        fs.chmodSync(path,0o500);
      }
      assert.equal(tested.size,14);
      for (const [i,{frame,n,result,body,trace,capacity}] of suite.entries()) {
        const path = join(cwd,'probe'+i);
        exact(fs.readFileSync(path),image(n,frame,true,body,capacity));
        const out = run(path,[]);
        assert.deepEqual(out,Buffer.concat(trace ? [result,result,trace,trace] : [result,result]));
      }
      console.log(rows.length,'assembly and',generated.length,'Runelle reader and',whitespace.length,'whitespace and',tokens.length,'token and',fields.length,'field and',decimals.length,'decimal and',numbers.length,'number and',limits.length,'limit and',fixes.length,'fixup probes called twice,',negatives,'image controls');
    } finally {
      fs.rmSync(cwd,{recursive:true,force:true});
    }
  };
};
