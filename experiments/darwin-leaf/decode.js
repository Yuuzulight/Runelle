'use strict';
// Read fields from the bytes only. No access to the encoder, IR or evaluator.
const assert = require('node:assert/strict');

module.exports = function decode(bytes) {
  assert.ok(bytes.length && bytes.length <= 1024 && bytes.length % 4 === 0);
  const count = bytes.length / 4;
  const code = Array.from({length: count}, (_, pc) => {
    const w = bytes.readUInt32LE(4 * pc);
    const d = w & 31, n = w >>> 5 & 31, m = w >>> 16 & 31;
    const imm = w >>> 5 & 65535;
    const reg = r => r >= 3 && r <= 15;
    if (reg(d) && w >>> 5 === 0xb81f0fe0 >>> 5) return ['spill',d];
    if (reg(d) && w >>> 5 === 0xb84107e0 >>> 5) return ['reload',d];
    if (w === 0x34000042) return ['success'];
    if (w === 0xa9bf53f3) return ['pushPair'];
    if (w === 0xa8c153f3) return ['popPair'];
    if (w === 0x2a0203f3) return ['count'];
    if (w === 0x52800014) return ['init'];
    if (w === 0x2a1403e2) return ['index'];
    if (w === 0x11000694) return ['increment'];
    if (w === 0x6b13029f) return ['indexCmp'];
    if (w === 0x6b0f005f) return ['boundCmp'];
    if (w >>> 24 === 0x35 && d === 2) return ['nonzero',pc + ((w << 8) >> 13)];
    if (w >>> 24 === 0x54 && d === 9) return ['ls',pc + ((w << 8) >> 13)];
    if (w >>> 24 === 0x54 && d === 3 && ((w >>> 23) & 1))
      return ['back',pc + ((w << 8) >> 13)];
    if (w === 0xa9bf7bfd) return ['save'];
    if (w === 0x910003fd) return ['frame'];
    if (w === 0xa8c17bfd) return ['restore'];
    if (w >>> 26 === 37) {
      const target = pc + ((w << 6) >> 6);
      assert.ok(target > pc && target < count);
      return ['bl',target];
    }
    if (w === 0xd65f03c0) return ['ret'];
    if (w >>> 21 === 0x294 && (reg(d) || d === 0 || d === 2)) return ['low',d,imm];
    if (w >>> 21 === 0x395 && reg(d)) return ['high',d,imm];
    if (w >>> 22 === 0x1c4 && n === 0 && d === 0) return ['fuel',w >>> 10 & 4095];
    if (w >>> 21 === 0x4d9 && (w >>> 10 & 63) === 31 && reg(d) && reg(n) && reg(m))
      return ['smull',d,n,m];
    if (w >>> 21 === 0x759 && (w >>> 10 & 63) === 48 && d === 31 && reg(n) && n === m)
      return ['fit',n];
    if (w >>> 26 === 5) {
      const target = pc + ((w << 6) >> 6);
      assert.ok(target > pc && target < count);
      return ['jump',target];
    }
    if (w >>> 24 === 0x34 && reg(d)) {
      const target = pc + ((w << 8) >> 13);
      assert.ok(target > pc && target < count);
      return ['cbz',target,d];
    }
    if (w >>> 24 === 0x54 && [1,3,6].includes(d)) {
      const target = pc + ((w << 8) >> 13);
      assert.ok(target > pc && target < count);
      return [{1:'ne',3:'lo',6:'vs'}[d],target];
    }
    if ((w & 0xffe0ffe0) === 0x2a0003e0 && m >= 1 && m <= 15 && d >= 1 && d <= 15) return ['move',d,m];
    if (reg(d) && reg(n) && w >>> 10 === 0x148000) return ['flip',d,n];
    if (w >>> 10 === 0xc4001 && d === 31 && reg(n)) return ['cmnOne',n];
    if (w >>> 21 === 0x358 && (w & 65535) === 0x3ff && reg(m)) return ['negFlags',m];
    if (w >>> 21 === 0xd6 && (w >>> 10 & 63) === 3 && reg(d) && reg(n) && reg(m))
      return ['sdiv',d,n,m];
    if (reg(n) && reg(m) && (w >>> 10 & 63) === 0) {
      if (w >>> 21 === 0x158 && reg(d)) return ['plus',d,n,m];
      if (w >>> 21 === 0x358 && (reg(d) || d === 31)) return ['minus',d,n,m];
    }
    if (reg(d) && (w & 0xffff0fe0) === 0x1a9f07e0) {
      const cond = w >>> 12 & 15;
      if (cond === 10 || cond === 1) return [cond === 10 ? 'lt' : 'eq',d];
    }
    throw Error('unknown word ' + w.toString(16));
  });

  const calls = code.filter(([op]) => op === 'bl');
  assert.ok(calls.length <= 1);
  for (const name of ['save','frame','restore'])
    assert.equal(code.filter(([op]) => op === name).length, calls.length);
  // Admit a single backward edge only inside this complete bounded sequence.
  const loopOps = new Set(['pushPair','popPair','count','init','index','increment',
    'indexCmp','boundCmp','nonzero','ls','back']);
  const loop = code.some(([op]) => loopOps.has(op));
  if (loop) {
    const pc = code.findIndex(([op]) => op === 'bl');
    assert.ok(pc >= 13 && pc + 8 < count);
    assert.deepEqual(code.slice(pc - 13, pc + 8), [
      ['low',15,10000], ['boundCmp'], ['ls',pc - 8], ['low',2,3], ['ret'],
      ['nonzero',pc - 6], ['ret'], ['save'], ['frame'], ['pushPair'], ['count'],
      ['init'], ['index'], ['bl',pc + 8], ['nonzero',pc + 5], ['increment'],
      ['indexCmp'], ['back',pc - 1], ['popPair'], ['restore'], ['ret'],
    ]);
    assert.ok(code.every(([op], k) => !loopOps.has(op) || (k >= pc - 13 && k < pc + 8)));
  }
  const site = code.findIndex(([op]) => op === 'bl');
  const spill = Number(code[site - 1]?.[0] === 'spill');
  const resume = !loop && site >= 0 && code[site][1] !== site + 3;
  for (const name of ['spill','reload','success'])
    assert.equal(code.filter(([op]) => op === name).length, resume ? (name === 'success' ? 1 : spill) : 0);
  for (const [pc, [op,d]] of code.entries()) {
    if (op === 'bl' && !loop) {
      if (resume) {
        const restore = pc + 1 + spill;
        if (spill) assert.deepEqual(code[pc + 1], ['reload',code[pc - 1][1]]);
        assert.deepEqual(code.slice(restore,restore + 3), [['restore'],['success'],['ret']]);
        const [move,dst,src] = code[restore + 3];
        assert.ok(move === 'move' && dst >= 3 && src === 1);
        assert.ok(d >= restore + 7);
        assert.deepEqual(code.slice(d - 2,d), [['low',2,0],['ret']]);
      } else assert.deepEqual(code.slice(pc + 1,d), [['restore'],['ret']]);
      // The two private arguments must be copied from SSA temporaries in
      // order. Never source the second transfer from the overwritten w1.
      for (const [k, dst] of [1,2].entries()) {
        const [op, reg, src] = code[pc - 4 - spill + k];
        assert.ok(op === 'move' && reg === dst && src >= 3 && src <= 15);
      }
      assert.deepEqual(code.slice(pc - 2 - spill,pc - spill), [['save'],['frame']]);
    }
    if (op === 'cmnOne') assert.equal(code[pc + 4]?.[0], 'sdiv');
    if (op === 'negFlags') assert.equal(code[pc + 2]?.[0], 'sdiv');
    if (op === 'sdiv') {
      const [, ,lhs,rhs] = code[pc];
      assert.ok(pc >= 5);
      assert.deepEqual(code.slice(pc - 5, pc), [
        ['cbz',count - 2,rhs], ['cmnOne',rhs], ['ne',pc],
        ['negFlags',lhs], ['vs',count - 4],
      ]);
      assert.deepEqual(code.slice(-4), [['low',2,1],['ret'],['low',2,2],['ret']]);
    }
    const next = code[pc + 1]?.[0];
    if (op === 'fuel') assert.equal(next, 'lo');
    if (op === 'smull') assert.deepEqual(code[pc + 1], ['fit',d]);
    if (op === 'fit') assert.equal(next, 'ne');
    if (op === 'minus' && d === 31) assert.ok(['lt','eq'].includes(next));
    else if (op === 'plus' || op === 'minus') assert.equal(next, 'vs');
  }

  return (fuel, trace) => {
    const r = [fuel];
    let carry, overflow, negative, zero, product;
    let saved = false, framed = false, link = null, steps = 0;
    let slot;
    let pair = false, bound, index, iterations = 0;
    for (let pc = 0; pc < count;) {
      assert.ok(++steps <= count * (loop ? 10001 : 1), 'execution bound');
      const [op,a,b,c] = code[pc++];
      switch (op) {
        case 'boundCmp':
          carry = (r[2] >>> 0) >= r[15];
          zero = r[2] === r[15];
          break;
        case 'ls': if (!carry || zero) pc = a; break;
        case 'nonzero': if (r[2] !== 0) pc = a; break;
        case 'pushPair': assert.ok(framed && !pair); pair = true; break;
        case 'count': bound = r[2]; assert.ok(bound > 0 && bound <= 10000); break;
        case 'init': index = 0; break;
        case 'index': assert.ok(pair && index < bound); r[2] = index; break;
        case 'increment': assert.ok(index < bound); index++; break;
        case 'indexCmp': carry = index >= bound; break;
        case 'back': if (!carry) pc = a; break;
        case 'popPair': assert.ok(pair && link === null); pair = false; break;
        case 'save':
          assert.ok(!saved && !framed && link === null);
          saved = true;
          break;
        case 'frame': assert.ok(saved); framed = true; break;
        case 'spill':
          assert.ok(framed && slot === undefined && Number.isInteger(r[a]));
          slot = r[a];
          break;
        case 'reload':
          assert.ok(framed && link === null && slot !== undefined);
          r[a] = slot;
          slot = undefined;
          break;
        case 'success': if (r[2] === 0) pc++; break;
        case 'bl':
          assert.ok(framed && link === null);
          if (loop) assert.ok(pair && ++iterations <= bound);
          if (trace) trace.push([r[2],r[1],r[0]]);
          link = pc;
          pc = a;
          r.length = 3; // no hidden caller temporaries
          break;
        case 'restore':
          assert.ok(saved && framed && !pair && link === null && slot === undefined);
          saved = framed = false;
          link = null;
          break;
        case 'low': r[a] = b; break;
        case 'high': r[a] = (r[a] & 65535) | b << 16; break;
        case 'fuel':
          carry = r[0] >= a;
          r[0] = (r[0] - a) >>> 0;
          break;
        case 'lo': if (!carry) pc = a; break;
        case 'vs': if (overflow) pc = a; break;
        case 'ne': if (!zero) pc = a; break;
        case 'jump': pc = a; break;
        case 'cbz': if (r[b] === 0) pc = a; break;
        case 'cmnOne': zero = ((r[a] + 1) | 0) === 0; break;
        case 'negFlags': overflow = r[a] === -2147483648; break;
        case 'sdiv':
          assert.ok(r[c] !== 0 && !(r[b] === -2147483648 && r[c] === -1));
          r[a] = Number(BigInt(r[b]) / BigInt(r[c]));
          break;
        case 'smull':
          product = BigInt(r[b]) * BigInt(r[c]);
          r[a] = Math.imul(r[b], r[c]);
          break;
        case 'fit': zero = product === BigInt(r[a]); break;
        case 'plus':
        case 'minus': {
          const x = r[b], y = r[c];
          const z = (op === 'plus' ? x + y : x - y) | 0;
          const signs = op === 'plus' ? ~(x ^ y) : x ^ y;
          overflow = (signs & (x ^ z)) < 0;
          negative = z < 0;
          zero = z === 0;
          if (a !== 31) r[a] = z;
          break;
        }
        case 'lt': r[a] = Number(negative !== overflow); break;
        case 'eq': r[a] = Number(zero); break;
        case 'flip': r[a] = r[b] ^ 1; break;
        case 'move':
          assert.ok(Number.isInteger(r[b]));
          r[a] = r[b];
          break;
        case 'ret':
          assert.ok([0,1,2,3].includes(r[2]));
          if (link !== null) { r.length = 3; pc = link; link = null; break; }
          assert.ok(!saved && !framed && !pair);
          return [r[0], r[2] === 0 ? r[1] : [null,'Overflow','Division','Limit'][r[2]]];
      }
    }
    throw Error('missing return');
  };
};
