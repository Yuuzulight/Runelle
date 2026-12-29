'use strict';

// Private comparison test. Only the pinned bootstrap blobs and fixed source
// fragments below enter the template interpreter. These blobs never run natively.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {decode} = require('./hosted');

function pin(bytes,expected) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'),expected);
  return bytes;
}

// The largest fixture includes a transport marker and one excess source
// byte. EOF never advances. A terminal fault is a model-only control.
const ioFailure = Symbol('read failure');
function snapshot(bytes,maximum,fail=false) {
  assert(Buffer.isBuffer(bytes) && bytes.length <= maximum);
  const data = Buffer.from(bytes);
  let cursor = 0;
  return () => {
    if (cursor < data.length) return data[cursor++];
    if (fail) throw ioFailure;
    return -1;
  };
}
const reject = Symbol('bad input');
function model(input,count,fail=false) {
  const parser = count === null;
  assert(parser || (Number.isInteger(count) && count >= 0 && count <= 265));
  const read = snapshot(input,parser ? 8194 : 265,fail);
  let mode = 0, size = 0, last = 0;
  try {
    if (parser) {
      let ch = read();
      if (ch >= 1 && ch <= 3) {
        mode = ch;
        ch = read();
      }
      while (ch !== -1) {
        if (size === 8192) throw reject;
        last = ch;
        size++;
        ch = read();
      }
      assert.equal(read(),-1);
    } else {
      while (size < count) {
        if (size === 264) throw reject;
        size++;
        last = read();
        if (last === -1) throw reject;
      }
      if (read() !== -1) throw reject;
    }
    return {status:0,bytes:Buffer.of(mode,size & 255,size >>> 8,last)};
  } catch (e) {
    if (e !== reject && e !== ioFailure) throw e;
    return {status:e === reject ? 2 : 3,bytes:Buffer.alloc(0)};
  }
}

module.exports = function checkReaders(seedBytes,compilerBytes) {
  const seed = decode(pin(seedBytes,'71d20ab511d44749d0b9cae9da51e0b544ec43b92b251fd05ee6184f4b0926a5'),false);
  const compiler = decode(pin(compilerBytes,'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895'),true);
  const parser = pin(readFileSync(join(__dirname,'parse.runelle')),
    'a2ab97fbe19250391955f0b2c5c939930291342881c34c970181e9d7f1bebf70').toString('ascii');
  const root = pin(readFileSync(join(__dirname,'root.runelle')),
    'c466748b9522dccd9ae0d22071c0e9ee8262534634e43c7f67beb0a9e2d2dde9').toString('ascii');
  function probe(source) {
    const input = Buffer.from(source);
    const built = compiler(input);
    assert.equal(built.status,0);
    assert.deepEqual(seed(input),built);
    return decode(built.bytes,true);
  }

  // Copy the real helper definitions and the initial transport handling.
  // The private suffix observes only mode, length and the last data byte.
  const scan = probe(parser.slice(0,parser.indexOf('art eat()'))+
    parser.slice(parser.indexOf('art main()'),parser.indexOf(' skip() header()'))+`
    while lt(-1,ch()){put(2,ch()) bump()}
    bump() if eq(ch(),-1){}else{bad()}
    write(get(29)) write(band(get(1),255)) write(shr(get(1),8)) write(get(2))
    return 0
  }`);
  const packs = new Map();
  for (const n of [0,1,264,265]) {
    packs.set(n,probe(root.slice(0,root.indexOf('art emit()'))+`
      art main()->Int{
        while lt(get(0),${n}){byte()}
        if eq(read(),-1){}else{bad()}
        write(0) write(band(get(0),255)) write(shr(get(0),8)) write(v())
        return 0
      }`));
  }
  const raw = probe('system art main()->Int{return read()}');
  for (let b=0; b<256; b++) {
    const read = snapshot(Buffer.of(b),1);
    assert.equal(read(),b);
    assert.equal(read(),-1);
    assert.deepEqual(raw(Buffer.of(b)),{status:b,bytes:Buffer.alloc(0)});
  }
  assert.deepEqual(raw(Buffer.alloc(0)),{status:-1,bytes:Buffer.alloc(0)});

  const state = require('./reader-state')(parser,root,probe);
  const {check:compare,prepare} = require('./compiler-snapshot')(state);
  let observations = 0, fixtures = 0;
  function check(input,count,status,bytes) {
    const expected = {status,bytes:Buffer.from(bytes)};
    assert.deepEqual(model(input,count),expected);
    observations += compare(input,count,false,status);
    const hosted = count === null ? scan : packs.get(count);
    for (let i=0; i<2; i++) assert.deepEqual(hosted(input),expected);
    fixtures++;
  }
  check(Buffer.alloc(8191,97),null,0,[0,255,31,97]);
  check(Buffer.of(0,128,255),null,0,[0,3,0,255]);
  check(Buffer.of(4),null,0,[0,1,0,4]);
  for (const mode of [0,1,2,3]) {
    const marker = mode ? Buffer.of(mode) : Buffer.alloc(0);
    const full = Buffer.concat([marker,Buffer.alloc(8192,65)]);
    check(marker,null,0,[mode,0,0,0]);
    check(full,null,0,[mode,0,32,65]);
    check(Buffer.concat([full,Buffer.of(0)]),null,2,[]);
  }
  check(Buffer.of(3,1,2,3),null,0,[3,3,0,3]);
  check(Buffer.alloc(0),0,0,[0,0,0,0]);
  check(Buffer.of(0),0,2,[]);
  check(Buffer.of(0),1,0,[0,1,0,0]);
  check(Buffer.of(255),1,0,[0,1,0,255]);
  check(Buffer.alloc(0),1,2,[]);
  check(Buffer.of(1,0),1,2,[]);
  check(Buffer.alloc(263),264,2,[]);
  check(Buffer.alloc(264,128),264,0,[0,8,1,128]);
  check(Buffer.alloc(265),264,2,[]);
  check(Buffer.alloc(264),265,2,[]);
  check(Buffer.alloc(265),265,2,[]);

  // No OS handle or failure injection into the interpreter. Distinguish
  // errors that would occur on the next read from earlier rejections.
  for (const [size,count,status] of [[0,null,3],[8192,null,3],[8193,null,2],
    [0,1,3],[1,1,3],[2,1,2],[264,264,3],[264,265,2]]) {
    compare(Buffer.alloc(size),count,true,status);
    assert.deepEqual(model(Buffer.alloc(size),count,true),{status,bytes:Buffer.alloc(0)});
  }
  for (const [input,count] of [[[],null],[Buffer.alloc(8195),null],[Buffer.alloc(266),1],
    ...[-1,0.5,266,NaN,'1'].map(n=>[Buffer.alloc(0),n])]) {
    assert.throws(()=>model(input,count),assert.AssertionError);
  }
  const source = Buffer.of(0,128,255);
  const a = snapshot(source,3), b = snapshot(source,3);
  source.fill(42);
  assert.deepEqual([a(),a(),b(),a(),a(),b(),a(),b(),b()],[0,128,0,255,-1,128,-1,255,-1]);
  assert.equal(observations,75091);
  console.log(observations,'hosted state observations, 18 slot, 11 operation and 5 frame rejections');
  console.log('Hosted reader checks: 256 bytes and EOF,',fixtures,'framing cases, 8 simulated faults and 8 malformed controls');
  return prepare();
};
