'use strict';

// Test-only state machine. These are physical bootstrap cell numbers,
// not offsets from a caller-supplied base. No externally writable state.
const assert = require('node:assert/strict');
const scan = Object.freeze({look:0,count:1,limit:8192});
const pack = Object.freeze({look:1,count:0,limit:264});
function slot(profile,index) {
  assert(profile === scan || profile === pack);
  if (index === 0 || index === 1) return index;
  if (index === 29 && profile === scan) return 2;
  assert.fail('outside reader frame');
}
function checked(profile,index,value) {
  const offset = slot(profile,index);
  assert(Number.isInteger(value));
  if (index === profile.look) assert(value >= -1 && value <= 255);
  else if (index === profile.count) assert(value >= 0 && value <= profile.limit);
  else assert(value >= 0 && value <= 3);
  return offset;
}

function frame(profile,input,fail=false) {
  assert(profile === scan || profile === pack);
  assert(Buffer.isBuffer(input) && typeof fail === 'boolean');
  assert(input.length <= (profile === scan ? 8194 : 265));
  const data = Buffer.from(input);
  const cells = new Int32Array(profile === scan ? 3 : 2);
  let cursor = 0, attempts = 0, status = null, started = false;
  const get = i => cells[slot(profile,i)];
  function put(i,value) {
    cells[checked(profile,i,value)] = value;
  }
  function read() {
    attempts++;
    if (cursor !== data.length) return data[cursor++];
    if (fail) throw 3;
    return -1;
  }
  function bump() {
    put(0,read());
    if (get(0) !== -1) {
      if (get(1) >= 8192) throw 2;
      put(1,get(1)+1);
    }
  }
  function step(op) {
    assert.equal(status,null,'terminal reader');
    try {
      if (profile === scan) {
        if (!started) {
          assert.equal(op,'start');
          started = true;
          bump();
          if (get(0) > 0 && get(0) < 4) {
            put(29,get(0));
            put(1,0);
            bump();
          }
        } else if (op === 'bump') {
          // Cap total reads at marker + full source + two EOF observations.
          assert(attempts < 8195);
          bump();
        } else {
          assert.equal(op,'end');
          if (get(0) !== -1) throw 2;
          status = 0;
        }
      } else if (op === 'byte') {
        if (get(0) >= 264) throw 2;
        put(0,get(0)+1);
        put(1,read());
        if (get(1) < 0) throw 2;
      } else {
        assert.equal(op,'end');
        if (read() !== -1) throw 2;
        status = 0;
      }
    } catch (e) {
      if (e !== 2 && e !== 3) throw e;
      status = e;
    }
    return status;
  }
  function view() {
    return {look:get(profile.look),count:get(profile.count),mode:profile === scan ? get(29) : 0,
      cursor,attempts,status};
  }
  return {step,view};
}

