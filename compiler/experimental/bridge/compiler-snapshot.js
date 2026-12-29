'use strict';

// Test-local RNSB v1. No general cell operations or caller-selected inputs.
// Host input is a trusted synthetic Buffer. Only byte storage is accepted.
const assert = require('node:assert/strict');
const {isArrayBuffer,isUint8Array} = require('node:util').types;
const parser = 1, packager = 2;
function storage(b) {
  assert(isUint8Array(b) && Buffer.isBuffer(b) && Object.getPrototypeOf(b) === Buffer.prototype);
  for (const key of ['buffer','length','byteOffset','byteLength']) assert(!Object.hasOwn(b,key));
  assert(isArrayBuffer(b.buffer) && !b.buffer.resizable && !b.buffer.detached);
}

function encode(profile,input,failed) {
  assert(profile === parser || profile === packager);
  assert.equal(typeof failed,'boolean');
  storage(input);
  const mode = input.length && input[0] > 0 && input[0] < 4;
  assert(input.length <= (profile === parser ? (mode ? 8194 : 8193) : 265));
  const bytes = Buffer.alloc(profile === parser ? 8208 : 288);
  bytes.write('RNSB',0,'ascii');
  bytes[4] = 1;
  bytes[5] = profile;
  bytes[6] = failed ? 3 : 0;
  bytes.writeUInt16LE(input.length,8);
  bytes.set(input,12);
  return bytes;
}

// Verify a separate, exact-size private copy against an independently known
// source and terminal condition. No mutable byte view escapes this closure.
const failure = Symbol('terminal read error');
function open(profile,source,failed,wire) {
  storage(wire);
  storage(source);
  assert(profile === 1 || profile === 2);
  assert.equal(typeof failed,'boolean');
  const extent = profile === 1 ? 8208 : 288;
  assert.equal(wire.length,extent);
  assert(wire.byteOffset === 0 && wire.buffer.byteLength === extent && wire.buffer !== source.buffer);
  const frame = new Uint8Array(extent);
  frame.set(wire);
  assert.deepEqual(Array.from(frame.subarray(0,8)),[82,78,83,66,1,profile,failed ? 3 : 0,0]);
  assert(frame[10] === 0 && frame[11] === 0);
  const length = frame[8] + frame[9]*256;
  const marker = length !== 0 && [1,2,3].includes(frame[12]);
  const maximum = profile === 1 ? 8192 + Number(marker) + 1 : 264 + 1;
  assert(length <= maximum && length === source.length);
  for (let i=0; i<length; i++) assert.equal(frame[12+i],source[i]);
  for (let i=12+length; i<extent; i++) assert.equal(frame[i],0);
  let cursor = 0, attempts = 0;
  return Object.freeze({
    read() {
      assert(attempts < (profile === 1 ? 8195 : 265));
      attempts++;
      if (cursor < length) return frame[12+cursor++];
      if (frame[6] === 3) throw failure;
      return -1;
    },
    position() { return {cursor,attempts}; },
  });
}

// Derive the helper observations directly from the cursor without using the
// cell model. The diagnostic trace includes successful steps before a fault.
function observe(reader,n) {
  let look = 0, count = 0, mode = 0, status = 0;
  const trace = [];
  function record() {
    trace.push(mode,count%256,Math.floor(count/256),Number(look < 0),look < 0 ? 255 : look);
  }
  try {
    if (n === null) {
      look = reader.read();
      if ([1,2,3].includes(look)) {
        mode = look;
        look = reader.read();
      }
      while (look >= 0) {
        if (count === 8192) { status = 2; break; }
        count++;
        record();
        look = reader.read();
      }
      if (look === -1) {
        record();
        look = reader.read();
        assert.equal(look,-1);
        record();
      }
    } else {
      assert([0,1,264,265].includes(n));
      record();
      for (; count < n;) {
        if (count === 264) { status = 2; break; }
        count++;
        look = reader.read();
        if (look === -1) { status = 2; break; }
        record();
      }
      if (!status && reader.read() !== -1) status = 2;
    }
  } catch (error) {
    if (error !== failure) throw error;
    status = 3;
  }
  return {bytes:Buffer.from(trace),end:{look,count,mode,...reader.position(),status}};
}

