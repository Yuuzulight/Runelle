'use strict';
// Every host runs the structural and differential checks. No skipped tests.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { validateMachoArm64 } = require('../../bootstrap/prelink-validate');

const fixtures = require('./check');
test('A64 typed leaf offline encodings and evaluator parity', () => {
  assert.deepEqual(fixtures.map(f => f.expr), [...references.keys()]);
  assert.equal(fixtures.length, 44);
  // Independent LLVM 17 and 19 assemblies in recipe order, __text bytes only.
  const bytes = Buffer.concat(fixtures.slice(0,25).map(f => f.text));
  assert.equal(bytes.length, 816 * 4);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '249119c0c827deb4b45099e08174bbb2eeaf510492dc84a7c8454a69171db92b');
  const allBytes = Buffer.concat(fixtures.slice(0,31).map(f => f.text));
  assert.equal(allBytes.length, 1218 * 4);
  assert.equal(createHash('sha256').update(allBytes).digest('hex'),
    'a9c2c5e56a878263f41c78f70e324a41fed9a4ab954c1730768c187c673b4cf0');
  const withCalls = Buffer.concat(fixtures.slice(0,39).map(f => f.text));
  assert.equal(withCalls.length, 1588 * 4);
  assert.equal(createHash('sha256').update(withCalls).digest('hex'),
    'e5f55b4e7c88424ba3c349b3337b85996e9b54882b74769102406e770a33a304');
  const resumed = Buffer.concat(fixtures.map(f => f.text));
  assert.equal(resumed.length, 1829 * 4);
  assert.equal(createHash('sha256').update(resumed).digest('hex'),
    '536be4d4fd29495dfbf28638319b6596b9cc1da0457d8d0b61bd784477c52dcc');
  for (const f of fixtures) {
    assert.equal(f.expected.trim().split('\n').length, 11);
    const source = reference(references.get(f.expr));
    const instructions = source.split('\n').filter(line => /^[a-z]/.test(line));
    assert.equal(instructions.length * 4, f.text.length, f.expr);
  }
});

