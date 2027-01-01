'use strict';
// Offline only: node tests/stage6-object-targets.js <Stage-6 compiler>
// Compile trusted examples to foreign objects. Do not link or execute them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const compiler = process.argv[2];
assert.ok(compiler, 'expected Stage-6 compiler');
const source = fs.readFileSync(path.join(__dirname, '../examples/stage6/ergonomics/receiver_scope.runelle'), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc6-objects-'));
const options = {encoding:'utf8', timeout:15000};
let objects = 0, refused = 0;
function build(name, src, target, flags, reject = false) {
  const file = path.join(dir, name + '.runelle');
  const out = path.join(dir, name + '-' + target + '.o');
  fs.writeFileSync(file, src);
  const r = spawnSync(compiler, [file, '--target', target, ...flags, '-o', out], options);
  assert.equal(r.status, reject ? 2 : 0, name+' '+target+' '+r.stderr);
  if (reject) {
    assert.ok(!fs.existsSync(out));
    refused++;
    return;
  }
  objects++;
  return out;
}

function armText(file, elf) {
  const b = fs.readFileSync(file);
  let start, size;
  if (elf) {
    assert.equal(b.readUInt32LE(0), 0x464c457f);
    assert.equal(b.readUInt16LE(18), 183); // EM_AARCH64
    const section = Number(b.readBigUInt64LE(40)) + 64;
    assert.equal(b.readUInt32LE(section + 4), 1); // first PROGBITS section
    start = Number(b.readBigUInt64LE(section + 24));
    size = Number(b.readBigUInt64LE(section + 32));
  } else {
    assert.equal(b.readUInt32LE(0), 0xfeedfacf);
    assert.equal(b.readUInt32LE(4), 0x0100000c);
    const section = 32 + 72;
    assert.equal(b.toString('ascii', section, section+6), '__text');
    start = b.readUInt32LE(section + 48);
    size = Number(b.readBigUInt64LE(section + 40));
  }
  assert.ok(start > 0 && size > 0 && size % 4 === 0 && start + size <= b.length);
  return b.subarray(start, start + size);
}

function check(name, src, flags = []) {
  const coff = build(name, src, 'win64-coff', flags);
  const windows = fs.readFileSync(coff);
  assert.equal(windows.readUInt16LE(0), 0x8664);
  const asm = execFileSync('objdump', ['-d', coff], options);
  assert.doesNotMatch(asm, /\b(call|jmp)q?\s+\*/);
  const frames = Array.from(asm.matchAll(/sub\s+\$0x([0-9a-f]+),%rsp/g), m => parseInt(m[1],16));
  assert.equal(frames.shift(), 40); // entry alignment plus home space
  assert.ok(frames.length > 0 && frames.every(n => n >= 32 && n % 16 === 0));
  const text = armText(build(name, src, 'arm64-elf', flags), true);
  assert.deepEqual(text, armText(build(name, src, 'arm64-macho', flags), false), name);
  const words = Array.from({length:text.length / 4}, (_, i) => text.readUInt32LE(i * 4));
  const has = (mask, bits) => words.some(w => ((w & mask) >>> 0) === bits);
  assert.ok(has(0xfc000000, 0x94000000)); // BL
  assert.ok(!has(0xfffffc1f, 0xd61f0000) && !has(0xfffffc1f, 0xd63f0000)); // BR, BLR
  for (const w of words) {
    if (((w & 0xffc003ff) >>> 0) === 0xd10003ff) assert.equal((w >>> 10) & 15, 0);
  }
  if (name === 'six') {
    // The last receiver is live. Its two lanes cross Win64 home space.
    for (const disp of [32,40]) {
      assert.ok(asm.includes('%rax,0x'+disp.toString(16)+'(%rsp)'));
      assert.ok(asm.includes('0x'+(disp+16).toString(16)+'(%rbp),%rax'));
    }
    assert.match(asm, /mov\s+%\w+,%rax\n[^\n]+mov\s+%\w+,%rdx/);
    for (const reg of [4,5]) {
      // STUR / LDUR x4,x5 relative to x29 with variable displacement.
      assert.ok(has(0xffe00fff, 0xf80003a0 + reg));
      assert.ok(has(0xffe00fff, 0xf84003a0 + reg));
    }
  }
  return [windows,text];
}

try {
  const plain = check('plain',source);
  check('owned', fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/owned_factory.runelle'),'utf8'));
  check('environment', fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/owned_environment.runelle'),'utf8'));
  check('channels', fs.readFileSync(path.join(__dirname,'../examples/stage6/ergonomics/owned_channels.runelle'),'utf8'));
  const spell = source.replace(/\b(program|struct|fn|let|geis)\b/g,
    word => ({program:'spell',struct:'form',fn:'art',let:'bind',geis:'ward'})[word]);
  assert.deepEqual(check('spell',spell), plain);
  check('debug',source,['-g']);
  check('unoptimized',source,['-O0']);
  check('both',source,['-g','-O0']);
  check('nullary',source.replace('|amount:i64|','||').replace('quote(amount)','quote(65i64)').replace('adjust(p.bytes[0])','adjust()'));
  check('six',source.replace('fn total(',`fn last(a:dyn Price,b:dyn Price,c:dyn Price)->dyn Price {
  return if false {a} else {c}
}
fn total(`).replace('total(select(false,left,right))','total(last(right,right,left))'));
  for (const [name, from, to] of [
    ['mutate','return if fee','left = right return if fee'],
    ['flatten','select(false,left,right)','select(false,1i64,2i64,right)'],
    ['export','fn select','export fn select'],
    ['wrong','adjust(p.bytes[0])','adjust(1u64)'],
    ['escape','return adjust','let leaked = adjust return adjust'],
    ['capture','chosen.quote(amount)','amount'],
    ['over','fn total(', 'fn over(a:dyn Price,b:dyn Price,c:dyn Price,n:i64)->dyn Price {return a} fn total('],
  ]) {
    assert.ok(source.includes(from));
    for (const target of ['win64-coff','arm64-elf','arm64-macho']) {
      build(name, source.replace(from,to), target, [], true);
    }
  }
  console.log({objects,refused});
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