function controls() {
  let rejected = 0;
  function invalid(fn) {
    assert.throws(fn,assert.AssertionError);
    rejected++;
  }
  for (const profile of [parser,packager]) {
    const payload = Buffer.alloc(256);
    for (let i=0; i<256; i++) payload[i] = i;
    const wire = encode(profile,payload,false);
    const verify = bytes => open(profile,payload,false,bytes);
    assert.deepEqual(wire,encode(profile,payload,false));
    for (const offset of [0,1,2,3,4,5,6,7,8,9,10,11,12,267,268,wire.length-1]) {
      const altered = Buffer.alloc(wire.length);
      altered.set(wire);
      altered[offset] ^= 1;
      invalid(()=>verify(altered));
    }
    invalid(()=>verify(Buffer.alloc(wire.length-1)));
    invalid(()=>verify(Buffer.alloc(wire.length+1)));
    invalid(()=>verify(new Uint8Array(wire)));
    invalid(()=>open(profile,payload,true,wire));
    invalid(()=>open(3-profile,payload,false,wire));
    invalid(()=>open(profile,wire.subarray(12,268),false,wire));
    const view = Buffer.alloc(wire.length+2).subarray(1,-1);
    view.set(wire);
    invalid(()=>verify(view));
    const shared = Buffer.from(new SharedArrayBuffer(wire.length));
    shared.set(wire);
    invalid(()=>verify(shared));
    const resizable = Buffer.from(new ArrayBuffer(wire.length,{maxByteLength:wire.length+1}));
    resizable.set(wire);
    invalid(()=>verify(resizable));
    invalid(()=>encode(profile,resizable.subarray(0,1),false));
    const detached = Buffer.alloc(8);
    structuredClone(detached.buffer,{transfer:[detached.buffer]});
    invalid(()=>encode(profile,detached,false));
    const shadow = Buffer.alloc(4);
    Object.defineProperty(shadow,'length',{value:0});
    invalid(()=>encode(profile,shadow,false));
    invalid(()=>encode(profile,shared.subarray(0,1),false));
    invalid(()=>encode(profile,[256],false));
    invalid(()=>encode(profile,payload,3));
    invalid(()=>encode(profile,Buffer.alloc(profile === parser ? 8194 : 266),false));
    // Even a zero extension into padding would change the EOF position.
    const padded = Buffer.alloc(wire.length);
    padded.set(wire);
    padded.writeUInt16LE(257,8);
    invalid(()=>verify(padded));
    // Also check the decoder's own cap with matching source and length.
    const excess = Buffer.alloc(profile === parser ? 8194 : 266);
    const forged = Buffer.alloc(wire.length);
    forged.set(wire.subarray(0,8));
    forged.writeUInt16LE(excess.length,8);
    invalid(()=>open(profile,excess,false,forged));
    const a = verify(wire), b = verify(wire);
    payload.fill(42);
    wire.fill(17);
    for (let i=0; i<256; i++) {
      assert.equal(a.read(),i);
      if (i%2 === 0) assert.equal(b.read(),i/2);
    }
    assert.equal(a.read(),-1);
    assert.equal(a.read(),-1);
    assert.equal(b.read(),128);
    const empty = Buffer.alloc(0);
    const fresh = encode(profile,empty,false);
    assert(fresh.subarray(12).every(x=>x === 0));
    assert.equal(open(profile,empty,false,fresh).read(),-1);
  }
  invalid(()=>encode(0,Buffer.alloc(0),false));
  invalid(()=>encode(parser,Buffer.alloc(8195,3),false));
  return rejected;
}

