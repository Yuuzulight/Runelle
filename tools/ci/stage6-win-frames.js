'use strict';

// Independent structural check on the fixed Stage 6 debug fixtures. Derive
// saves and their instruction boundaries from .text, never from .xdata.
const assert = require('node:assert/strict');

module.exports = function verifyFrames(b) {
  const u = p => b.readUInt32LE(p);
  const h = p => b.readUInt16LE(p);
  assert.equal(h(0), 0x8664);
  const sections = new Map();
  for (let i = 0; i < h(2); ++i) {
    const p = 20 + 40 * i;
    const name = b.toString('ascii', p, p + 8).split('\0')[0];
    const size = u(p + 16), start = u(p + 20);
    assert.ok(start + size <= b.length);
    sections.set(name, {index: i + 1, start, size, rel: u(p + 24), count: h(p + 32)});
  }
  const text = sections.get('.text'), pdata = sections.get('.pdata'), xdata = sections.get('.xdata');
  assert.equal(pdata.size % 12, 0);
  assert.equal(pdata.count * 4, pdata.size);
  assert.equal((xdata.start | pdata.start) & 3, 0);
  for (let i = 0; i < pdata.count; ++i) {
    const r = pdata.rel + i * 10;
    assert.equal(u(r), i * 4);
    assert.equal(h(r + 8), 3); // IMAGE_REL_AMD64_ADDR32NB
    assert.ok(u(r + 4) < u(12));
    const sym = u(8) + 18 * u(r + 4);
    assert.equal(u(sym + 8), 0);
    assert.equal(h(sym + 12), (i % 3 === 2 ? xdata : text).index);
  }
  const frames = [];
  let cursor = xdata.start;
  for (let p = pdata.start; p < pdata.start + pdata.size; p += 12) {
    const start = u(p), end = u(p + 4);
    assert.ok(start < end && end <= text.size);
    if (frames.length) assert.equal(start, frames.at(-1).end);
    assert.equal(xdata.start + u(p + 8), cursor);
    const code = b.subarray(text.start + start, text.start + end);
    assert.equal(code.toString('hex', 0, 7), '554889e54881ec');
    const frame = code.readUInt32LE(7);
    assert.ok(frame >= 272 && frame % 16 === 0);
    let pc = 11;
    const stores = [], restores = [];
    while (pc < code.length) {
      const begin = pc;
      let i = pc;
      const rex = (code[i] & 0xf0) === 0x40 ? code[i++] : 0;
      const xmm = code[i] === 0x0f && code[i + 1] === 0x11;
      if (!xmm && code[i] !== 0x89) break;
      const op = i;
      i += xmm ? 2 : 1;
      const modrm = code[i++];
      if (![0x45, 0x85].includes(modrm & 0xc7)) break;
      const reg = (modrm >> 3 & 7) + (rex & 4 ? 8 : 0);
      const disp = modrm & 128 ? code.readInt32LE(i) : code.readInt8(i);
      if (disp <= -240) break; // incoming argument homes
      const slot = xmm ? reg - 6 : [3, 12, 13, 14, 15, 6, 7].indexOf(reg);
      assert.ok(slot >= 0 && slot < (xmm ? 10 : 7));
      assert.equal(disp, xmm ? -80 - 16 * slot : -8 - 8 * slot);
      pc = i + (modrm & 128 ? 4 : 1);
      const restore = Buffer.from(code.subarray(begin, pc));
      restore[op - begin + Number(xmm)] = xmm ? 0x10 : 0x8b;
      restores.push(restore);
      stores.push({reg, xmm, pc, offset: frame + disp});
    }
    assert.equal(b[cursor], 1);
    assert.equal(b[cursor + 1], pc);
    assert.equal(b[cursor + 3], 0);
    const limit = cursor + 4 + 2 * b[cursor + 2];
    cursor += 4;
    const wide = frame >= 524288;
    for (const save of stores.slice().reverse()) {
      assert.equal(b[cursor], save.pc);
      assert.equal(b[cursor + 1], save.reg * 16 + (save.xmm ? 8 : 4) + Number(wide));
      assert.equal(wide ? u(cursor + 2) : h(cursor + 2) * (save.xmm ? 16 : 8), save.offset);
      cursor += wide ? 6 : 4;
    }
    assert.equal(h(cursor), wide ? 0x110b : 0x010b);
    assert.equal(wide ? u(cursor + 2) : h(cursor + 2) * 8, frame);
    cursor += wide ? 6 : 4;
    assert.equal(h(cursor), 0x5001);
    assert.equal(cursor + 2, limit);
    cursor = Math.ceil(limit / 4) * 4;
    const suffix = Buffer.concat([...restores, Buffer.from('4881c4', 'hex'), code.subarray(7, 11), Buffer.from([0x5d, 0xc3])]);
    const exits = [];
    for (let j = code.indexOf(suffix); j >= 0; j = code.indexOf(suffix, j + suffix.length)) exits.push(start + j + suffix.length - 1);
    assert.equal(exits.at(-1), end - 1);
    frames.push({start, end, exits, stores, frame});
  }
  assert.equal(cursor, xdata.start + xdata.size);
  assert.equal(frames.at(-1).end, text.size);
  return frames;
};