// Independent mnemonic recipes. No instruction fields come from the JS emitter.
const subtract = 'subs w5,w3,w4\nb.vs Loverflow';
const multiply = 'smull x5,w3,w4\ncmp x5,w5,sxtw\nb.ne Loverflow';
const divide = 'cbz w4,Ldivision\ncmn w4,#1\nb.ne Ldivide\ncmp wzr,w3\nb.vs Loverflow\nLdivide:\nsdiv w5,w3,w4';
const references = new Map([
  ['add(21,21)', [21, 0, 21, 0, 'adds w5,w3,w4\nb.vs Loverflow']],
  ['add(2147483647,1)', [65535, 32767, 1, 0, 'adds w5,w3,w4\nb.vs Loverflow']],
  ['lt(-2147483648,2147483647)', [0, 32768, 65535, 32767, 'cmp w3,w4\ncset w5,lt']],
  ['sub(5,12)', [5, 0, 12, 0, subtract]],
  ['sub(-2147483648,1)', [0, 32768, 1, 0, subtract]],
  ['mul(-32768,65536)', [32768, 65535, 0, 1, multiply]],
  ['mul(65536,65536)', [0, 1, 0, 1, multiply]],
  ['mul(-2147483648,-1)', [0, 32768, 65535, 65535, multiply]],
  ['if true { 7 } else { mul(65536,65536) }', true],
  ['if false { 7 } else { mul(65536,65536) }', false],
  ['step(10,4)', 'difference'],
  ['step(-2147483648,1)', 'helperOverflow'],
  ['step(add(2147483647,1),4)', 'argumentOverflow'],
  ['repeat(0,10,step)', {count:0, seed:10}],
  ['repeat(3,10,step)', {count:3, seed:10}],
  ['repeat(2,-2147483648,step)', {count:2, seed:-2147483648}],
  ['repeat(-1,10,step)', {count:-1, seed:10}],
  ['repeat(10001,10,step)', {count:10001, seed:10}],
  ['repeat(10001,add(2147483647,1),step)', {count:10001, fault:true}],
  ['div(-7,2)', [65529, 65535, 2, 0, divide]],
  ['div(7,-2)', [7, 0, 65534, 65535, divide]],
  ['div(-2147483648,1)', [0, 32768, 1, 0, divide]],
  ['div(2147483647,-1)', [65535, 32767, 65535, 65535, divide]],
  ['div(-2147483648,-1)', [0, 32768, 65535, 65535, divide]],
  ['div(-2147483648,0)', [0, 32768, 0, 0, divide]],
  ['repeat(0,true,flip)', {count:0, seed:1, step:'flip'}],
  ['repeat(3,true,flip)', {count:3, seed:1, step:'flip'}],
  ['repeat(4,true,flip)', {count:4, seed:1, step:'flip'}],
  ['repeat(2,true,pulse)', {count:2, seed:1, step:'pulse'}],
  ['repeat(3,true,pulse)', {count:3, seed:1, step:'pulse'}],
  ['repeat(1,false,pulse)', {count:1, seed:0, step:'pulse'}],
  ['less(-2147483648,2147483647)', {direct:'less', a:-2147483648, b:2147483647}],
  ['mask(true,-2147483648)', {direct:'mask', a:1, b:-2147483648}],
  ['pick(-2147483648,true)', {direct:'pick', a:-2147483648, b:1}],
  ['pick(-2147483648,false)', {direct:'pick', a:-2147483648, b:0}],
  ['flag(-7,false)', {direct:'flag', a:-7, b:0}],
  ['both(true,false)', {direct:'both', a:1, b:0}],
  ['weight(false,true)', {direct:'weight', a:0, b:1}],
  ['pulse(false,1)', {direct:'pulse', a:0, b:1}],
  ['add(40,step(5,3))', {resume:'left', x:40, a:5, b:3}],
  ['add(1,step(-2147483648,1))', {resume:'left', x:1, a:-2147483648, b:1}],
  ['add(2147483647,step(2,1))', {resume:'left', x:2147483647, a:2, b:1}],
  ['add(step(5,3),40)', {resume:'right', x:40, a:5, b:3}],
  ['not(less(-1,0))', {resume:'invert', a:-1, b:0}],
]);
const header = '.text\n.p2align 2\n.globl _runelle_leaf\n_runelle_leaf:\n';
function reference(recipe) {
  const debit = 'subs w0,w0,#1\nb.lo Llimit\n';
  const exits = 'movz w2,#0\nret\nLlimit:\nmovz w0,#0\nmovz w2,#3\nret\nLoverflow:\nmovz w2,#1\nret\n';
  const literal = (reg, v) => debit + 'movz ' + reg + ',#' + (v & 65535) +
      '\nmovk ' + reg + ',#' + (v >>> 16) + ',lsl #16\n';
  const pulse = 'cbz w3,Lelse\n' + debit + debit + 'mov w5,w2\n' + literal('w6',1) +
        'cmp w5,w6\ncset w7,lt\nmov w4,w7\nb Ljoin\nLelse:\n' +
        debit + debit + literal('w8',1) + literal('w9',0) +
        'cbz w9,Ldivision\ncmn w9,#1\nb.ne Ldivide\ncmp wzr,w8\nb.vs Loverflow\n' +
        'Ldivide:\nsdiv w10,w8,w9\n' + literal('w11',1) +
        'cmp w10,w11\ncset w12,eq\nmov w4,w12\nLjoin:\nmov w1,w4\n' +
        exits + 'Ldivision:\nmovz w2,#2\nret\n';
  if (Object.hasOwn(recipe, 'resume')) {
    const left = recipe.resume === 'left';
    const args = left
      ? literal('w3',recipe.x) + debit + literal('w4',recipe.a) + literal('w5',recipe.b) +
        'mov w1,w4\nmov w2,w5\n'
      : debit + literal('w3',recipe.a) + literal('w4',recipe.b) + 'mov w1,w3\nmov w2,w4\n';
    const frame = 'stp x29,x30,[sp,#-16]!\nmov x29,sp\n' +
      (left ? 'str w3,[sp,#-16]!\nbl Lhelper\nldr w3,[sp],#16\n' : 'bl Lhelper\n') +
      'ldp x29,x30,[sp],#16\ncbz w2,Lresume\nret\nLresume:\n';
    const continuation = {
      left: 'mov w6,w1\nadds w7,w3,w6\nb.vs Loverflow\nmov w1,w7\n',
      right: 'mov w5,w1\n' + literal('w6',recipe.x) + 'adds w7,w5,w6\nb.vs Loverflow\nmov w1,w7\n',
      invert: 'mov w5,w1\neor w6,w5,#1\nmov w1,w6\n',
    };
    return header + debit + args + frame + continuation[recipe.resume] +
      'movz w2,#0\nret\nLhelper:\n' + debit + debit + 'mov w3,w1\n' + debit + 'mov w4,w2\n' +
      (recipe.resume === 'invert' ? 'cmp w3,w4\ncset w5,lt' : subtract) + '\nmov w1,w5\n' + exits;
  }
  if (Object.hasOwn(recipe, 'direct')) {
    const start = header + debit + literal('w3',recipe.a) + literal('w4',recipe.b) +
      'mov w1,w3\nmov w2,w4\nstp x29,x30,[sp,#-16]!\nmov x29,sp\n' +
      'bl Lhelper\nldp x29,x30,[sp],#16\nret\nLhelper:\n' + debit + debit;
    if (recipe.direct === 'less') return start + 'mov w3,w1\n' + debit +
      'mov w4,w2\ncmp w3,w4\ncset w5,lt\nmov w1,w5\n' + exits;
    if (recipe.direct === 'flag') return start + 'mov w3,w2\neor w4,w3,#1\nmov w1,w4\n' + exits;
    if (recipe.direct === 'pulse') return start + 'mov w3,w1\n' + pulse;
    const join = 'Ljoin:\nmov w1,w4\n' + exits;
    if (recipe.direct === 'pick') return start + 'mov w3,w2\ncbz w3,Lelse\n' + debit +
      'mov w5,w1\nmov w4,w5\nb Ljoin\nLelse:\n' + debit + literal('w6',0) +
      debit + 'mov w7,w1\nsubs w8,w6,w7\nb.vs Loverflow\nmov w4,w8\n' + join;
    const first = start + 'mov w3,w1\ncbz w3,Lelse\n';
    if (recipe.direct === 'weight') return first + literal('w5',1) +
      'mov w4,w5\nb Ljoin\nLelse:\n' + debit + debit + 'mov w6,w2\ncbz w6,Lzero\n' +
      literal('w8',2) + 'mov w7,w8\nb Linner\nLzero:\n' + literal('w9',0) +
      'mov w7,w9\nLinner:\nmov w4,w7\n' + join;
    assert.ok(['mask','both'].includes(recipe.direct));
    return first + debit + 'mov w5,w2\nmov w4,w5\nb Ljoin\nLelse:\n' +
      literal('w6',0) + 'mov w4,w6\n' + join;
  }
  if (Object.hasOwn(recipe, 'count')) {
    const seed = recipe.fault
      ? debit + literal('w4',2147483647) + literal('w5',1) +
        'adds w6,w4,w5\nb.vs Loverflow\nmov w2,w3\nmov w1,w6\n'
      : literal('w4',recipe.seed) + 'mov w2,w3\nmov w1,w4\n';
    const loop = header + debit + literal('w3',recipe.count) + seed +
      'movz w15,#10000\ncmp w2,w15\nb.ls Lvalid\nmovz w2,#3\nret\n' +
      'Lvalid:\ncbnz w2,Lenter\nret\nLenter:\nstp x29,x30,[sp,#-16]!\nmov x29,sp\n' +
      'stp x19,x20,[sp,#-16]!\nmov w19,w2\nmovz w20,#0\n' +
      'Lloop:\nmov w2,w20\nbl Lstep\ncbnz w2,Lrestore\nadd w20,w20,#1\n' +
      'cmp w20,w19\nb.lo Lloop\nLrestore:\nldp x19,x20,[sp],#16\n' +
      'ldp x29,x30,[sp],#16\nret\nLstep:\n' + debit + debit + 'mov w3,w1\n';
    if (recipe.step === 'flip') return loop + 'eor w4,w3,#1\nmov w1,w4\n' + exits;
    if (recipe.step === 'pulse') return loop + pulse;
    return loop + debit + 'mov w4,w2\n' + subtract + '\nmov w1,w5\n' + exits;
  }
  if (typeof recipe === 'string') {
    const argumentsByCase = {
      difference: debit + 'movz w3,#10\nmovk w3,#0,lsl #16\n' +
        debit + 'movz w4,#4\nmovk w4,#0,lsl #16\nmov w1,w3\nmov w2,w4\n',
      helperOverflow: debit + 'movz w3,#0\nmovk w3,#32768,lsl #16\n' +
        debit + 'movz w4,#1\nmovk w4,#0,lsl #16\nmov w1,w3\nmov w2,w4\n',
      argumentOverflow: debit + debit + 'movz w3,#65535\nmovk w3,#32767,lsl #16\n' +
        debit + 'movz w4,#1\nmovk w4,#0,lsl #16\nadds w5,w3,w4\nb.vs Loverflow\n' +
        debit + 'movz w6,#4\nmovk w6,#0,lsl #16\nmov w1,w5\nmov w2,w6\n',
    };
    return header + debit + argumentsByCase[recipe] +
      'stp x29,x30,[sp,#-16]!\nmov x29,sp\nbl Lstep\nldp x29,x30,[sp],#16\nret\n' +
      'Lstep:\n' + debit + debit + 'mov w3,w1\n' + debit + 'mov w4,w2\n' +
      subtract + '\nmov w1,w5\n' + exits;
  }
  if (typeof recipe === 'boolean') {
    return header + debit + debit +
      'movz w3,#' + Number(recipe) + '\nmovk w3,#0,lsl #16\ncbz w3,Lelse\n' +
      debit + 'movz w5,#7\nmovk w5,#0,lsl #16\nmov w4,w5\nb Ljoin\nLelse:\n' +
      debit + debit + 'movz w6,#0\nmovk w6,#1,lsl #16\n' +
      debit + 'movz w7,#0\nmovk w7,#1,lsl #16\n' +
      'smull x8,w6,w7\ncmp x8,w8,sxtw\nb.ne Loverflow\nmov w4,w8\nLjoin:\nmov w1,w4\n' + exits;
  }
  const [lo, hi, lo2, hi2, operation] = recipe;
  return header + debit + debit +
    'movz w3,#' + lo + '\nmovk w3,#' + hi + ',lsl #16\n' + debit +
    'movz w4,#' + lo2 + '\nmovk w4,#' + hi2 + ',lsl #16\n' + operation +
    '\nmov w1,w5\n' + exits + (operation === divide ? 'Ldivision:\nmovz w2,#2\nret\n' : '');
}

