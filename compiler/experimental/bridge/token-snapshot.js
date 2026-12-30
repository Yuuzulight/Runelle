'use strict';

// Private, fixed bootstrap scan corpus. Profile 3 has a full u32 extent,
// no mode marker and at most one byte beyond the last permitted read.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {isArrayBuffer} = require('node:util').types;
const size = 65552, max = 65538;

function owned(b) {
  assert(Buffer.isBuffer(b) && Object.getPrototypeOf(b) === Buffer.prototype);
  for (const k of ['length','buffer','byteOffset','byteLength']) assert(!Object.hasOwn(b,k));
  assert(isArrayBuffer(b.buffer) && !b.buffer.resizable && !b.buffer.detached);
}
function frameOf(input,fail) {
  owned(input);
  assert(input.length <= max && typeof fail === 'boolean');
  const frame = Buffer.alloc(size);
  frame.write('RNSB','ascii');
  frame.set([1,3,fail ? 3 : 0,0],4);
  frame.writeUInt32LE(input.length,8);
  frame.set(input,12);
  return frame;
}
function validate(input,fail,wire) {
  owned(input);
  owned(wire);
  assert(typeof fail === 'boolean' && wire.buffer !== input.buffer);
  assert(wire.byteOffset === 0 && wire.length === size && wire.buffer.byteLength === size);
  const copy = Buffer.alloc(size);
  copy.set(wire);
  assert.deepEqual([...copy.subarray(0,8)],[82,78,83,66,1,3,fail ? 3 : 0,0]);
  const length = copy.readUInt32LE(8);
  assert(length <= max && length === input.length);
  assert(copy.subarray(12,12+length).equals(input));
  for (let i=12+length;i<size;i++) assert.equal(copy[i],0);
  return copy;
}

