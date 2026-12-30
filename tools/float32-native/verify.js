'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const pins = {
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

// Reviewed mul/add baseline. Verify both selected opcodes *before* comparing
// the entire file against the baseline with just those bytes normalized.
function verifyFile(bytes, kind, ops) {
  const object = kind === 'object';
  const start = object ? 0x40 : 0x1000;
  const copy = Buffer.from(bytes);
  for (const [i, offset] of [0xb6, 0xde].entries()) {
    const opcode = ops[i] === 'mul' ? 0x59 : 0x58;
    check(copy[start + offset] === opcode, 'OpcodeMismatch');
    copy[start + offset] = i === 0 ? 0x59 : 0x58;
  }
  const pin = object ? '9f669c851c12543741d94a89c8e47c21f50a9e880f9cd6bba67bedc7f95cb94a'
    : 'a087de064a1fb3604c5b09b8de8afe89c7fe515b0647c67eab70d76d9908d0bc';
  check(digest(copy) === pin, object ? 'ObjectMismatch' : 'ImageMismatch');
  return bytes.subarray(start, start + 0x14a);
}

function build(dir, ops) {
  verifyTools();
  check(ops.length === 2 && ops.every(op => op === 'mul' || op === 'add'), 'UnsupportedOp');
  const template = fs.readFileSync(path.join(__dirname, 'program.s.in'));
  check(digest(template) === '71c6581edae4249a08fa2b23a525e5dd8f81dea60079636aa6d7a228a44831f3',
    'AssemblyMismatch');
  const assembly = template.toString().replace('@FIRST@', ops[0]+'ss').replace('@SECOND@', ops[1]+'ss');
  tool(dir, 'as', ['--64','--fatal-warnings','-o','unit.o'], assembly);
  const obj = fs.readFileSync(path.join(dir,'unit.o'));
  const text = verifyFile(obj, 'object', ops);
  tool(dir, 'ld.bfd', ['-m','elf_x86_64','-static','-s','-z','noexecstack','--build-id=none',
    '-e','_start','-o','proof','unit.o']);
  const image = fs.readFileSync(path.join(dir,'proof'));
  check(text.equals(verifyFile(image, 'image', ops)), 'LinkMismatch');

  const listing = tool(dir, 'objdump', ['-d','--no-show-raw-insn','proof'])
    .split('\n').filter(line => /^\s*[0-9a-f]+:/.test(line))
    .map(line => line.trim().replace(/\s+/g,' ')).join('\n') + '\n';
  const reviewed = fs.readFileSync(path.join(__dirname,'reviewed.txt'));
  check(digest(reviewed) === 'f89626a2b9a79caca972d61ecc8dc6402e06cb1e5283355f245b09316c650305',
    'ReviewMismatch');
  check(listing === reviewed.toString().replace('mulss', '@FIRST@').replace('addss', ops[1]+'ss')
    .replace('@FIRST@', ops[0]+'ss'), 'DisassemblyMismatch');
  return image;
}

module.exports = { build, verifyFile, verifyTools };