// Validate the one trusted adapter before linking. The single external BL
// is the only relocation. Pin code bytes including both save/restore pairs,
// the alignment and sentinel probes, result packing and failure trap.
function checkBridge(b) {
  const {sections, symtab} = validateMachoArm64(b);
  assert.equal(sections.length, 1);
  const [s] = sections;
  assert.deepEqual([s.segname,s.sectname,s.align,s.nreloc,Number(s.size)],
    ['__TEXT','__text',2,1,80]);
  assert.ok(symtab.symbols.some(x => x.name === '_probe' && x.type === 15 &&
    x.sect === 1 && x.value === 0n));
  const at = b.readUInt32LE(s.reloff);
  const info = b.readUInt32LE(s.reloff + 4);
  assert.equal(at, 20);
  assert.equal(info >>> 24, 0x2d); // ARM64_RELOC_BRANCH26, external, 4 bytes, PC-relative
  const target = symtab.symbols[info & 0xffffff];
  assert.deepEqual([target?.name,target?.type,target?.sect], ['_runelle_leaf',1,0]);
  assert.equal(b.subarray(s.offset, s.offset + 80).toString('hex'),
    'fd7bbfa9fd030091f353bfa9530180927401809200000094e94300913f011deb' +
    '610100547f2e00b1210100549f3200b1e1000054f353c1a85f00007121009f1a' +
    '008002aafd7bc1a8c0035fd6000020d4');
  return Buffer.from(b.subarray(s.offset,s.offset + 80));
}