// Independent prefix oracle. Derive the key from the collected letters,
// including partial keys visible when the next read fails. The source
// computes the same value incrementally with checked multiply/add.
function oracle(input,fail,trace=null,decimal=null,capacity=undefined,limit=false,fix=null) {
  let cursor=0, attempts=0, count=0, look=0, key=0, status=0;
  const reject = () => { throw 2; };
  function read() {
    attempts++;
    if (cursor === input.length && fail) throw 3;
    look = cursor === input.length ? -1 : input[cursor++];
    if (++count > 65537) reject();
  }
  const lower = () => look >= 97 && look <= 122;
  function suffix(word) {
    while (lower()) {
      if (word === 'genera') {
        for (const c of 'te') {
          if (look !== c.charCodeAt(0)) reject();
          read();
        }
        if (lower()) reject();
        key = -2;
        return;
      }
      if (word.length === 6) reject();
      word += String.fromCharCode(look);
      key = [...word].reduce((sum,c,i)=>sum+(c.charCodeAt(0)-96)*32**(word.length-i-1),0);
      read();
    }
    key += 256;
  }
  function scan() {
    while ([9,10,13,32].includes(look)) read();
    if (lower()) { key = 0; suffix(''); }
    else if (look >= 48 && look <= 57) key = 0;
    else if (look >= 65 && look <= 90) {
      key = look-64;
      const first = String.fromCharCode(look+32);
      read();
      suffix(first);
      if (key === 9940) key = 255;
      else if (key < 257) reject();
      else key = -key;
    } else if (look === -1) key = -1;
    else {
      if (look < 33 || look > 126) reject();
      key = look;
      read();
    }
    if (trace) {
      const row = Buffer.alloc(16);
      [key,look,count,cursor].forEach((x,i)=>row.writeInt32LE(x,4*i));
      trace.push(row);
    }
  }
  try {
    read();
    if (limit && ![9,10,13,32].includes(look)) reject();
    scan();
    if (limit && key !== 0) reject();
    if (fix) {
      const {state,word} = fix;
      // cell 19 and word index become one after the jump opcode.
      // The initial word must finish before the skipped ret can append.
      state[6] = Math.min(capacity,6);
      if (!capacity) reject();
      state[4] = state[5] = state[7] = 1;
      if (capacity < 5) reject();
      state[5] = 5;
      if (capacity < 6) reject();
      state[5] = 6;
      if (key !== 609900366) reject();
      scan();
      state.writeInt32LE(word.readInt32LE(1),0);
      state[16] = 4; // Completed rewrite, no change to pc or length.
      if (capacity < 7) reject();
      state[5] = state[6] = 7;
      if (key !== -1) reject();
      state.set(word,8);
      state[15] = 7;
    } else if (decimal) {
      // Unsigned, unbounded reference with a single magnitude test. The
      // source instead protects each signed operation before executing it.
      const negative = key === 45;
      decimal.writeInt32LE(Number(negative),4);
      if (negative) scan();
      if (key !== 0) reject();
      const maximum = negative ? 2147483648n : 2147483647n;
      let magnitude = 0n;
      while (look >= 48 && look <= 57) {
        const candidate = magnitude*10n + BigInt(look-48);
        if (candidate > maximum) reject();
        magnitude = candidate;
        // A failed bump exposes the committed negative prefix.
        decimal.writeInt32LE(Number(-magnitude),0);
        read();
      }
      if (!negative) decimal.writeInt32LE(Number(magnitude),0);
      if (limit) {
        if (![9,10,13,32].includes(look)) reject();
        // Each complete emit advances pc by one. imm saves pc before
        // word writes anything, then advances only on full completion.
        decimal[6] = capacity;
        decimal[5] = Math.min(2,capacity);
        if (capacity < 2) reject();
        decimal[7] = 2;
        if (capacity < 6) reject();
        decimal[5] = 6;
      } else if (capacity !== undefined) {
        // Independent logical output model. The source pc advances once
        // after emit and again only after all four word stores succeed.
        decimal[6] = capacity;
        if (!capacity) reject();
        decimal[5] = decimal[7] = 1;
        if (capacity < 5) reject();
        decimal[5] = 5;
      }
      scan();
      if (limit) {
        decimal.set([65,189],8);
        decimal.writeUInt32LE(decimal.readUInt32LE(0),10);
        decimal[14] = 6;
      } else if (capacity !== undefined) {
        decimal[8] = 184;
        decimal.writeInt32LE(decimal.readInt32LE(0),9);
        decimal[13] = 5;
      }
    } else if (trace) {
      if (key < 257) reject();
      scan();
      if (key !== 58) reject();
      scan();
      if (key !== 255) reject();
      scan();
    }
  } catch (e) {
    if (e !== 2 && e !== 3) throw e;
    status = e;
  }
  assert(attempts <= max && attempts-count === Number(status === 3));
  const result = Buffer.alloc(16);
  result[0] = status;
  result[1] = attempts-count;
  result.writeInt16LE(look,2);
  result.writeUInt32LE(count,4);
  result.writeInt32LE(key,8);
  result.writeUInt32LE(cursor,12);
  return result;
}

module.exports = function tokens() {
  const input = Buffer.of(97), wire = frameOf(input,false);
  const snapshot = validate(input,false,wire);
  wire[12] = 98;
  input[0] = 99;
  assert.equal(snapshot[12],97);
  const original = Buffer.of(97);
  const controls = [()=>frameOf(Buffer.alloc(max+1),false),()=>frameOf(original,1),
    ()=>validate(snapshot,false,snapshot),()=>validate(original,false,snapshot.subarray(1)),
    ()=>validate(original,false,Buffer.alloc(size+1).subarray(0,size)),
    ()=>validate(original,true,snapshot),()=>validate(original,false,new Uint8Array(size))];
  for (const i of [0,4,5,6,7,8,9,10,11,12,13,size-1]) {
    const bad = Buffer.alloc(size);
    bad.set(snapshot);
    bad[i] ^= 1;
    controls.push(()=>validate(original,false,bad));
  }
  for (const invalid of controls) assert.throws(invalid,assert.AssertionError);

  const rows = [], hash = createHash('sha256');
  function add(data,fail) {
    const frame = validate(data,fail,frameOf(data,fail));
    const result = oracle(data,fail);
    hash.update(frame).update(result);
    rows.push({frame,result,n:'token'});
  }
  for (const fail of [false,true]) {
    for (const text of ['generate!','Int ',' \t\r\nabcdeZ']) {
      for (let i=0;i<=text.length;i++) add(Buffer.from(text.slice(0,i)),fail);
    }
    for (const text of ['generax','generatx','generatea','Generate','generA','zzzzzz','zzzzzzz',
      'Zzzzzz!','Intx','AbC','A','0','9a','!', '~',';foo']) add(Buffer.from(text),fail);
    for (const b of [0,1,2,3,11,31,127,128,255]) add(Buffer.of(b),fail);
    for (const n of [65535,65536,65537,65538]) add(Buffer.alloc(n,32),fail);
    for (const tail of ['a','a!','+','0',' ']) add(Buffer.concat([Buffer.alloc(65536,9),Buffer.from(tail)]),fail);
  }
  assert.equal(hash.digest('hex'),'71c7ec1c34b0158ca2b24d153ec91d78dd867f57f2d31ff8633454c4b0f1b4c8');
  console.log(rows.length,'bootstrap token snapshots and',controls.length,'invalid frame controls');
  const decimals = decimalRows();
  return {rows,fields:fieldRows(),decimals,numbers:numberRows(decimals),prefixes:limitRows(),fixes:fixRows()};
};