// Observe after the real startup sequence and after every returning
// helper. Five bytes distinguish EOF from ff and preserve the entire count.
// This transcript is private comparison data, never compiler output.
module.exports = function stateChecks(parser,root,probe) {
  const begin = parser.slice(parser.indexOf('art main()'),parser.indexOf(' skip() header()'));
  const scanner = probe(parser.slice(0,parser.indexOf('art eat()'))+`
    art trace()->Int{
      write(get(29)) write(band(get(1),255)) write(shr(get(1),8))
      write(eq(ch(),-1)) write(band(ch(),255)) return 0
    }
    ${begin}
      trace()
      while lt(-1,ch()){bump() trace()}
      bump() trace()
      if eq(ch(),-1){}else{bad()}
      return 0
    }`);
  const packers = new Map();
  for (const n of [0,1,264,265]) {
    packers.set(n,probe(root.slice(0,root.indexOf('art emit()'))+`
      art trace()->Int{
        write(0) write(band(get(0),255)) write(shr(get(0),8))
        write(eq(v(),-1)) write(band(v(),255)) return 0
      }
      art main()->Int{
        trace()
        while lt(get(0),${n}){byte() trace()}
        if eq(read(),-1){}else{bad()}
        return 0
      }`));
  }

  // Reject malformed state descriptors before Int32 coercion. Neither
  // descriptor values nor adversarial operations enter a hosted probe.
  const invalid = [
    [scan,2,0],[pack,29,0],[scan,-1,0],[pack,1.5,0],[scan,'0',0],
    [scan,29,4],[scan,29,-1],[scan,0,-2],[pack,1,256],[scan,1,8193],
    [pack,0,265],[pack,0,-1],[scan,1,2**32],[scan,0,NaN],[pack,1,0.5],
    [scan,1,2147483648],[pack,0,-2147483649],[{...scan},0,0],
  ];
  for (const row of invalid) assert.throws(()=>checked(...row),assert.AssertionError);
  const malformed = [
    [scan,[],'bump'],[scan,[],'end'],[scan,['start'],'start'],
    [scan,['start'],'byte'],[pack,[],'start'],[pack,[],'bump'],
    [pack,[],0],[scan,['start'],'put'],[pack,['end'],'byte'],
    [pack,['byte'],'end'],[scan,['start','end'],'bump'],
  ];
  for (const [profile,steps,bad] of malformed) {
    const f = frame(profile,Buffer.alloc(0));
    for (const op of steps) f.step(op);
    const before = f.view();
    assert.throws(()=>f.step(bad),assert.AssertionError);
    assert.deepEqual(f.view(),before);
  }

  for (const args of [[scan,Buffer.alloc(8195)],[pack,Buffer.alloc(266)],
    [scan,[]],[pack,Buffer.alloc(1),1],[{...pack},Buffer.alloc(1)]])
    assert.throws(()=>frame(...args),assert.AssertionError);

  // Interleave independent frames, alter the caller's original Buffer
  // and a returned view, then check a new invocation starts at zero.
  const input = Buffer.of(3,255,0);
  const a = frame(scan,input), b = frame(pack,input);
  input.fill(9);
  a.step('start'); b.step('byte'); a.view().count = 999;
  assert.deepEqual(a.view(),{look:255,count:1,mode:3,cursor:2,attempts:2,status:null});
  assert.deepEqual(b.view(),{look:3,count:1,mode:0,cursor:1,attempts:1,status:null});
  a.step('bump'); b.step('byte');
  assert.equal(a.view().look,0);
  assert.equal(b.view().look,255);
  assert.equal(a.step('end'),2);
  assert.equal(b.step('end'),2);
  for (const profile of [scan,pack])
    assert.deepEqual(frame(profile,input).view(),{look:0,count:0,mode:0,cursor:0,attempts:0,status:null});

  // Last writes on abort cannot be observed after a bootstrap process
  // exits. Pin their order here from the helper bodies.
  for (const [profile,data,ops,fail,look,count,mode,attempts,status] of [
    [scan,[3],['start'],true,3,0,3,2,3],
    [scan,[3,65],['start','bump'],true,65,1,3,3,3],
    [pack,[7],['byte','byte'],true,7,2,0,2,3],
    [pack,[7],['byte','byte'],false,-1,2,0,2,2],
    [pack,[7],['byte','end'],true,7,1,0,2,3],
    [pack,[7,8],['byte','end'],true,7,1,0,2,2],
  ]) {
    const f = frame(profile,Buffer.from(data),fail);
    for (const op of ops) f.step(op);
    const final = {look,count,mode,cursor:data.length,attempts,status};
    assert.deepEqual(f.view(),final);
    assert.throws(()=>f.step('end'),assert.AssertionError);
    assert.deepEqual(f.view(),final);
  }

  // Use distinct bytes so a stale lookahead cannot accidentally match.
  for (const excess of [false,true]) {
    const data = Buffer.alloc(excess ? 8194 : 8193,65);
    data[0] = 3;
    if (excess) data[8193] = 255;
    const parserFrame = frame(scan,data,true);
    parserFrame.step('start');
    for (let i=1; i<8192; i++) assert.equal(parserFrame.step('bump'),null);
    assert.equal(parserFrame.step('bump'),excess ? 2 : 3);
    assert.deepEqual(parserFrame.view(),{look:excess ? 255 : 65,count:8192,
      mode:3,cursor:data.length,attempts:8194,status:excess ? 2 : 3});

    const prefix = Buffer.alloc(excess ? 265 : 264,128);
    if (excess) prefix[264] = 42;
    const packFrame = frame(pack,prefix,true);
    for (let i=0; i<264; i++) assert.equal(packFrame.step('byte'),null);
    assert.equal(packFrame.step('byte'),2);
    assert.deepEqual(packFrame.view(),{look:128,count:264,mode:0,cursor:264,attempts:264,status:2});
  }

  return function compare(input,n,fail,expected) {
    const isScan = n === null;
    assert(isScan || packers.has(n));
    const f = frame(isScan ? scan : pack,input,fail);
    const bytes = [];
    function record() {
      const {look,count,mode,status} = f.view();
      if (status === null) bytes.push(mode,count & 255,count >>> 8,Number(look === -1),look & 255);
    }
    if (isScan) {
      f.step('start');
      record();
      while (f.view().status === null && f.view().look !== -1) {
        f.step('bump');
        record();
      }
      if (f.view().status === null) { f.step('bump'); record(); }
    } else {
      record();
      for (let i=0; i<n && f.view().status === null; i++) {
        f.step('byte');
        record();
      }
    }
    if (f.view().status === null) f.step('end');
    const end = f.view();
    assert.equal(end.status,expected);
    if (isScan && end.count === 8192) {
      assert.equal(end.attempts,8193+Number(end.mode !== 0)+Number(expected === 0));
      if (expected === 2) assert.equal(end.look,input.at(-1));
    }
    if (n === 265) assert.equal(end.attempts,264);
    if (!fail) {
      const hosted = isScan ? scanner : packers.get(n);
      assert.deepEqual(hosted(input),{status:expected,bytes:Buffer.from(bytes)});
    }
    return {bytes:Buffer.from(bytes),end};
  };
};

// Reuse the established independent reader model. Reach the desired
// count by consuming zeroes so no private startup marker is selected.
module.exports.bumpOracle=function(count,bytes,error,times) {
  assert(Number.isInteger(count) && count>=0 && count<=8192);
  assert(times===1 || times===2);
  assert(Array.isArray(bytes) && bytes.length<=4 && typeof error==='boolean');
  for (const n of bytes) assert(Number.isInteger(n) && n>=0 && n<=255);
  assert(count || !(bytes[0]>=1 && bytes[0]<=3));
  const reader=frame(scan,Buffer.concat([Buffer.alloc(count),Buffer.from(bytes)]),error);
  for (let i=0;i<count+times;i++) if (reader.step(i?'bump':'start')) break;
  return reader.view();
};
