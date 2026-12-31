'use strict';

// Real end-to-end verification for Runelle Native DWARF v4 Debug Info Emission
// & real host toolchain integration (readelf, objdump, addr2line, gdb, cc).
// Zero mocks: every DWARF object and linked executable is verified directly by
// GNU Binutils and GDB on Linux x86-64.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mb = require('./index');
const {
  DWARF_VERSION,
  PRODUCER,
  encodeULEB128,
  encodeSLEB128,
  decodeULEB128,
  decodeSLEB128,
  buildDebugAbbrev,
  buildDebugLine,
  buildDebugInfo,
  buildDwarfSections,
  buildElf64WithDwarf,
  compileLinuxModuleBytesWithDwarf,
} = require('./dwarf-x64');
const { compileLinuxModuleBytesOptV3 } = require('./linux-x64-opt-v3');
const { STDLIB_JSON, STREAMING_JSON_ENTRY } = require('./json-corpus');
const { profilePure } = require('../../../tools/profiler');
const {
  inspectDwarfObject,
  resolveNativeAddress,
  runGdbBatchSummary,
} = require('../../../tools/debugger/dwarf');

const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const HAS_GDB = IS_LINUX_X64 && spawnSync('gdb', ['--version'], { encoding: 'utf8' }).status === 0;
const NATIVE_CLI = path.resolve(__dirname, '../../../tools/runelle-native.js');
const STDLIB_JSON_PATH = path.resolve(__dirname, '../../../stdlib/json.runelle');

function runNativeCli(args) {
  return spawnSync(process.execPath, [NATIVE_CLI, ...args], { encoding: 'utf8', timeout: 30000 });
}