function fieldRows() {
  const rows = [], hash = createHash('sha256');
  function add(input,fail) {
    const frame = validate(input,fail,frameOf(input,fail));
    const completed = [];
    const result = oracle(input,fail,completed);
    assert(completed.length <= 4);
    const trace = Buffer.concat([Buffer.alloc(16*(4-completed.length)),...completed]);
    hash.update(frame).update(result).update(trace);
    rows.push({n:'field',frame,result,trace});
  }
  for (const failed of [false,true]) {
    const path = Buffer.from('alpha:Int,');
    for (let i=0;i<=path.length;i++) add(path.subarray(0,i),failed);
    for (const text of ['name : Int )','a:Int','a:Int!','zzzzzz:Int foo','a:Int Int','ab:Int 9',
      'a:Int generate','a:Int generaX','x:Int generatx','x:Int zzzzzzz','x:Int AbC',
      ' \tx\n:\rInt\tother','x:Int:','generate:Int','Int:Int','0:Int','x:Intx','x:int',
      'x;Int','x::Int','x:0','x:','x:In','x:Int1','x:IntZ','x:Int\x00','x:Int\xff',
      'x\x00:Int','x:\xff','x:Int abcdef','x:Int abcdefg']) add(Buffer.from(text,'latin1'),failed);
    // The failing read can occur while scanning the name, colon,
    // type or following token. A completed digit leaves lookahead intact.
    for (const text of ['a:', 'a:I','a:Int','a:Int,','a:Int,!', 'a:Int 1','a:Int a']) {
      const tail = Buffer.from(text);
      for (const length of [65536,65537,65538])
        add(Buffer.concat([Buffer.alloc(length-tail.length,32),tail]),failed);
    }
  }
  assert.equal(hash.digest('hex'),'16ceec0debe28f8471f1001c051a2e3f7004aba4645a5a74d2fc467e42960d52');
  return rows;
}

