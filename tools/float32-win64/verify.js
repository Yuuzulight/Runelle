'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const pins = {
  objcopy: "403f90bbd5d26c8ab9a2ad51f56255b812e8858a83aa8740ee71791071ddb580",
  as: '07dd8551ea0aa065975e4dddb8e1bb7dc308d12d54eca22c3858db79467c7cb9',
  'ld.bfd': 'd2766988b6a1b1d1518cdc09242e726d1f24e151e16410ada3092b11ffd9081b',
  objdump: '96afb8521834982d0e711b5d6e9785252bf82129fb0106b93a6bd54d83fae11f',
};
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function check(ok, code) { if (!ok) throw Error(code); }

function verifyTools() {
  check(process.platform === 'linux' && process.arch === 'x64', 'UnsupportedTarget');
  for (const [name, pin] of Object.entries(pins)) {
    const file = '/usr/bin/' + name;
    check(fs.existsSync(file) && digest(fs.readFileSync(file)) === pin, 'UnsupportedToolchain');
  }
}

function tool(dir, name, args, input) {
  const r = spawnSync('/usr/bin/' + name, args, {
    cwd: dir, input, env: { LC_ALL: 'C' }, timeout: 5000, maxBuffer: 65536,
  });
  check(r.status === 0 && !r.stderr.length, 'ToolFailure');
  return r.stdout.toString();
}

// File offset of evaluate and full mul/add baseline digest. The PE checksum
// depends on both instructions, so pin each complete DLL separately.
const files = {
  'unit.o': [0x40,'64a472fe9cc6effc0346dff1136620c3d964052ac84cb9cd6817a7a3c9434ac0'],
  'unit.obj': [0x3c,'49c045c560e1b730cec161ab0521d0b848a80cb86469acaf5ceae68cce7c8618'],
  'unit.dll': [0x400],
  'probe.o': [0xed,'8a5ca7946a53b0f0fc1e82564ea93f83b80b6d1e8e31287da6614c4ed5ee1a3e'],
  proof: [0x10ad,'0c2c32a297d5fb05ba0ef263b5051df3a6154e79e763067693795d9c52f3984d'],
};
const dll = {
  addadd:'031591346a06f6b0f6b880f9cf57a7462d582181c9f099a09f0af0b454413178',
  addmul:'2c3d984261462dd83d8967e0c1e553204aa2902e26d33926346e41ccdcae2d1b',
  muladd:'04a31433d7092dececde3eb6dea8843dd2f437d151cb23ad06ab37c86f88b453',
  mulmul:'eb6c401add9299cddf3b4c55bf4dd63d9c6cfe7609d7e226afb98605dd899e7b',
};

function verifyFile(bytes, kind, ops) {
  const [start,pin] = files[kind];
  const copy = Buffer.from(bytes);
  for (const [i, offset] of [0x75,0x9b].entries()) {
    const opcode = ops[i] === 'mul' ? 0x59 : 0x58;
    check(copy[start+offset] === opcode, 'OpcodeMismatch');
    copy[start+offset] = i === 0 ? 0x59 : 0x58;
  }
  check(pin ? digest(copy) === pin : digest(bytes) === dll[ops.join('')], 'FileMismatch');
  return bytes.subarray(start,start+226);
}

function build(dir, ops) {
  verifyTools();
  check(ops.length === 2 && ops.every(op => op === 'mul' || op === 'add'), 'UnsupportedOp');
  const read = file => fs.readFileSync(path.join(dir,file));
  const template = fs.readFileSync(path.join(__dirname,'leaf.s.in'));
  const probe = fs.readFileSync(path.join(__dirname,'probe.s'));
  check(digest(template) === '6a78dc7a0eb9e61466eea04930fddcac92d48a39f75a454ef638973e2dfd83ed' &&
    digest(probe) === '12394022033cb3f58d0f992feff38591c50d90481ef2b8669582010fdf9296f8',
    'AssemblyMismatch');
  const assembly = template.toString().replace('@FIRST@', ops[0]+'ss').replace('@SECOND@', ops[1]+'ss');
  tool(dir,'as',['--64','--fatal-warnings','-o','unit.o'],assembly);
  const leaf = verifyFile(read('unit.o'),'unit.o',ops);
  function compare(file) {
    const bytes = read(file);
    check(leaf.equals(verifyFile(bytes,file,ops)), 'LinkMismatch');
    return bytes;
  }
  tool(dir,'objcopy',['-j','.text','-O','pe-x86-64','unit.o','unit.obj']);
  compare('unit.obj');
  fs.writeFileSync(path.join(dir,'unit.def'),'EXPORTS evaluate\n');
  tool(dir,'ld.bfd',['-mi386pep','--dll','--no-insert-timestamp','--disable-auto-import',
    '--exclude-all-symbols','-s','-e','0','-o','unit.dll','unit.obj','unit.def']);
  const pe = compare('unit.dll');
  // Reviewed PE32+ layout. One named export at RVA 0x1000, no initialization.
  const header = pe.readUInt32LE(60);
  check(pe.readUInt16LE(header+4) === 0x8664 && pe.readUInt16LE(header+24) === 0x20b &&
    pe.readUInt32LE(header+40) === 0 && pe.readUInt32LE(0x818) === 1 &&
    pe.readUInt32LE(0x828) === 0x1000 && pe.toString('ascii',0x83b,0x844) === 'evaluate\0',
    'ExportMismatch');
  fs.writeFileSync(path.join(dir,'leaf.bin'),pe.subarray(0x400,0x400+226));
  tool(dir,'as',['--64','--fatal-warnings','-o','probe.o'],probe);
  compare('probe.o');
  tool(dir,'ld.bfd',['-m','elf_x86_64','-static','-s','-z','noexecstack','--build-id=none',
    '-e','_start','-o','proof','probe.o']);
  const image = compare('proof');
  const listing = tool(dir, 'objdump', ['-d','--no-show-raw-insn','proof'])
    .split('\n').filter(line => /^\s*[0-9a-f]+:/.test(line))
    .map(line => line.trim().replace(/\s+/g,' ')).join('\n') + '\n';
  const reviewed = fs.readFileSync(path.join(__dirname,'reviewed.txt'));
  check(digest(reviewed) === '8f3c359e2765eef076fe42694094d04e0e8210bea1f4450f1123b11b3882e20e',
    'ReviewMismatch');
  check(listing === reviewed.toString().replace('mulss', '@FIRST@').replace('addss', ops[1]+'ss')
    .replace('@FIRST@', ops[0]+'ss'), 'DisassemblyMismatch');
  return {image,pe};
}

module.exports = { build, verifyFile, verifyTools };