// Run both source closures on identical prefix traces. Compute the oracle
// by first non-space index, independently of the one-byte reader below.
function whitespace() {
  const rows = [];
  function add(data,failed) {
    const wire = encode(parser,data,failed);
    const r = open(parser,data,failed,wire);
    const marker = [1,2,3].includes(data[0]) ? 1 : 0;
    const first = data.subarray(marker).findIndex(b=>![9,10,13,32].includes(b));
    const stop = first === -1 ? data.length-marker : first;
    const excess = stop >= 8192 && data.length-marker > 8192;
    const terminal = !excess && first === -1;
    const cursor = marker + Math.min(stop+1,data.length-marker,8193);
    const end = {
      status:excess ? 2 : terminal && failed ? 3 : 0,
      look:terminal && !failed ? -1 : data[cursor-1] ?? 0,
      count:Math.min(cursor-marker,8192),cursor,
      attempts:cursor+Number(terminal),mode:marker ? data[0] : 0,
    };
    let look = 0, count = 0, mode = 0, status = 0;
    try {
      for (;;) {
        look = r.read();
        if (look < 0) break;
        if (count === 8192) { status = 2; break; }
        count++;
        if (r.position().cursor === 1 && look >= 1 && look <= 3) {
          mode = look;
          count = 0;
        } else if (!/[ \t\r\n]/.test(String.fromCharCode(look))) break;
      }
    } catch (e) {
      assert.equal(e,failure);
      status = 3;
    }
    assert.deepEqual({status,look,count,mode,...r.position()},end);
    rows.push({wire,end});
  }
  for (const failed of [false,true]) {
    const mixed = Buffer.of(2,32,9,13,10,97,32,255);
    for (let i=0;i<=mixed.length;i++) add(mixed.subarray(0,i),failed);
    for (const b of [0,1,2,3,11,12,128,255]) add(Buffer.of(32,b,9),failed);
    for (const marker of [Buffer.alloc(0),Buffer.of(3)]) {
      for (const length of [8191,8192,8193])
        add(Buffer.concat([marker,Buffer.alloc(length,32)]),failed);
      add(Buffer.concat([marker,Buffer.alloc(8191,9),Buffer.of(65,10)]),failed);
      add(Buffer.concat([marker,Buffer.alloc(8192,13),Buffer.of(255)]),failed);
    }
  }
  assert.equal(rows.length,54);
  return rows;
}

module.exports = function checkSnapshots(compare) {
  const negatives = controls();
  const fixtures = [];
  function check(input,n,fail,status) {
    const profile = n === null ? parser : packager;
    const wire = encode(profile,input,fail);
    const result = observe(open(profile,input,fail,wire),n);
    assert.deepEqual(result,compare(input,n,fail,status));
    fixtures.push({wire,n,end:result.end});
    return result.bytes.length/5;
  }
  // Extra boundary matrix. Terminal failure is observed only if reached.
  let cases = 0;
  for (const fail of [false,true]) {
    for (const delta of [-1,0,1]) {
      for (const marker of [0,1,2,3]) {
        const data = Buffer.alloc(8192+delta+Number(marker !== 0),128);
        if (marker) data[0] = marker;
        data[data.length-1] = 255;
        check(data,null,fail,delta === 1 ? 2 : fail ? 3 : 0);
        cases++;
      }
      const data = Buffer.alloc(264+delta,255);
      check(data,264,fail,delta === 1 ? 2 : fail ? 3 : delta === 0 ? 0 : 2);
      check(data,265,fail,delta === -1 && fail ? 3 : 2);
      cases += 2;
    }
  }
  assert.equal(cases,36);
  assert.equal(negatives,70);
  console.log(cases,'snapshot boundary cases and',negatives,'malformed snapshot controls');
  return {check,prepare:()=>require('./native-snapshot')(fixtures,whitespace())};
};