function decimalRows() {
  const rows = [], hash = createHash('sha256');
  function add(input,fail,known) {
    const frame = validate(input,fail,frameOf(input,fail));
    const cells = Buffer.alloc(16), completed = [];
    const result = oracle(input,fail,completed,cells);
    assert(completed.length <= 3);
    const trace = Buffer.concat([cells,Buffer.alloc(16*(3-completed.length)),...completed]);
    if (known) assert.deepEqual([result[0],cells.readInt32LE(0),cells.readInt32LE(4),
      result.readInt16LE(2),result.readUInt32LE(4),result.readInt32LE(8),result.readUInt32LE(12)],known);
    hash.update(frame).update(result).update(trace);
    rows.push({n:'decimal',frame,result,trace});
  }
  // Explicit final states include errors before and after sign correction.
  add(Buffer.from('2147483647'),false,[0,2147483647,0,-1,11,-1,10]);
  add(Buffer.from('-2147483648'),false,[0,-2147483648,1,-1,12,-1,11]);
  add(Buffer.from('2147483648'),true,[2,-214748364,0,56,10,0,10]);
  add(Buffer.from('-2147483649'),true,[2,-214748364,1,57,11,0,11]);
  add(Buffer.from('42'),true,[3,-42,0,50,2,0,2]);
  add(Buffer.from('42 '),true,[3,42,0,32,3,0,3]);
  add(Buffer.from('-0 7'),true,[0,0,1,55,4,0,4]);
  for (const fail of [false,true]) {
    for (const path of ['2147483648!','-2147483649!']) {
      for (let i=0;i<=path.length;i++) add(Buffer.from(path.slice(0,i)),fail);
    }
    for (const text of ['0','-0','00','- 0','000000000002147483647','-0002147483648',
      '2147483646','-2147483647','2147483650','-2147483650','999999999999',
      '+1','--1','- -1','- ','-.','-Int','abc',' \t\r\n- \t17,foo','7 Int','-8a',
      '1.2','7-8','1 23','42 generate','42 generatea','4\xff','\x00','1\x00'])
      add(Buffer.from(text,'latin1'),fail);
    for (const suffix of ['0','-1','2147483648','-2147483648','1 2']) {
      for (const length of [65536,65537,65538])
        add(Buffer.concat([Buffer.alloc(length-suffix.length,32),Buffer.from(suffix)]),fail);
    }
    add(Buffer.alloc(65538,48),fail);
  }
  assert.equal(hash.digest('hex'),'fab796b5c05c2f1f7441e76acb09ceb5016fa73e3f3760a31fd7863629a5d526');
  return rows;
}

function numberRows(decimals) {
  const rows = [], hash = createHash('sha256');
  function add(input,fail,capacity,expected) {
    assert(Number.isInteger(capacity) && capacity>=0 && capacity<=5);
    const frame = validate(input,fail,frameOf(input,fail));
    const state = Buffer.alloc(16), completed = [];
    const result = oracle(input,fail,completed,state,capacity);
    assert(completed.length <= 3);
    const trace = Buffer.concat([state,Buffer.alloc(16*(3-completed.length)),...completed]);
    if (result[0]) assert.equal(state.readBigUInt64LE(8),0n);
    else assert.deepEqual([...state.subarray(5,8)],[5,5,1]);
    if (expected !== undefined) assert.equal(state.subarray(8,8+state[13]).toString('hex'),expected);
    hash.update(Buffer.of(capacity)).update(frame).update(result).update(trace);
    rows.push({n:'number',frame,result,trace,capacity});
  }
  for (const capacity of [-1,6,1.5,NaN,'5',null,undefined])
    assert.throws(()=>add(Buffer.of(48),false,capacity),assert.AssertionError);
  // Every previous decimal prefix must retain its scanner and cell state.
  for (const row of decimals) {
    const size = row.frame.readUInt32LE(8);
    add(Buffer.from(row.frame.subarray(12,12+size)),row.frame[6] === 3,5);
    const current = rows.at(-1);
    assert.deepEqual(current.result,row.result);
    assert.deepEqual(current.trace.subarray(0,5),row.trace.subarray(0,5));
    assert.deepEqual(current.trace.subarray(16),row.trace.subarray(16));
  }
  for (const [text,hex] of [['0','b800000000'],['-0','b800000000'],['-1','b8ffffffff'],
    ['16909060','b804030201'],['2147483647','b8ffffff7f'],['-2147483648','b800000080']])
    add(Buffer.from(text),false,5,hex);
  for (let capacity=0;capacity<=5;capacity++) {
    for (const [text,fail] of [['42 ',true],['42\xff',false],['-1,',false],['2147483648',true],
      ['-',false],['-1',true],['0 7',true]]) {
      add(Buffer.from(text,'latin1'),fail,capacity,capacity<5 ? '' : undefined);
    }
  }
  assert.equal(hash.digest('hex'),'888fb2f5c4b77c9ae28210d594aa8aa550559808a24cab0cd70e6b57b79ef17b');
  return rows;
}