function assertReadelfClean(filePath) {
  const res = spawnSync('readelf', ['--debug-dump=info,abbrev,line', filePath], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(res.status, 0, `readelf failed on ${filePath}: ${res.stderr}`);
  assert.equal(
    res.stderr.trim(),
    '',
    `readelf emitted DWARF warnings/errors on ${filePath}:\n${res.stderr}`
  );
  return res.stdout;
}

function findElfFuncSymbol(filePath, symName) {
  const out = execFileSync('readelf', ['-Ws', filePath], { encoding: 'utf8' });
  const m = out.match(
    new RegExp(`^\\s*\\d+:\\s+([0-9a-f]+)\\s+(\\d+)\\s+FUNC\\s+(GLOBAL|LOCAL)\\s+DEFAULT\\s+(\\d+)\\s+${symName}$`, 'm')
  );
  assert(m, `Expected ELF FUNC symbol ${symName} in ${filePath}`);
  return {
    addr: parseInt(m[1], 16),
    addrHex: '0x' + m[1],
    size: Number(m[2]),
    bind: m[3],
    shndx: Number(m[4]),
  };
}

test('LEB128 ULEB128/SLEB128 encoders and decoders round-trip boundary values', () => {
  const uValues = [0, 1, 63, 64, 127, 128, 129, 255, 16383, 16384, 624485, 0x7fffffff, 0xffffffff];
  assert.deepEqual(encodeULEB128(624485), [0xe5, 0x8e, 0x26]); // DWARF spec example
  for (const v of uValues) {
    const enc = encodeULEB128(v);
    const dec = decodeULEB128(Buffer.from(enc), 0);
    assert.equal(dec.value, v, `ULEB128 round-trip failed for ${v}`);
    assert.equal(dec.nextOffset, enc.length);
  }

  const sValues = [0, 1, -1, 63, -64, 64, -65, 127, -128, 128, -129, -123456, 123456, -2147483648, 2147483647];
  assert.deepEqual(encodeSLEB128(-123456), [0xc0, 0xbb, 0x78]); // DWARF spec example
  for (const v of sValues) {
    const enc = encodeSLEB128(v);
    const dec = decodeSLEB128(Buffer.from(enc), 0);
    assert.equal(dec.value, v, `SLEB128 round-trip failed for ${v}`);
    assert.equal(dec.nextOffset, enc.length);
  }

  // Standalone section builders produce valid non-empty DWARF v4 buffers
  const abbrev = buildDebugAbbrev();
  assert(abbrev.length > 20 && abbrev[abbrev.length - 1] === 0);
  const line = buildDebugLine({
    directories: [],
    files: [{ name: 'unit.runelle', dirIndex: 0 }],
    rows: [{ pcOffset: 0, fileIndex: 1, line: 3, column: 2, prologueEnd: true }],
    textLength: 16,
  });
  assert.equal(line.buffer.readUInt16LE(4), DWARF_VERSION);
  assert.equal(line.relocs.length, 1);

  const info = buildDebugInfo({
    compDir: '/tmp',
    entryName: 'unit.runelle',
    textLength: 16,
    subprograms: [{ name: 'runelle_bytes', declFile: 1, declLine: 1, declColumn: 1, returnType: 'Int', external: true, lowPc: 0, highPc: 16, params: [] }],
  });
  assert.equal(info.buffer.readUInt16LE(4), DWARF_VERSION);
  assert.equal(info.buffer[10], 8); // 64-bit address_size

  const dwarf = buildDwarfSections({
    compDir: '/tmp',
    entryName: 'unit.runelle',
    textLength: 16,
    files: [{ name: 'unit.runelle', dirIndex: 0 }],
    rows: [{ pcOffset: 0, fileIndex: 1, line: 1, column: 1 }],
    subprograms: [{ name: 'runelle_bytes', declFile: 1, declLine: 1, declColumn: 1, returnType: 'Int', external: true, lowPc: 0, highPc: 16, params: [] }],
  });
  const elf = buildElf64WithDwarf({
    text: Buffer.alloc(16, 0x90),
    symbols: [{ name: 'runelle_bytes', value: 0, size: 16, global: true }],
    dwarf,
  });
  const inspected = inspectDwarfObject(elf);
  assert.equal(inspected.elfType, 'REL');
  assert.equal(inspected.dwarfVersion, 4);
  assert.equal(inspected.hasNonExecStack, true);
  assert.equal(inspected.compileUnits[0].producer, PRODUCER);
});

test('non-debug ELF64 .o remains 100% bit-identical with 0 relocations, and debug .text is bit-identical + read-only r13', { skip: !IS_LINUX_X64 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-dwarf-bitid-'));
  try {
    const entryPath = path.join(dir, 'json_entry.runelle');
    fs.writeFileSync(entryPath, STREAMING_JSON_ENTRY);

    // 1. Base non-debug .o via API & CLI: exact bit-identical, strict validateElf, 0 relocations
    const baseApi = mb.compileLinuxModuleBytes(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'linux-x64');
    mb.validateElf(baseApi.object, baseApi.text);

    const cliPlainO = path.join(dir, 'plain_base.o');
    const rPlain = runNativeCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--opt', 'base', '-o', cliPlainO]);
    assert.equal(rPlain.status, 0, rPlain.stderr);
    const cliPlainBuf = fs.readFileSync(cliPlainO);
    assert(cliPlainBuf.equals(baseApi.object), 'Non-debug CLI base .o must be 100% bit-identical to compileLinuxModuleBytes');
    const relPlain = execFileSync('readelf', ['-r', cliPlainO], { encoding: 'utf8' });
    assert.match(relPlain, /There are no relocations/);

    // 2. Base debug .o: exact same .text machine code bytes AND read-only r13!
    const baseDbg = compileLinuxModuleBytesWithDwarf(STREAMING_JSON_ENTRY, [STDLIB_JSON], {
      opt: 'base',
      entryFile: entryPath,
      libFiles: [STDLIB_JSON_PATH],
    });
    assert(baseDbg.text.equals(baseApi.text), 'Debug base .text must be 100% bit-identical to non-debug base .text');
    const dbgBaseO = path.join(dir, 'dbg_base.o');
    fs.writeFileSync(dbgBaseO, baseDbg.object);
    mb.assertReadOnlyR13(execFileSync('objdump', ['-d', '-M', 'intel', dbgBaseO], { encoding: 'utf8' }));

    // 3. opt-v3 non-debug .o vs debug .o: non-debug passes validateElf (0 relocs), debug .text is 100% bit-identical!
    const v3Api = compileLinuxModuleBytesOptV3(STREAMING_JSON_ENTRY, [STDLIB_JSON], 'linux-x64', {});
    mb.validateElf(v3Api.object, v3Api.text);

    const cliV3PlainO = path.join(dir, 'plain_v3.o');
    const rV3Plain = runNativeCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--opt', 'v3', '-o', cliV3PlainO]);
    assert.equal(rV3Plain.status, 0, rV3Plain.stderr);
    assert(fs.readFileSync(cliV3PlainO).equals(v3Api.object), 'Non-debug CLI opt-v3 .o must be 100% bit-identical');
    assert.match(execFileSync('readelf', ['-r', cliV3PlainO], { encoding: 'utf8' }), /There are no relocations/);

    const v3Dbg = compileLinuxModuleBytesWithDwarf(STREAMING_JSON_ENTRY, [STDLIB_JSON], {
      opt: 'v3',
      entryFile: entryPath,
      libFiles: [STDLIB_JSON_PATH],
    });
    assert(v3Dbg.text.equals(v3Api.text), 'Debug opt-v3 .text must be 100% bit-identical to non-debug opt-v3 .text');
    const dbgV3O = path.join(dir, 'dbg_v3.o');
    fs.writeFileSync(dbgV3O, v3Dbg.object);
    mb.assertReadOnlyR13(execFileSync('objdump', ['-d', '-M', 'intel', dbgV3O], { encoding: 'utf8' }));

    // 4. Reject unsupported --debug target/opt combinations cleanly
    const badTarget = runNativeCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--target', 'wasm', '--debug', '-o', path.join(dir, 'bad.wasm')]);
    assert.equal(badTarget.status, 1);
    assert.match(badTarget.stderr, /--debug is only supported for --target linux-x64/);

    const badOpt = runNativeCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--opt', 'v1', '--debug', '-o', path.join(dir, 'bad.o')]);
    assert.equal(badOpt.status, 1);
    assert.match(badOpt.stderr, /--debug is supported for --opt base and --opt v3/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('standard-syntax multi-function program: real readelf, objdump -d -l, addr2line, and gdb --batch breakpoints & backtrace', { skip: !IS_LINUX_X64 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-dwarf-std-'));
  try {
    const src = [
      'program input Bytes',
      'const BIAS:Int = 7;',
      'fn leaf_mul(a:Int, b:Int)->Int {',
      '  return add(mul(a, b), BIAS)',
      '}',
      'fn mid_sum(x:Int, flag:Bool)->Int {',
      '  return if flag {',
      '    leaf_mul(x, 3)',
      '  } else {',
      '    leaf_mul(x, 2)',
      '  }',
      '}',
      'fn top_score(n:Int)->Int {',
      '  return add(mid_sum(n, lt(2, n)), 100)',
      '}',
      'return top_score(byte(input(), 0))',
    ].join('\n') + '\n';

    const srcPath = path.join(dir, 'score.runelle');
    const objPath = path.join(dir, 'score.o');
    const binPath = path.join(dir, 'score-app');
    fs.writeFileSync(srcPath, src);

    const bObj = runNativeCli(['build', srcPath, '--debug', '-o', objPath]);
    assert.equal(bObj.status, 0, bObj.stderr);
    const bBin = runNativeCli(['build', srcPath, '-g', '-o', binPath]);
    assert.equal(bBin.status, 0, bBin.stderr);

    // 1. readelf --debug-dump=info,abbrev,line on BOTH .o and linked executable: 0 warnings/errors!
    for (const target of [objPath, binPath]) {
      const dump = assertReadelfClean(target);
      assert.match(dump, /DW_TAG_compile_unit/);
      assert.match(dump, /Runelle native x64/);
      assert.match(dump, /DW_TAG_base_type/);
      assert.match(dump, /DW_TAG_subprogram/);
      assert.match(dump, /DW_TAG_formal_parameter/);
      assert.match(dump, /score\.runelle/);
      for (const fnName of ['runelle_bytes', 'leaf_mul', 'mid_sum', 'top_score', 'runelle_entry']) {
        assert.match(dump, new RegExp(`DW_AT_name\\s*:.*${fnName}`), `${target} missing subprogram ${fnName}`);
      }
    }

    // Verify .symtab symbols & relocations & non-exec stack
    const objInfo = inspectDwarfObject(objPath);
    assert.equal(objInfo.dwarfVersion, 4);
    assert.equal(objInfo.hasNonExecStack, true);
    assert(objInfo.relocations.debugInfo > 0);
    assert.equal(objInfo.relocations.debugLine, 1);
    assert.equal(objInfo.readelf.ok, true);

    const leafSym = findElfFuncSymbol(binPath, 'leaf_mul');
    const midSym = findElfFuncSymbol(binPath, 'mid_sum');
    const topSym = findElfFuncSymbol(binPath, 'top_score');
    findElfFuncSymbol(binPath, 'runelle_bytes');

    // 2. objdump -d -l interleaves score.runelle:<line> lines!
    const disasm = execFileSync('objdump', ['-d', '-l', binPath], { encoding: 'utf8' });
    assert.match(disasm, /score\.runelle:4\b/);
    assert.match(disasm, /score\.runelle:7\b/);
    assert.match(disasm, /score\.runelle:14\b/);
    assert.match(disasm, /score\.runelle:16\b/);

    // 3. addr2line -e <bin> -f -p resolves native PCs back to exact Runelle functions & lines!
    const aLeaf = execFileSync('addr2line', ['-e', binPath, '-f', '-p', '0x' + (leafSym.addr + 11).toString(16)], { encoding: 'utf8' }).trim();
    assert.match(aLeaf, /^leaf_mul at .*score\.runelle:4$/);
    const aMid = execFileSync('addr2line', ['-e', binPath, '-f', '-p', '0x' + (midSym.addr + 11).toString(16)], { encoding: 'utf8' }).trim();
    assert.match(aMid, /^mid_sum at .*score\.runelle:7$/);
    const aTop = execFileSync('addr2line', ['-e', binPath, '-f', '-p', '0x' + (topSym.addr + 11).toString(16)], { encoding: 'utf8' }).trim();
    assert.match(aTop, /^top_score at .*score\.runelle:14$/);

    // Also test tools/debugger/dwarf.js resolveNativeAddress on bin, .o, and Buffer
    const rBin = resolveNativeAddress(binPath, leafSym.addr + 11);
    assert.equal(rBin.function, 'leaf_mul');
    assert.equal(rBin.basename, 'score.runelle');
    assert.equal(rBin.line, 4);
    assert.equal(rBin.source, 'addr2line');

    const objLeaf = objInfo.symbols.find(s => s.name === 'leaf_mul');
    const rObj = resolveNativeAddress(objPath, objLeaf.value + 11, { useTool: false });
    assert.equal(rObj.function, 'leaf_mul');
    assert.equal(rObj.basename, 'score.runelle');
    assert.equal(rObj.line, 4);

    // 4. Real gdb --batch: break by source file:line AND by symbol name, inspect bt + args, continue to parity!
    const inputByte = 5; // 5 > 2 => leaf_mul(5, 3) = 22 => top_score = 122
    const expected = profilePure(src, { input: Uint8Array.of(inputByte), maxFuel: 10000, maxTraceEvents: 0 });
    assert.equal(expected.fault, undefined);
    const wantLine = `${expected.value} (remaining=${expected.fuel.remaining})`;

    if (HAS_GDB) {
      const gdb = runGdbBatchSummary(binPath, {
        breakpoints: ['score.runelle:7', 'leaf_mul'],
        args: ['--input-hex', '05', '--fuel', '10000'],
        maxHits: 2,
      });
      assert.equal(gdb.ok, true, `gdb failed:\n${gdb.rawStdout}\n${gdb.rawStderr}`);
      assert.equal(gdb.exitCode, 0);
      assert.equal(gdb.programOutput, wantLine);
      assert.equal(gdb.hits.length, 2);

      // Hit 0: score.runelle:7 inside mid_sum(x=5, flag=true)
      assert.equal(gdb.hits[0].function, 'mid_sum');
      assert.equal(gdb.hits[0].basename, 'score.runelle');
      assert.equal(gdb.hits[0].line, 7);
      assert.match(gdb.hits[0].argsText, /x = 5/);
      assert.match(gdb.hits[0].argsText, /flag = (true|1)/);

      // Hit 1: leaf_mul(a=5, b=3) with full Runelle call stack in bt!
      assert.equal(gdb.hits[1].function, 'leaf_mul');
      assert.equal(gdb.hits[1].basename, 'score.runelle');
      assert.equal(gdb.hits[1].line, 4);
      assert.match(gdb.hits[1].argsText, /a = 5/);
      assert.match(gdb.hits[1].argsText, /b = 3/);
      const btNames = gdb.hits[1].backtrace.map(f => f.function);
      assert.deepEqual(btNames.slice(0, 5), ['leaf_mul', 'mid_sum', 'top_score', 'runelle_entry', 'runelle_bytes']);
      assert.equal(gdb.hits[1].backtrace[1].basename, 'score.runelle');
      assert.equal(gdb.hits[1].backtrace[2].basename, 'score.runelle');
    }

    // Verify `runelle-native.js run --debug` matches exact output & fuel too
    const rRun = runNativeCli(['run', srcPath, '--debug', '--input-hex', '05', '--fuel', '10000']);
    assert.equal(rRun.status, 0, rRun.stderr);
    assert.equal(rRun.stdout.trim(), wantLine);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('spell-syntax multi-unit program (domain/access/art/form/rune/invoke/generate + contextual geis) and fail-closed contract-clause geis', { skip: !IS_LINUX_X64 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-dwarf-spell-'));
  try {
    const domainSrc = [
      'domain arcane',
      'rune SCALE:Int = 4;',
      'export art amplify(geis:Int)->Int {',
      '  return add(mul(geis, SCALE), 1)',
      '}',
    ].join('\n') + '\n';

    const entrySrc = [
      'system input Bytes',
      'access arcane.amplify',
      'form Span(lo:Int, hi:Int)',
      'art measure(x:Int)->Span {',
      '  return generate Span(x, invoke amplify(x))',
      '}',
      'art combine(s:Span)->Int {',
      '  return invoke add(s.lo, s.hi)',
      '}',
      'return invoke combine(invoke measure(byte(input(), 0)))',
    ].join('\n') + '\n';

    const domPath = path.join(dir, 'arcane.runelle');
    const entPath = path.join(dir, 'spell_main.runelle');
    const objPath = path.join(dir, 'spell.o');
    const binPath = path.join(dir, 'spell-app');
    fs.writeFileSync(domPath, domainSrc);
    fs.writeFileSync(entPath, entrySrc);

    const bObj = runNativeCli(['build', entPath, '--lib', domPath, '--extended', '--debug', '-o', objPath]);
    assert.equal(bObj.status, 0, bObj.stderr);
    const bBin = runNativeCli(['build', entPath, '--lib', domPath, '--extended', '-g', '-o', binPath]);
    assert.equal(bBin.status, 0, bBin.stderr);

    // 1. readelf clean with 0 warnings/errors on both .o and binary
    for (const target of [objPath, binPath]) {
      const dump = assertReadelfClean(target);
      assert.match(dump, /DW_TAG_compile_unit/);
      assert.match(dump, /DW_TAG_subprogram/);
      assert.match(dump, /arcane\.runelle/);
      assert.match(dump, /spell_main\.runelle/);
      for (const fnName of ['amplify', 'measure', 'combine', 'runelle_entry', 'runelle_bytes']) {
        assert.match(dump, new RegExp(`DW_AT_name\\s*:.*${fnName}`), `${target} missing ${fnName}`);
      }
    }

    // 2. objdump -d -l shows BOTH spell_main.runelle and arcane.runelle lines
    const disasm = execFileSync('objdump', ['-d', '-l', binPath], { encoding: 'utf8' });
    assert.match(disasm, /arcane\.runelle:4\b/);
    assert.match(disasm, /spell_main\.runelle:5\b/);
    assert.match(disasm, /spell_main\.runelle:8\b/);
    assert.match(disasm, /spell_main\.runelle:10\b/);

    // 3. addr2line resolves amplify (from domain arcane) and combine (from system spell_main)
    const ampSym = findElfFuncSymbol(binPath, 'amplify');
    const combSym = findElfFuncSymbol(binPath, 'combine');
    const aAmp = resolveNativeAddress(binPath, ampSym.addr + 11);
    assert.equal(aAmp.function, 'amplify');
    assert.equal(aAmp.basename, 'arcane.runelle');
    assert.equal(aAmp.line, 4);
    const aComb = resolveNativeAddress(binPath, combSym.addr + 11);
    assert.equal(aComb.function, 'combine');
    assert.equal(aComb.basename, 'spell_main.runelle');
    assert.equal(aComb.line, 8);

    // 4. gdb --batch: break on domain source line AND spell art symbol, verify bt + args + exact parity!
    const want = profilePure(entrySrc, { sources: [domainSrc], input: Uint8Array.of(9), maxFuel: 10000, maxTraceEvents: 0 });
    assert.equal(want.fault, undefined);
    const wantOut = `${want.value} (remaining=${want.fuel.remaining})`;

    if (HAS_GDB) {
      const gdb = runGdbBatchSummary(binPath, {
        breakpoints: ['arcane.runelle:4', 'combine'],
        args: ['--input-hex', '09', '--fuel', '10000'],
        maxHits: 2,
      });
      assert.equal(gdb.ok, true, `gdb spell failed:\n${gdb.rawStdout}\n${gdb.rawStderr}`);
      assert.equal(gdb.exitCode, 0);
      assert.equal(gdb.programOutput, wantOut);
      assert.equal(gdb.hits.length, 2);

      // Hit 0: amplify(geis=9) at arcane.runelle:4 called from measure at spell_main.runelle:5
      assert.equal(gdb.hits[0].function, 'amplify');
      assert.equal(gdb.hits[0].basename, 'arcane.runelle');
      assert.equal(gdb.hits[0].line, 4);
      assert.match(gdb.hits[0].argsText, /geis = 9/);
      assert.deepEqual(
        gdb.hits[0].backtrace.slice(0, 4).map(f => f.function),
        ['amplify', 'measure', 'runelle_entry', 'runelle_bytes']
      );
      assert.equal(gdb.hits[0].backtrace[1].basename, 'spell_main.runelle');

      // Hit 1: combine(s_lo=9, s_hi=37) at spell_main.runelle:8
      assert.equal(gdb.hits[1].function, 'combine');
      assert.equal(gdb.hits[1].basename, 'spell_main.runelle');
      assert.equal(gdb.hits[1].line, 8);
      assert.match(gdb.hits[1].argsText, /s_lo = 9/);
      assert.match(gdb.hits[1].argsText, /s_hi = 37/);
    }

    // 5. Contract-clause `geis` MUST fail closed cleanly in module-bytes (never silently bypassed!)
    const contractGeisSrc = [
      'system input Bytes',
      'art checked(v:Int)->Int',
      '  geis lt(0, v)',
      '{',
      '  return add(v, 10)',
      '}',
      'return checked(byte(input(), 0))',
    ].join('\n') + '\n';
    const cgPath = path.join(dir, 'contract_geis.runelle');
    fs.writeFileSync(cgPath, contractGeisSrc);
    assert.throws(
      () => compileLinuxModuleBytesWithDwarf(contractGeisSrc, [], { entryFile: cgPath }),
      e => e?.detail?.code === 'ModuleProfile'
    );
    const cgCli = runNativeCli(['build', cgPath, '--debug', '-o', path.join(dir, 'cg.o')]);
    assert.notEqual(cgCli.status, 0, 'Contract-clause geis must fail closed under tools/runelle-native.js build --debug');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stdlib/json.runelle (31 functions) with --opt base, --opt v3, AND -g C driver DWARF merging', { skip: !IS_LINUX_X64 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-dwarf-json-'));
  try {
    const entryPath = path.join(dir, 'json_entry.runelle');
    fs.writeFileSync(entryPath, STREAMING_JSON_ENTRY);

    // --- Part A: --opt base --debug ---
    const baseObj = path.join(dir, 'json_base.o');
    const baseBin = path.join(dir, 'json_base');
    assert.equal(
      runNativeCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--opt', 'base', '--debug', '-o', baseObj]).status,
      0
    );
    assert.equal(
      runNativeCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--opt', 'base', '--debug', '-o', baseBin]).status,
      0
    );

    const dumpObj = assertReadelfClean(baseObj);
    const dumpBin = assertReadelfClean(baseBin);
    assert.match(dumpObj, /DW_TAG_compile_unit/);
    assert.match(dumpObj, /json\.runelle/);
    assert.match(dumpBin, /step_byte/);
    assert.match(dumpBin, /finish_state/);
    assert.match(dumpBin, /is_ws/);

    const infoBase = inspectDwarfObject(baseBin);
    assert.equal(infoBase.dwarfVersion, 4);
    assert.equal(infoBase.hasNonExecStack, true);
    assert.equal(infoBase.readelf.ok, true);
    assert.equal(infoBase.compileUnits[0].subprograms.length, 32); // runelle_bytes + 31 Runelle frames

    const disBase = execFileSync('objdump', ['-d', '-l', baseBin], { encoding: 'utf8' });
    assert.match(disBase, /stdlib\/json\.runelle:139\b/);
    assert.match(disBase, /stdlib\/json\.runelle:153\b/);
    assert.match(disBase, /json_entry\.runelle:6\b/);

    const sbSym = findElfFuncSymbol(baseBin, 'step_byte');
    const aSb = resolveNativeAddress(baseBin, sbSym.addr + 11);
    assert.equal(aSb.function, 'step_byte');
    assert.equal(aSb.basename, 'json.runelle');
    assert.equal(aSb.line, 139);

    const sampleJson = '{"a":1}';
    const want = profilePure(STREAMING_JSON_ENTRY, {
      sources: [STDLIB_JSON],
      input: Buffer.from(sampleJson, 'utf8'),
      maxFuel: 10000,
      maxTraceEvents: 0,
    });
    const wantStr = `${want.value} (remaining=${want.fuel.remaining})`;

    if (HAS_GDB) {
      const gdbBase = runGdbBatchSummary(baseBin, {
        breakpoints: ['json_entry.runelle:6', 'step_byte'],
        args: ['--input-text', sampleJson, '--fuel', '10000'],
        maxHits: 2,
      });
      assert.equal(gdbBase.ok, true, `gdb json base failed:\n${gdbBase.rawStdout}\n${gdbBase.rawStderr}`);
      assert.equal(gdbBase.exitCode, 0);
      assert.equal(gdbBase.programOutput, wantStr);
      assert.equal(gdbBase.hits.length, 2);
      assert.equal(gdbBase.hits[0].function, 'step');
      assert.equal(gdbBase.hits[0].basename, 'json_entry.runelle');
      assert.equal(gdbBase.hits[0].line, 6);
      assert.equal(gdbBase.hits[1].function, 'step_byte');
      assert.equal(gdbBase.hits[1].basename, 'json.runelle');
      assert.equal(gdbBase.hits[1].line, 139);
      assert.match(gdbBase.hits[1].argsText, /state = 1/);
      assert.match(gdbBase.hits[1].argsText, /b = 123/); // '{' = 123
      assert.deepEqual(
        gdbBase.hits[1].backtrace.slice(0, 4).map(f => f.function),
        ['step_byte', 'step', 'runelle_entry', 'runelle_bytes']
      );
    }

    // --- Part B: Link baseObj with a `-g` GCC C driver to prove real DWARF section relocation/merging ---
    const drvC = path.join(dir, 'driver_g.c');
    const mergedBin = path.join(dir, 'json_merged_g');
    fs.writeFileSync(drvC, `
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct { int64_t r; uint64_t f; } obs;
extern obs runelle_bytes(uint32_t fuel, const uint8_t *frame);
int main(void) {
  uint8_t f[264]; memset(f, 0, sizeof f);
  f[0] = 1; f[4] = 4; memcpy(f + 8, "true", 4);
  obs o = runelle_bytes(10000, f);
  printf("%s (remaining=%llu)\\n", o.r ? "true" : "false", (unsigned long long)o.f);
  return 0;
}
`);
    execFileSync('cc', ['-std=c11', '-g', '-O0', drvC, baseObj, '-Wl,-z,noexecstack,--fatal-warnings', '-o', mergedBin]);
    const dumpMerged = assertReadelfClean(mergedBin);
    assert.match(dumpMerged, /Runelle native x64/);
    assert.match(dumpMerged, /driver_g\.c/);
    assert.match(dumpMerged, /json\.runelle/);
    const mergedInfo = inspectDwarfObject(mergedBin);
    assert.equal(mergedInfo.readelf.ok, true);
    assert(mergedInfo.compileUnits.some(cu => cu.producer === PRODUCER));

    // --- Part C: --opt v3 --debug ---
    const v3Obj = path.join(dir, 'json_v3.o');
    const v3Bin = path.join(dir, 'json_v3');
    assert.equal(
      runNativeCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--opt', 'v3', '--debug', '-o', v3Obj]).status,
      0
    );
    assert.equal(
      runNativeCli(['build', entryPath, '--lib', STDLIB_JSON_PATH, '--opt', 'v3', '--debug', '-o', v3Bin]).status,
      0
    );

    assertReadelfClean(v3Obj);
    assertReadelfClean(v3Bin);
    const disV3 = execFileSync('objdump', ['-d', '-l', v3Bin], { encoding: 'utf8' });
    assert.match(disV3, /stdlib\/json\.runelle:139\b/);
    assert.match(disV3, /json_entry\.runelle:6\b/);

    if (HAS_GDB) {
      const gdbV3 = runGdbBatchSummary(v3Bin, {
        breakpoints: ['json.runelle:139'],
        args: ['--input-text', sampleJson, '--fuel', '10000'],
        maxHits: 1,
      });
      assert.equal(gdbV3.ok, true, `gdb json v3 failed:\n${gdbV3.rawStdout}\n${gdbV3.rawStderr}`);
      assert.equal(gdbV3.exitCode, 0);
      assert.equal(gdbV3.programOutput, wantStr);
      assert.equal(gdbV3.hits.length, 1);
      assert.equal(gdbV3.hits[0].basename, 'json.runelle');
      assert.equal(gdbV3.hits[0].line, 139);

      // Resolve an address from gdbV3 breakpoint directly via addr2line
      assert(gdbV3.breakpointsSet.length === 1);
      const aV3 = resolveNativeAddress(v3Bin, gdbV3.breakpointsSet[0].address);
      assert.equal(aV3.basename, 'json.runelle');
      assert.equal(aV3.line, 139);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('opt-v3 non-inlined frames preserve register-ABI parameter locations and gdb reports fault exit code accurately', { skip: !IS_LINUX_X64 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-dwarf-v3-reg-'));
  try {
    // Program with a non-inlined helper (called twice with inline: false via API) + Bounds fault test
    const src = [
      'program input Bytes',
      'fn mix(a:Int, b:Int)->Int {',
      '  return add(mul(a, 5), b)',
      '}',
      'return add(mix(byte(input(), 0), 3), mix(byte(input(), 1), 4))',
    ].join('\n') + '\n';
    const srcPath = path.join(dir, 'mix.runelle');
    fs.writeFileSync(srcPath, src);

    const compiled = compileLinuxModuleBytesWithDwarf(src, [], {
      opt: 'v3',
      entryFile: srcPath,
      optOpts: { inline: false, inlineEntryFrame: false },
    });
    const objPath = path.join(dir, 'mix_v3.o');
    const binPath = path.join(dir, 'mix_v3');
    fs.writeFileSync(objPath, compiled.object);
    assertReadelfClean(objPath);

    // Link with standalone driver via runelle-native CLI-equivalent driver (using --opt base for bounds test and cc for mix_v3)
    const bBounds = runNativeCli(['build', srcPath, '--debug', '-o', binPath]);
    assert.equal(bBounds.status, 0, bBounds.stderr);

    // Trigger Bounds fault (only 1 input byte instead of 2) under gdb --batch -> exit code 5!
    if (HAS_GDB) {
      const gdbFault = runGdbBatchSummary(binPath, {
        breakpoints: ['mix'],
        args: ['--input-hex', '02', '--fuel', '10000'],
        maxHits: 1,
      });
      assert.equal(gdbFault.gdbStatus, 0);
      assert.equal(gdbFault.exitedNormally, false);
      assert.equal(gdbFault.exitCode, 5); // FAULT_EXIT_CODES.Bounds
      assert.equal(gdbFault.hits.length, 1);
      assert.equal(gdbFault.hits[0].function, 'mix');
      assert.equal(gdbFault.hits[0].basename, 'mix.runelle');
      assert.equal(gdbFault.hits[0].line, 3);
      assert.match(gdbFault.hits[0].argsText, /a = 2/);
      assert.match(gdbFault.hits[0].argsText, /b = 3/);
    }

    // Verify opt-v3 non-inlined mix frame has real DW_TAG_formal_parameter with register location
    const v3Info = inspectDwarfObject(objPath);
    assert.equal(v3Info.readelf.ok, true);
    const mixSp = v3Info.compileUnits[0].subprograms.find(s => s.name === 'mix');
    assert(mixSp, 'Expected mix subprogram in opt-v3 DWARF');
    assert.equal(mixSp.params.length, 2);
    assert.equal(mixSp.params[0].name, 'a');
    assert.equal(mixSp.params[0].hasLocation, true);
    assert.equal(mixSp.params[1].name, 'b');
    assert.equal(mixSp.params[1].hasLocation, true);

    // Link opt-v3 non-inlined object directly and verify gdb reads register-ABI args (esi, edx) live!
    const v3BinPath = path.join(dir, 'mix_v3_reg_bin');
    execFileSync('cc', ['-std=c11', '-O2', '-x', 'c', '-', '-x', 'none', objPath, '-Wl,-z,noexecstack,--fatal-warnings', '-o', v3BinPath], {
      input: `
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct { int64_t r; uint64_t f; } obs;
extern obs runelle_bytes(uint32_t fuel, const uint8_t *frame);
int main(void) {
  uint8_t f[264]; memset(f, 0, sizeof f);
  f[0] = 1; f[4] = 2; f[8] = 7; f[9] = 11;
  obs o = runelle_bytes(10000, f);
  printf("%lld (remaining=%llu)\\n", (long long)o.r, (unsigned long long)o.f);
  return 0;
}
`,
    });
    assertReadelfClean(v3BinPath);
    if (HAS_GDB) {
      const gdbV3Reg = runGdbBatchSummary(v3BinPath, { breakpoints: ['mix'], maxHits: 2 });
      assert.equal(gdbV3Reg.ok, true, `gdb opt-v3 reg failed:\n${gdbV3Reg.rawStdout}\n${gdbV3Reg.rawStderr}`);
      assert.equal(gdbV3Reg.hits.length, 2);
      assert.match(gdbV3Reg.hits[0].argsText, /a = 7/);
      assert.match(gdbV3Reg.hits[0].argsText, /b = 3/);
      assert.match(gdbV3Reg.hits[1].argsText, /a = 11/);
      assert.match(gdbV3Reg.hits[1].argsText, /b = 4/);
      const wantMix = profilePure(src, { input: Uint8Array.of(7, 11), maxFuel: 10000, maxTraceEvents: 0 });
      assert.equal(gdbV3Reg.programOutput, `${wantMix.value} (remaining=${wantMix.fuel.remaining})`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('all 9 stdlib modules compile cleanly with DWARF v4 under --opt base and --opt v3 (--extended) with 0 readelf warnings', { skip: !IS_LINUX_X64 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-dwarf-9stdlib-'));
  try {
    const stdlibDir = path.resolve(__dirname, '../../../stdlib');
    const libNames = [
      'json.runelle', 'csv.runelle', 'utf8.runelle', 'math.runelle',
      'signed.runelle', 'decimal.runelle', 'ascii.runelle', 'bounds.runelle', 'scalar.runelle',
    ];
    const libPaths = libNames.map(n => path.join(stdlibDir, n));
    const libSources = libPaths.map(p => fs.readFileSync(p, 'utf8'));

    const multiEntry = [
      'program input Bytes',
      'import json.init_state',
      'import json.step_byte',
      'import json.finish_state',
      'import csv.csv_init',
      'import csv.csv_step',
      'import csv.csv_finish',
      'import utf8.utf8_init',
      'import utf8.utf8_step',
      'import utf8.utf8_finish',
      'import math.gcd',
      'import math.isqrt',
      'import signed.decimalWidth',
      'import decimal.decodeDigit',
      'fn jsonStep(st:Int, i:Int)->Int { return if lt(st, 0) { st } else { step_byte(st, byte(input(), i)) } }',
      'fn csvStep(st:Int, i:Int)->Int { return if lt(st, 0) { st } else { csv_step(st, byte(input(), i)) } }',
      'fn utf8Step(st:Int, i:Int)->Int { return if lt(st, 0) { st } else { utf8_step(st, byte(input(), i)) } }',
      'return add(',
      '  add(if finish_state(repeat(length(input()), init_state(), jsonStep)) { 1000 } else { 0 },',
      '      if csv_finish(repeat(length(input()), csv_init(), csvStep)) { 2000 } else { 0 }),',
      '  add(if utf8_finish(repeat(length(input()), utf8_init(), utf8Step)) { 4000 } else { 0 },',
      '      add(gcd(add(length(input()), 48), 18), add(isqrt(100), add(decimalWidth(-12), decodeDigit(55)))))',
      ')',
    ].join('\n') + '\n';

    const entPath = path.join(dir, 'multi9.runelle');
    fs.writeFileSync(entPath, multiEntry);

    for (const opt of ['base', 'v3']) {
      const res = compileLinuxModuleBytesWithDwarf(multiEntry, libSources, {
        opt,
        profile: 'extended',
        entryFile: entPath,
        libFiles: libPaths,
      });
      const oPath = path.join(dir, `multi9_${opt}.o`);
      fs.writeFileSync(oPath, res.object);
      const info = inspectDwarfObject(oPath);
      assert.equal(info.dwarfVersion, 4);
      assert.equal(info.hasNonExecStack, true);
      assert.equal(info.readelf.ok, true, `readelf warnings on multi9_${opt}.o: ${info.readelf.stderr}`);
      assert.equal(info.files.length, 10);
      assert(res.lineRows.length > 100);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
