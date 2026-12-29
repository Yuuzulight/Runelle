'use strict';
// Every host runs the structural and differential checks. No skipped tests.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { validateMachoArm64 } = require('../../bootstrap/prelink-validate');

const fixtures = require('./check');
test('A64 typed leaf offline encodings and evaluator parity', () => {
  assert.deepEqual(fixtures.map(f => f.expr), [...references.keys()]);
});

// Independent mnemonic recipes. No instruction fields come from the JS emitter.
const references = new Map([
  ['add(21,21)', [21, 0, 21, 0, 'adds w5,w3,w4\nb.vs Loverflow']],
  ['add(2147483647,1)', [65535, 32767, 1, 0, 'adds w5,w3,w4\nb.vs Loverflow']],
  ['lt(-2147483648,2147483647)', [0, 32768, 65535, 32767, 'cmp w3,w4\ncset w5,lt']],
]);
const header = '.text\n.p2align 2\n.globl _runelle_leaf\n_runelle_leaf:\n';
function reference([lo, hi, lo2, hi2, operation]) {
  const debit = 'subs w0,w0,#1\nb.lo Llimit\n';
  return header + debit + debit +
    'movz w3,#' + lo + '\nmovk w3,#' + hi + ',lsl #16\n' + debit +
    'movz w4,#' + lo2 + '\nmovk w4,#' + hi2 + ',lsl #16\n' + operation +
    '\nmov w1,w5\nmovz w2,#0\nret\nLlimit:\nmovz w0,#0\nmovz w2,#3\nret\nLoverflow:\nmovz w2,#1\nret\n';
}

function checkLinked(b, address, text) {
  const u32 = off => b.readUInt32LE(off);
  assert.deepEqual([u32(0), u32(4), u32(12)], [0xfeedfacf, 0x100000c, 2]);
  const end = 32 + u32(20);
  assert.ok(end <= b.length);
  let p = 32, found = 0;
  const name = off => b.toString('ascii', off, off + 16).replace(/\0+$/, '');
  for (let i = 0; i < u32(16); i++) {
    const size = u32(p + 4);
    assert.ok(size >= 8 && size % 8 === 0 && p + size <= end);
    if (u32(p) === 0x19 && name(p + 8) === '__TEXT') {
      assert.equal(size, 72 + 80 * u32(p + 64));
      assert.equal(u32(p + 60), 5); // initial protection RX
      for (let s = p + 72; s < p + size; s += 80) {
        if (name(s) !== '__text' || name(s + 16) !== '__TEXT') continue;
        const delta = address - b.readBigUInt64LE(s + 32);
        const length = b.readBigUInt64LE(s + 40);
        assert.ok(delta >= 0n && delta % 4n === 0n && delta + BigInt(text.length) <= length);
        assert.ok(BigInt(u32(s + 48)) + length <= BigInt(b.length));
        const start = u32(s + 48) + Number(delta);
        assert.deepEqual(b.subarray(start, start + text.length), text);
        found++;
      }
    }
    p += size;
  }
  assert.equal(p, end);
  assert.equal(found, 1);
}

function qualify({expr, text, expected}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'leaf-'));
  const env = { PATH: '/usr/bin:/bin' };
  const run = (tool, ...args) => execFileSync(tool, args, {cwd, env, encoding:'utf8', timeout:30000});
  const clang = (...args) => run('/usr/bin/xcrun','--sdk','macosx','clang','-arch','arm64',
    '-mmacosx-version-min=11.0', ...args);
  const read = file => fs.readFileSync(path.join(cwd, file));
  try {
    const words = Array.from({length: text.length / 4}, (_, i) =>
      '.long 0x' + text.readUInt32LE(i * 4).toString(16) + '\n').join('');
    function assemble(base, source) {
      fs.writeFileSync(path.join(cwd, base + '.s'), source, {flag:'wx'});
      const file = base + '.o';
      clang('-c', base + '.s', '-o', file);
      const b = read(file);
      const {sections, symtab} = validateMachoArm64(b);
      assert.equal(sections.length, 1);
      const [s] = sections;
      assert.deepEqual([s.segname,s.sectname,s.nreloc,s.align], ['__TEXT','__text',0,2]);
      assert.ok(symtab.symbols.some(x => x.name === '_runelle_leaf' && x.sect === 1 && x.value === 0n));
      assert.deepEqual(b.subarray(s.offset, s.offset + Number(s.size)), text);
      const lines = run('/usr/bin/otool','-tv',file).split('\n').filter(l => /^\s*[0-9a-f]{16}\s/i.test(l));
      assert.equal(lines.length, text.length / 4);
      assert.doesNotMatch(lines.join('\n'), /unknown|\.long|\.word|\.byte/i);
      return lines;
    }
    assert.deepEqual(assemble('raw', header + words), assemble('reference', reference(references.get(expr))));
    for (const file of ['bridge.s','probe.c']) {
      clang('-c', path.join(__dirname, file), '-o', file + '.o');
      validateMachoArm64(read(file + '.o'));
    }
    clang('raw.o','bridge.s.o','probe.c.o','-o','program');
    run('/usr/bin/codesign','--force','--sign','-','--timestamp=none','program');
    run('/usr/bin/codesign','--verify','--strict','program');
    assert.equal(run('/usr/bin/lipo','-archs','program').trim(), 'arm64');
    const libs = run('/usr/bin/otool','-L','program').trim().split('\n').slice(1);
    assert.deepEqual(libs.map(l => l.trim().split(' ')[0]), ['/usr/lib/libSystem.B.dylib']);
    const symbols = [...run('/usr/bin/nm','-n','program').matchAll(/^([\da-f]+) T _runelle_leaf$/gmi)];
    assert.equal(symbols.length, 1);
    checkLinked(read('program'), BigInt('0x' + symbols[0][1]), text);
    assert.equal(run(path.join(cwd, 'program')), expected);
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}

if (process.platform === 'darwin' && process.arch === 'arm64' &&
    process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
  test('Hosted Apple Silicon leaf disassembly, linked bytes and 12 native outcomes', () => {
    const sysctl = key => execFileSync('/usr/sbin/sysctl', ['-in',key], {encoding:'utf8'}).trim();
    assert.equal(sysctl('hw.optional.arm64'), '1');
    assert.ok(['', '0'].includes(sysctl('sysctl.proc_translated')));
    for (const fixture of fixtures) qualify(fixture);
  });
}