// Fixed post-dispatch input only. There is no external initial pc,
// prefix, capacity argument or output address at the test entry.
function limitRows() {
  const rows = [], hash = createHash('sha256');
  function add(text,fail,capacity,expected) {
    assert(Number.isInteger(capacity) && capacity>=0 && capacity<=6);
    const input = Buffer.from(text,'latin1');
    const frame = validate(input,fail,frameOf(input,fail));
    const state = Buffer.alloc(16), completed = [];
    const result = oracle(input,fail,completed,state,capacity,true);
    assert(completed.length <= 2);
    const trace = Buffer.concat([state,Buffer.alloc(16*(3-completed.length)),...completed]);
    if (result[0]) assert.equal(state.readBigUInt64LE(8),0n);
    else assert.deepEqual([...state.subarray(5,10)],[6,6,2,65,189]);
    if (expected) {
      const [status,pc,staged,offset,bytes] = expected;
      assert.deepEqual([result[0],...state.subarray(5,8),state.subarray(8,8+state[14]).toString('hex')],
        [status,pc,staged,offset,bytes]);
    }
    hash.update(Buffer.of(capacity)).update(frame).update(result).update(trace);
    rows.push({n:'prefix',frame,result,trace,capacity});
  }
  for (const invalid of [-1,7,1.5,NaN,'6',null,undefined])
    assert.throws(()=>add(' 0 ',false,invalid),assert.AssertionError);
  for (const [text,hex] of [[' 0 ','41bd00000000'],[' 0001 ','41bd01000000'],
    [' 16909060 art','41bd04030201'],['\t2147483647\n','41bdffffff7f']])
    add(text,false,6,[0,6,6,2,hex]);
  for (let cap=0;cap<=6;cap++) {
    const pc = [0,1,2,2,2,2,6][cap], index = cap<2 ? 0 : 2;
    add(' 16909060 ',true,cap,[cap===6 ? 3 : 2,pc,cap,index,'']);
    add(' 0 \xff',false,cap,[2,pc,cap,index,'']);
    add(' 2147483648 ',true,cap,[2,0,0,0,'']);
    add(' 99',true,cap,[3,0,0,0,'']);
    add(' 2 7',true,cap,[cap===6 ? 0 : 2,pc,cap,index,cap===6 ? '41bd02000000' : '']);
  }
  for (const fail of [false,true]) {
    for (const text of ['', ' ','0 ',' 1',' 1;', ' -0 ', ' +1 ', ' -2147483648 ', ' 2147483648 ',
      ' 999999999999 ', ' 1\x00', ' 000\r\nInt', ' 7 generatea',' 7 generate',' 8\t;','\v1 '])
      add(text,fail,6);
    for (const length of [65536,65537,65538]) add(' '.repeat(length-2)+'1 ',fail,6);
  }
  assert.equal(hash.digest('hex'),'d70c274152f83d3410909745fad36720d92453c3981d4b1eceeeeb1a0d5f7fc9');
  return rows;
}

function fixRows() {
  const word = require('./fix-check')();
  const rows = [], hash = createHash('sha256');
  function add(text,fail,capacity) {
    assert(Number.isInteger(capacity) && capacity>=0 && capacity<=7);
    const input = Buffer.from(text,'latin1');
    const frame = validate(input,fail,frameOf(input,fail));
    const state = Buffer.alloc(32), completed = [];
    const result = oracle(input,fail,completed,null,capacity,false,{state,word});
    assert(completed.length <= 2);
    if (result[0]) assert.equal(state.readBigUInt64LE(8),0n);
    else assert.deepEqual([...state.subarray(4,17)],[1,7,7,1,233,1,0,0,0,195,195,7,4]);
    const trace = Buffer.concat([state,Buffer.alloc(16*(2-completed.length)),...completed]);
    hash.update(Buffer.of(capacity)).update(frame).update(result).update(trace);
    rows.push({n:'fix',capacity,frame,result,trace});
  }
  for (const capacity of [0,1,2,3,4,5,6,7]) {
    add('return',false,capacity);
    add('return ',true,capacity);
    add('return extra',false,capacity);
    add('retur',false,capacity);
  }
  for (const fail of [false,true]) {
    for (const input of ['', 'return\t\n', ' return', 'return;', 'return 0','return \xff',
      'returnx','generate','return generatea','\x00']) add(input,fail,7);
    for (const length of [65536,65537,65538]) add('return'+' '.repeat(length-6),fail,7);
  }
  assert.equal(hash.digest('hex'),'24a8b6eb008fba7bac98a8beb313d5d25cd5a078e688569382b526c6e3171452');
  return rows;
}
