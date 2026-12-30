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
    const extV1 = runCli(['build', jsonEntry, '--lib', STDLIB_JSON_PATH, '--opt', 'v1', '--extended', '-o', path.join(dir, 'x1.o')]);
    assert.equal(extV1.status, 1);
    assert.match(extV1.stderr, /--opt v1 does not support --extended/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runelle-native --opt v3 --extended compiles multi-stdlib program (json+csv+utf8+math+signed+decimal) with exact profilePure parity', { skip: process.platform !== 'linux' || process.arch !== 'x64' }, () => {
  const { profilePure } = require('./profiler');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-native-multi-stdlib-'));
  try {
    const stdlibDir = path.resolve(__dirname, '../stdlib');
    const libNames = ['json.runelle', 'csv.runelle', 'utf8.runelle', 'math.runelle', 'signed.runelle', 'decimal.runelle', 'ascii.runelle', 'bounds.runelle', 'scalar.runelle'];
    const libPaths = libNames.map(n => path.join(stdlibDir, n));
    const libSources = libPaths.map(p => fs.readFileSync(p, 'utf8'));

    const multiEntry = `program input Bytes
import json.init_state
import json.step_byte
import json.finish_state
import csv.csv_init
import csv.csv_step
import csv.csv_finish
import utf8.utf8_init
import utf8.utf8_step
import utf8.utf8_finish
import math.gcd
import math.isqrt
import math.pow
import math.pow_checked
import signed.decimalWidth
import signed.decimalByte
import decimal.decodeDigit
fn jsonStep(st:Int, i:Int)->Int { return if lt(st, 0) { st } else { step_byte(st, byte(input(), i)) } }
fn csvStep(st:Int, i:Int)->Int { return if lt(st, 0) { st } else { csv_step(st, byte(input(), i)) } }
fn utf8Step(st:Int, i:Int)->Int { return if lt(st, 0) { st } else { utf8_step(st, byte(input(), i)) } }
fn mathScore(n:Int)->Int {
  return add(
    add(gcd(add(n, 48), 18), isqrt(add(n, 100))),
    add(pow(2, 5), pow_checked(3, 3))
  )
}
fn signedScore(n:Int)->Int {
  return add(
    mul(decimalWidth(sub(0, add(n, 10))), 100),
    add(decimalByte(sub(0, add(n, 10)), 1), decodeDigit(55))
  )
}
fn combine(n:Int)->Int {
  return add(
    add(
      if finish_state(repeat(n, init_state(), jsonStep)) { 1000 } else { 0 },
      add(
        if csv_finish(repeat(n, csv_init(), csvStep)) { 2000 } else { 0 },
        if utf8_finish(repeat(n, utf8_init(), utf8Step)) { 4000 } else { 0 }
      )
    ),
    add(mathScore(n), signedScore(n))
  )
}
return combine(length(input()))`;

    const entryPath = path.join(dir, 'multi.runelle');
    fs.writeFileSync(entryPath, multiEntry);

    const exePath = path.join(dir, 'multi-v3');
    const buildArgs = ['build', entryPath, '--opt', 'v3', '--extended', '--target', 'linux-x64', '-o', exePath];
    for (const lp of libPaths) buildArgs.push('--lib', lp);
    const b = runCli(buildArgs);
    assert.equal(b.status, 0, b.stderr);

    const inputs = ['true', '{"a":1}', '[1,2,3]', 'a,b', ''];
    for (const txt of inputs) {
      const want = profilePure(multiEntry, { sources: libSources, input: Buffer.from(txt, 'utf8'), maxFuel: 10000, maxTraceEvents: 0 });
      assert.equal(want.fault, undefined, `expected ok for "${txt}"`);
      const res = spawnSync(exePath, ['--input-text', txt, '--fuel', '10000'], { encoding: 'utf8' });
      assert.equal(res.status, 0, `txt="${txt}": ${res.stderr}`);
      assert.equal(res.stdout.trim(), `${want.value} (remaining=${want.fuel.remaining})`, `mismatch for "${txt}"`);
    }

    // Fuel boundary check
    const sample = '{"a":1}';
    const full = profilePure(multiEntry, { sources: libSources, input: Buffer.from(sample, 'utf8'), maxFuel: 10000, maxTraceEvents: 0 });
    const cutFuel = Math.max(0, full.fuel.used - 1);
    const rCut = spawnSync(exePath, ['--input-text', sample, '--fuel', String(cutFuel)], { encoding: 'utf8' });
    assert.equal(rCut.status, 4);
    assert.equal(rCut.stderr.trim(), 'Limit (remaining=0)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runelle-native simd-build emits zero-relocation AVX2 ELF64 object with vzeroupper', { skip: process.platform !== 'linux' || process.arch !== 'x64' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-native-simd-'));
  try {
    const outO = path.join(dir, 'simd.o');
    const r = runCli(['simd-build', '-o', outO]);
    assert.equal(r.status, 0, r.stderr);
    assert(fs.existsSync(outO));

    const relocs = execFileSync('readelf', ['-r', outO], { encoding: 'utf8' });
    assert.match(relocs, /There are no relocations/);

    const syms = execFileSync('readelf', ['-Ws', outO], { encoding: 'utf8' });
    for (const name of ['checked_add_i32_avx2', 'checked_sum_i32_avx2', 'checked_dot_i32_avx2', 'bytes_scan_json_avx2']) {
      assert.match(syms, new RegExp(`FUNC\\s+GLOBAL\\s+DEFAULT\\s+1\\s+${name}$`, 'm'));
    }

    const disasm = execFileSync('objdump', ['-d', '-M', 'intel', outO], { encoding: 'utf8' });
    assert.match(disasm, /\bvzeroupper\b/);
    assert.match(disasm, /\bymm\d+\b/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
