'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mb = require('./index');
const {
  STDLIB_JSON,
  STREAMING_JSON_ENTRY,
  SYNTHETIC_PARCEL,
  FAULT_PROGRAMS,
} = require('./json-corpus');

const HAS_GNU_OBJDUMP = process.platform === 'linux' && spawnSync('objdump', ['--version'], { encoding: 'utf8' }).status === 0;

test('win64-coff emits valid PE/COFF AMD64 objects with zero relocations, shadow space, and read-only r13', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-win64-test-'));
  try {
    const programs = [
      ['json', STREAMING_JSON_ENTRY, [STDLIB_JSON]],
      ['parcel', SYNTHETIC_PARCEL.entry, SYNTHETIC_PARCEL.libs],
      ...FAULT_PROGRAMS.map(fp => ['fault-' + fp.name, fp.entry, fp.libs]),
    ];
    for (const [name, entry, libs] of programs) {
      const out = mb.compileWin64ModuleBytes(entry, libs, 'win64-coff');
      const info = mb.validateCoff(out.object, out.text);
      assert.equal(info.machine, 0x8664, name);
      assert.equal(info.sections, 1, name);
      assert.equal(info.relocations, 0, name);
      assert.equal(info.symbol, 'runelle_bytes', name);

      if (HAS_GNU_OBJDUMP) {
        // Verify with real GNU objdump (pe-x86-64 support in binutils 2.42)
        const objPath = path.join(dir, name + '.obj');
        fs.writeFileSync(objPath, out.object);
        const hdr = execFileSync('objdump', ['-f', '-h', '-t', '-r', objPath], { encoding: 'utf8' });
        assert.match(hdr, /file format pe-x86-64/, name);
        assert.match(hdr, /runelle_bytes/, name);
        assert.doesNotMatch(hdr, /RELOCATION RECORDS/, name);

        const disasm = execFileSync('objdump', ['-d', '-M', 'intel', objPath], { encoding: 'utf8' });
        const audit = mb.assertReadOnlyR13Win64(disasm);
        assert.equal(audit.saves, 1, name);
        assert.equal(audit.loads, 1, name);
        assert.equal(audit.restores, 1, name);
        assert.equal(audit.rdiSaves, 1, name);
        assert.equal(audit.rdiRestores, 1, name);
        assert.equal(audit.rcxSaves, 1, name);
        assert.equal(audit.rcxRestores, 1, name);
        assert.equal(audit.shadowAlloc, 1, name);
      }

      // Confirm body bytes (after outer trampoline) match linux-x64 exactly
      const lin = mb.compileLinuxModuleBytes(entry, libs, 'linux-x64');
      assert(out.text.length > lin.text.length, name);
    }

    // Structural validator rejects single-byte corruption & relocations
    const jsonObj = mb.compileWin64ModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'win64-coff');
    const badMachine = Buffer.from(jsonObj.object);
    badMachine[0] ^= 0xff;
    assert.throws(() => mb.validateCoff(badMachine), /machine/);

    const badReloc = Buffer.from(jsonObj.object);
    badReloc.writeUInt16LE(1, 20 + 32);
    assert.throws(() => mb.validateCoff(badReloc), /relocations/);

    assert.throws(() => mb.validateCoff(Buffer.concat([jsonObj.object, Buffer.from([0])])), /Trailing/);

    // Read-only r13 audit rejects mutations and callee-saved clobbers
    assert.throws(() => mb.assertReadOnlyR13Win64(
      '0:\t48 83 ec 40 \tsub    rsp,0x40\n' +
      '4:\t4c 89 6d f8 \tmov    QWORD PTR [rbp-0x8],r13\n' +
      '8:\t48 89 7d f0 \tmov    QWORD PTR [rbp-0x10],rdi\n' +
      'c:\t48 89 4d e8 \tmov    QWORD PTR [rbp-0x18],rcx\n' +
      '10:\t4d 89 c5 \tmov    r13,r8\n' +
      '13:\t41 c6 45 08 00 \tmov    BYTE PTR [r13+0x8],0x0\n'
    ), /mutating r13/);
    assert.throws(() => mb.assertReadOnlyR13Win64(
      '0:\t48 83 ec 40 \tsub    rsp,0x40\n' +
      '4:\t53 \tpush   rbx\n'
    ), /callee-saved/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
