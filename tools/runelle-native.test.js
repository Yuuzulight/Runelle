'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mb = require('../compiler/experimental/module-bytes');
const { STREAMING_JSON_ENTRY } = require('../compiler/experimental/module-bytes/json-corpus');
const { executeArm64 } = require('../compiler/experimental/module-bytes/arm64-decode');

const CLI = path.resolve(__dirname, 'runelle-native.js');
const STDLIB_JSON_PATH = path.resolve(__dirname, '../stdlib/json.runelle');

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

test('runelle-native build produces valid exe, .o, .obj, Mach-O .o, ELF64 arm64 .o, and .wasm', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-native-cli-test-'));
  try {
    const entryPath = path.join(dir, 'json_entry.runelle');
    fs.writeFileSync(entryPath, STREAMING_JSON_ENTRY);

    // 1. Linux x64 standalone executable
    if (process.platform === 'linux' && process.arch === 'x64') {
      const exePath = path.join(dir, 'json-app');
      const b = runCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--opt', 'base', '--target', 'linux-x64', '-o', exePath]);
      assert.equal(b.status, 0, b.stderr);
      assert(fs.existsSync(exePath));

      // Verify GNU_STACK RW and libc.so.6 only
      const hdrs = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8' });
      assert.match(hdrs, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/);
      const dyn = execFileSync('readelf', ['-W', '-d', exePath], { encoding: 'utf8' });
      const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)].map(m => m[1]);
      assert.deepEqual(needed, ['libc.so.6']);

      // Execute standalone exe directly
      const rTrue = spawnSync(exePath, ['--input-text', 'true', '--fuel', '10000'], { encoding: 'utf8' });
      assert.equal(rTrue.status, 0, rTrue.stderr);
      assert.match(rTrue.stdout.trim(), /^true \(remaining=\d+\)$/);

      const rHex = spawnSync(exePath, ['--input-hex', '5b 31 2c 32 5d', '--fuel', '10000'], { encoding: 'utf8' });
      assert.equal(rHex.status, 0, rHex.stderr);
      assert.match(rHex.stdout.trim(), /^true \(remaining=\d+\)$/);

      const rFalse = spawnSync(exePath, ['--input-text', '[1,]', '--fuel', '10000'], { encoding: 'utf8' });
      assert.equal(rFalse.status, 0, rFalse.stderr);
      assert.match(rFalse.stdout.trim(), /^false \(remaining=\d+\)$/);

      const rLimit = spawnSync(exePath, ['--input-text', 'true', '--fuel', '5'], { encoding: 'utf8' });
      assert.equal(rLimit.status, 4);
      assert.equal(rLimit.stderr.trim(), 'Limit (remaining=0)');
    }

    // 2. Linux x64 ELF64 .o
    const elfO = path.join(dir, 'json.o');
    let r = runCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--target', 'linux-x64', '-o', elfO]);
    assert.equal(r.status, 0, r.stderr);
    const elfBuf = fs.readFileSync(elfO);
    const elfExpected = mb.compileLinuxModuleBytes(STREAMING_JSON_ENTRY, [fs.readFileSync(STDLIB_JSON_PATH, 'utf8')], 'linux-x64');
    mb.validateElf(elfBuf, elfExpected.text);

    // 3. Win64 PE/COFF .obj
    const winObj = path.join(dir, 'json.obj');
    r = runCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--target', 'win64-coff', '-o', winObj]);
    assert.equal(r.status, 0, r.stderr);
    const coffInfo = mb.validateCoff(fs.readFileSync(winObj));
    assert.equal(coffInfo.relocations, 0);
    assert.equal(coffInfo.symbol, 'runelle_bytes');

    // 4. Mach-O arm64 .o
    const machoO = path.join(dir, 'json.macho.o');
    r = runCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--target', 'arm64-macho', '-o', machoO]);
    assert.equal(r.status, 0, r.stderr);
    const machoBuf = fs.readFileSync(machoO);
    const machoInfo = mb.validateArm64MachO(machoBuf);
    assert.equal(machoInfo.symbol, '_runelle_bytes');
    assert.equal(machoInfo.relocations, 0);
    const machoExec = executeArm64(machoBuf.subarray(208, 208 + machoInfo.textSize), 10000, mb.encodeFrame(Buffer.from('true')), 'Bool');
    assert.equal(machoExec.ok, true);
    assert.equal(machoExec.value, true);

    // 5. ELF64 AArch64 .o
    const armElfO = path.join(dir, 'json.arm64.o');
    r = runCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--target', 'arm64-elf', '-o', armElfO]);
    assert.equal(r.status, 0, r.stderr);
    const armElfInfo = mb.validateArm64Elf(fs.readFileSync(armElfO));
    assert.equal(armElfInfo.machine, 183);
    assert.equal(armElfInfo.symbol, 'runelle_bytes');

    // 6. Direct Wasm .wasm
    const wasmOut = path.join(dir, 'json.wasm');
    r = runCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--target', 'wasm', '-o', wasmOut]);
    assert.equal(r.status, 0, r.stderr);
    mb.validateWasm(fs.readFileSync(wasmOut), 31);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runelle-native run reports exact output, remaining fuel, and fault exit codes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-native-run-test-'));
  try {
    const jsonEntry = path.join(dir, 'json.runelle');
    fs.writeFileSync(jsonEntry, STREAMING_JSON_ENTRY);
    const ok = runCli(['run', jsonEntry, '--lib', STDLIB_JSON_PATH, '--input-text', '{"a":1}', '--fuel', '10000']);
    assert.equal(ok.status, 0, ok.stderr);
    const wasm = mb.bindWasmModuleBytes(STREAMING_JSON_ENTRY, [fs.readFileSync(STDLIB_JSON_PATH, 'utf8')]);
    const want = wasm.execute(Buffer.from('{"a":1}'), 10000);
    assert.equal(ok.stdout.trim(), `${want.value} (remaining=${want.remaining})`);

    // Bounds fault
    const boundsEntry = path.join(dir, 'bounds.runelle');
    fs.writeFileSync(boundsEntry, 'program input Bytes return byte(input(), 0)');
    const bRes = runCli(['run', boundsEntry, '--input-hex', '', '--fuel', '100']);
    assert.equal(bRes.status, 5);
    assert.match(bRes.stderr.trim(), /^Bounds \(remaining=\d+\)$/);

    // Division fault
    const divEntry = path.join(dir, 'div.runelle');
    fs.writeFileSync(divEntry, 'program input Bytes return add(length(input()), div(1, 0))');
    const dRes = runCli(['run', divEntry, '--input-text', 'x', '--fuel', '100']);
    assert.equal(dRes.status, 3);
    assert.match(dRes.stderr.trim(), /^Division \(remaining=\d+\)$/);

    // Overflow fault
    const ovEntry = path.join(dir, 'ov.runelle');
    fs.writeFileSync(ovEntry, 'program input Bytes return add(length(input()), mul(2147483647, 2))');
    const oRes = runCli(['run', ovEntry, '--input-text', 'x', '--fuel', '100']);
    assert.equal(oRes.status, 2);
    assert.match(oRes.stderr.trim(), /^Overflow \(remaining=\d+\)$/);

    // Extended profile flag
    const fns = [];
    for (let i = 36; i >= 0; i--) {
      const a = 2 * i + 1;
      const b = 2 * i + 2;
      if (b < 37) fns.push(`fn f${i}()->Int { return add(f${a}(), f${b}()) }`);
      else if (a < 37) fns.push(`fn f${i}()->Int { return add(f${a}(), 1) }`);
      else fns.push(`fn f${i}()->Int { return 1 }`);
    }
    const extEntry = path.join(dir, 'ext.runelle');
    fs.writeFileSync(extEntry, `program input Bytes ${fns.join(' ')} return add(length(input()), f0())`);
    const strictFail = runCli(['run', extEntry, '--input-text', 'abc']);
    assert.equal(strictFail.status, 1);
    assert.match(strictFail.stderr, /at most 36 functions/);
    const extOk = runCli(['run', extEntry, '--extended', '--input-text', 'abc']);
    assert.equal(extOk.status, 0, extOk.stderr);
    assert.match(extOk.stdout.trim(), /^22 \(remaining=\d+\)$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runelle-native --opt v1, v2, and v3 match base Streaming JSON output and fuel exactly', { skip: process.platform !== 'linux' || process.arch !== 'x64' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-native-opt-test-'));
  try {
    const jsonEntry = path.join(dir, 'json.runelle');
    fs.writeFileSync(jsonEntry, STREAMING_JSON_ENTRY);
    const input = '{"hello":"world","n":42}';
    const baseRun = runCli(['run', jsonEntry, '--lib', STDLIB_JSON_PATH, '--opt', 'base', '--input-text', input, '--fuel', '10000']);
    assert.equal(baseRun.status, 0, baseRun.stderr);
    for (const opt of ['v1', 'v2', 'v3']) {
      const r = runCli(['run', jsonEntry, '--lib', STDLIB_JSON_PATH, '--opt', opt, '--input-text', input, '--fuel', '10000']);
      assert.equal(r.status, 0, `${opt}: ${r.stderr}`);
      assert.equal(r.stdout.trim(), baseRun.stdout.trim(), `${opt} output/fuel mismatch`);
    }
    const extV3 = runCli(['build', jsonEntry, '--lib', STDLIB_JSON_PATH, '--opt', 'v3', '--extended', '-o', path.join(dir, 'x.o')]);
    assert.equal(extV3.status, 1);
    assert.match(extV3.stderr, /--opt v3 does not support --extended/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