// Resolve the adapter's single external relocation independently. No
// stubs or veneers are needed for the two adjacent small functions.
function checkProgram(program, leafAddress, text, probeAddress, bridge) {
  assert.ok(probeAddress + 80n <= leafAddress || leafAddress + BigInt(text.length) <= probeAddress);
  const delta = leafAddress - (probeAddress + 20n);
  assert.ok(delta % 4n === 0n && delta >= -(1n << 27n) && delta < (1n << 27n));
  const expected = Buffer.from(bridge);
  expected.writeUInt32LE(0x94000000 + Number(BigInt.asUintN(26,delta / 4n)),20);
  checkLinked(program,leafAddress,text);
  checkLinked(program,probeAddress,expected);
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
    let bridge;
    for (const file of ['bridge.s','probe.c']) {
      clang('-c', path.join(__dirname, file), '-o', file + '.o');
      if (file === 'bridge.s') bridge = checkBridge(read(file + '.o'));
      else validateMachoArm64(read(file + '.o'));
    }
    clang('raw.o','bridge.s.o','probe.c.o','-o','program');
    run('/usr/bin/codesign','--force','--sign','-','--timestamp=none','program');
    run('/usr/bin/codesign','--verify','--strict','program');
    assert.equal(run('/usr/bin/lipo','-archs','program').trim(), 'arm64');
    const libs = run('/usr/bin/otool','-L','program').trim().split('\n').slice(1);
    assert.deepEqual(libs.map(l => l.trim().split(' ')[0]), ['/usr/lib/libSystem.B.dylib']);
    const symbols = [...run('/usr/bin/nm','-n','program').matchAll(/^([\da-f]+) T (_runelle_leaf|_probe)$/gmi)];
    function address(name) {
      const matches = symbols.filter(m => m[2] === name);
      assert.equal(matches.length,1);
      return BigInt('0x' + matches[0][1]);
    }
    checkProgram(read('program'),address('_runelle_leaf'),text,address('_probe'),bridge);
    assert.equal(run(path.join(cwd, 'program')), expected);
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}

if (process.platform === 'darwin' && process.arch === 'arm64' &&
    process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
  test('Hosted Apple Silicon leaf disassembly, linked bytes and 484 native outcomes', () => {
    const sysctl = key => execFileSync('/usr/sbin/sysctl', ['-in',key], {encoding:'utf8'}).trim();
    assert.equal(sysctl('hw.optional.arm64'), '1');
    assert.ok(['', '0'].includes(sysctl('sysctl.proc_translated')));
    for (const fixture of fixtures) qualify(fixture);
  });
}
