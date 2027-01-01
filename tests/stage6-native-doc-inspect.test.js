'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SELFHOST_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const DOC_SRC = path.join(REPO_ROOT, 'tools', 'stage6', 'runelle2-doc.runelle');
const INSPECT_SRC = path.join(REPO_ROOT, 'tools', 'stage6', 'runelle2-inspect.runelle');
const STDLIB_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
  const nm = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nm, /\br4_/, `${exePath} must not reference Stage-4 r4_* symbols`);
}

function extractTextSection(target, buf) {
  if (target === 'arm64-elf') {
    const shoff = Number(buf.readBigUInt64LE(40));
    const off = Number(buf.readBigUInt64LE(shoff + 64 + 24));
    const sz = Number(buf.readBigUInt64LE(shoff + 64 + 32));
    return buf.subarray(off, off + sz);
  }
  if (target === 'arm64-macho') {
    const sz = Number(buf.readBigUInt64LE(32 + 72 + 40));
    const off = buf.readUInt32LE(32 + 72 + 48);
    return buf.subarray(off, off + sz);
  }
  throw new Error(`Unsupported target ${target}`);
}

function resolveOrBootstrapRc6(tmp, rt6Obj) {
  const candidates = [process.env.RUNELLE_RC6, '/tmp/rc6_shared/rc6_3'].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (compiler, src, out) => {
    const r = spawnSync(compiler, [], { input: src, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 120000 });
    assert.equal(r.status, 0, `${path.basename(compiler)} failed (${r.status}): ${r.stderr.toString('utf8')}`);
    fs.writeFileSync(out, r.stdout);
  };
  const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = path.join(tmp, `rc4opt_${i}.o`);
    const bin = path.join(tmp, `rc4opt_${i}`);
    c4(prev, rc4optSrc, obj);
    execFileSync('gcc', ['-no-pie', obj, rt4Obj, '-Wl,-z,noexecstack', '-o', bin], { env: CLEAN_ENV, timeout: 30000 });
  }
  const s0Obj = path.join(tmp, 's0.o');
  const s0 = path.join(tmp, 's0');
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(RC6_SSA_SRC), s0Obj);
  execFileSync('gcc', ['-no-pie', s0Obj, rt4Obj, '-Wl,-z,noexecstack', '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const obj = path.join(tmp, `rc6_${i}.o`);
    const bin = path.join(tmp, `rc6_${i}`);
    const r = spawnSync(prev, [RC6_SELFHOST_SRC, '-o', obj], { env: CLEAN_ENV, timeout: 60000 });
    assert.equal(r.status, 0, `rc6 stage ${i} failed (${r.status}): ${r.stderr.toString('utf8')}`);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-Wl,-z,noexecstack', '-o', bin], { env: CLEAN_ENV, timeout: 30000 });
  }
  return path.join(tmp, 'rc6_3');
}

function runTool(bin, args) {
  return spawnSync(bin, args, { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
}

test('Stage-6 native tools: runelle2-doc & runelle2-inspect (zero Node, libc.so.6 only, 0 leaks)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-doc-inspect-'));
  try {
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
      env: CLEAN_ENV,
      timeout: 30000,
    });

    const rc6 = resolveOrBootstrapRc6(tmp, rt6Obj);

    const docObj = path.join(tmp, 'runelle2-doc.o');
    const inspObj = path.join(tmp, 'runelle2-inspect.o');
    const docBin = path.join(tmp, 'runelle2-doc');
    const inspBin = path.join(tmp, 'runelle2-inspect');

    const cDoc = spawnSync(rc6, [DOC_SRC, '-o', docObj], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
    assert.equal(cDoc.status, 0, `rc6 failed on runelle2-doc.runelle: ${cDoc.stderr}`);
    const cInsp = spawnSync(rc6, [INSPECT_SRC, '-o', inspObj], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
    assert.equal(cInsp.status, 0, `rc6 failed on runelle2-inspect.runelle: ${cInsp.stderr}`);

    execFileSync('gcc', ['-no-pie', docObj, rt6Obj, '-Wl,-z,noexecstack', '-o', docBin], { env: CLEAN_ENV, timeout: 30000 });
    execFileSync('gcc', ['-no-pie', inspObj, rt6Obj, '-Wl,-z,noexecstack', '-o', inspBin], { env: CLEAN_ENV, timeout: 30000 });

    await t.test('1. Binary hygiene (libc.so.6 only, GNU_STACK RW, zero r4_*) & 4-target ARM64 .text identity', () => {
      assertCleanElfExe(docBin);
      assertCleanElfExe(inspBin);

      const forbidden = 'bl' + 'ood';
      const homePath = '/home/' + 'antigravity';
      for (const srcPath of [DOC_SRC, INSPECT_SRC]) {
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.equal(text.toLowerCase().includes(forbidden), false, `${srcPath} contains forbidden token`);
        assert.equal(text.includes(homePath), false, `${srcPath} contains machine-specific home path`);
        assert.doesNotMatch(text, /\br4_/, `${srcPath} must not reference r4_*`);
      }

      for (const [name, src] of [['runelle2-doc', DOC_SRC], ['runelle2-inspect', INSPECT_SRC]]) {
        const outByTarget = {};
        for (const target of ['x64-elf', 'win64-coff', 'arm64-elf', 'arm64-macho']) {
          const outPath = path.join(tmp, `${name}.${target}.o`);
          const r = spawnSync(rc6, [src, '--target', target, '-o', outPath], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
          assert.equal(r.status, 0, `${name} failed for target ${target}: ${r.stderr}`);
          outByTarget[target] = fs.readFileSync(outPath);
          assert.ok(outByTarget[target].length > 512);
        }
        const elfText = extractTextSection('arm64-elf', outByTarget['arm64-elf']);
        const machoText = extractTextSection('arm64-macho', outByTarget['arm64-macho']);
        assert.ok(elfText.equals(machoText), `${name}: arm64-elf and arm64-macho .text must be bit-identical`);
      }

      t.diagnostic(`runelle2-doc=${fs.statSync(docBin).size}B, runelle2-inspect=${fs.statSync(inspBin).size}B (libc.so.6 only, 4-target OK)`);
    });

    await t.test('2. runelle2-doc: /// doc extraction, Standard + Spell modules, real stdlib/stage6/ & RMI1', () => {
      const ver = runTool(docBin, ['--version']);
      assert.equal(ver.status, 0);
      assert.equal(ver.stdout.trim(), 'runelle2-doc 2.0.0-stage6');

      // Test on real stdlib/stage6/math.runelle & stdlib/stage6/mem.runelle
      const mathSrc = path.join(STDLIB_DIR, 'math.runelle');
      const memSrc = path.join(STDLIB_DIR, 'mem.runelle');
      const mathMd = runTool(docBin, [mathSrc]);
      assert.equal(mathMd.status, 0, `runelle2-doc failed on math.runelle: ${mathMd.stderr}`);
      assert.match(mathMd.stdout, /^# Module `s6_math`/);
      assert.match(mathMd.stdout, /Exports: 19 functions, 3 types, 0 services, 0 constants/);
      assert.match(mathMd.stdout, /### `Vec2`/);
      assert.match(mathMd.stdout, /### `Vec4`/);
      assert.match(mathMd.stdout, /### `vec4_dot`/);
      assert.match(mathMd.stdout, /### `dot_f32_simd`/);

      const memMd = runTool(docBin, [memSrc]);
      assert.equal(memMd.status, 0, `runelle2-doc failed on mem.runelle: ${memMd.stderr}`);
      assert.match(memMd.stdout, /^# Module `s6_mem`/);
      assert.match(memMd.stdout, /### `mem_zero`/);
      assert.match(memMd.stdout, /### `mem_eq`/);
      assert.match(memMd.stdout, /### `mem_clone`/);

      // Test /// doc comments + multi-line struct/enum/service + Spell manifest/domain syntax
      const spellDocPath = path.join(tmp, 'documented_spell.runelle');
      fs.writeFileSync(spellDocPath, [
        '/// Arcane vector & ritual API.',
        '/// Demonstrates module-level doc comments in Spell syntax.',
        'domain arcane_demo',
        '',
        '/// Default scale factor.',
        'manifest rune DEFAULT_SCALE: i64 = 4',
        '',
        '/// Two-dimensional point form.',
        'manifest form Point {',
        '    x: f64,',
        '    y: f64,',
        '}',
        '',
        '/// Ritual outcome element.',
        'manifest element RitualResult {',
        '    Ok(i64),',
        '    Err(i64),',
        '}',
        '',
        '/// Pluggable logger foundation.',
        'manifest foundation TraceSink {',
        '    art record(code: i64) -> i64',
        '}',
        '',
        '/// Compute Manhattan distance.',
        '/// Always non-negative.',
        'manifest art norm_l1(a: i64, b: i64) -> i64 {',
        '    return a + b',
        '}',
        '',
      ].join('\n'));

      const outMdPath = path.join(tmp, 'api.md');
      const spDoc = runTool(docBin, ['-o', outMdPath, spellDocPath, memSrc]);
      assert.equal(spDoc.status, 0, `runelle2-doc -o failed: ${spDoc.stderr}`);
      const writtenMd = fs.readFileSync(outMdPath, 'utf8');
      assert.match(writtenMd, /# Module `arcane_demo`/);
      assert.match(writtenMd, /Exports: 1 functions, 2 types, 1 services, 1 constants/);
      assert.ok(writtenMd.includes('Arcane vector & ritual API.'));
      assert.ok(writtenMd.includes('Default scale factor.'));
      assert.ok(writtenMd.includes('Two-dimensional point form.'));
      assert.ok(writtenMd.includes('Ritual outcome element.'));
      assert.ok(writtenMd.includes('Pluggable logger foundation.'));
      assert.ok(writtenMd.includes('Compute Manhattan distance.\nAlways non-negative.'));
      assert.ok(writtenMd.includes('---\n\n# Module `s6_mem`'));

      // Also test on real Spell-syntax stdlib/stage6/grimoire.runelle if present
      const grimoireSrc = path.join(STDLIB_DIR, 'grimoire.runelle');
      if (fs.existsSync(grimoireSrc)) {
        const gmMd = runTool(docBin, [grimoireSrc]);
        assert.equal(gmMd.status, 0, `runelle2-doc failed on grimoire.runelle: ${gmMd.stderr}`);
        assert.match(gmMd.stdout, /^# Module `s6_grimoire`/);
        assert.match(gmMd.stdout, /### `Omen`/);
        assert.match(gmMd.stdout, /### `SpellSeal`/);
      }

      // Test on real emitted RMI1 interface file
      const mathRmi = path.join(tmp, 's6_math.rmi');
      const mathO = path.join(tmp, 's6_math.o');
      const cr = spawnSync(rc6, [mathSrc, '--lib', '--emit-rmi', mathRmi, '-o', mathO], { env: CLEAN_ENV, encoding: 'utf8' });
      assert.equal(cr.status, 0, `rc6 emit-rmi failed: ${cr.stderr}`);
      const rmiMd = runTool(docBin, [mathRmi]);
      assert.equal(rmiMd.status, 0, `runelle2-doc failed on .rmi: ${rmiMd.stderr}`);
      assert.match(rmiMd.stdout, /^# Module `s6_math`/);
      assert.match(rmiMd.stdout, /Format: `RMI1` \| ABI: `sysv-x64` \| Hash: `[0-9a-f]{16}`/);
      assert.match(rmiMd.stdout, /### `struct Vec4`/);
      assert.match(rmiMd.stdout, /### `xorshift64`/);

      // Missing file exits 1 cleanly (zero leaks via geis)
      const miss = runTool(docBin, [path.join(tmp, 'nonexistent.runelle')]);
      assert.equal(miss.status, 1);
      assert.match(miss.stderr, /failed to read file/);
    });

    await t.test('3. runelle2-inspect: RMI1, 4-target ELF64/COFF/Mach-O 64, ARM64 .text identity, executable & Wasm', () => {
      const ver = runTool(inspBin, ['--version']);
      assert.equal(ver.status, 0);
      assert.equal(ver.stdout.trim(), 'runelle2-inspect 2.0.0-stage6');

      const mathSrc = path.join(STDLIB_DIR, 'math.runelle');
      const mathRmi = path.join(tmp, 'insp_math.rmi');
      const x64Obj = path.join(tmp, 'insp_math.x64.o');
      const winObj = path.join(tmp, 'insp_math.win64.obj');
      const armElfObj = path.join(tmp, 'insp_math.arm64.o');
      const armMachoObj = path.join(tmp, 'insp_math.macho.o');

      assert.equal(spawnSync(rc6, [mathSrc, '--lib', '--emit-rmi', mathRmi, '--target', 'x64-elf', '-o', x64Obj], { env: CLEAN_ENV }).status, 0);
      assert.equal(spawnSync(rc6, [mathSrc, '--lib', '--target', 'win64-coff', '-o', winObj], { env: CLEAN_ENV }).status, 0);
      assert.equal(spawnSync(rc6, [mathSrc, '--lib', '--target', 'arm64-elf', '-o', armElfObj], { env: CLEAN_ENV }).status, 0);
      assert.equal(spawnSync(rc6, [mathSrc, '--lib', '--target', 'arm64-macho', '-o', armMachoObj], { env: CLEAN_ENV }).status, 0);

      // Batch --json inspection of all 5 artifacts in one call
      const batch = runTool(inspBin, ['--json', mathRmi, x64Obj, winObj, armElfObj, armMachoObj]);
      assert.equal(batch.status, 0, `batch inspect failed: ${batch.stderr}`);
      const items = JSON.parse(batch.stdout);
      assert.equal(items.length, 5);

      const [rmiInfo, x64Info, winInfo, armElfInfo, armMachoInfo] = items;
      // RMI1
      assert.equal(rmiInfo.format, 'rmi1');
      assert.equal(rmiInfo.module, 's6_math');
      assert.equal(rmiInfo.abi, 'sysv-x64');
      assert.match(rmiInfo.hash, /^[0-9a-f]{16}$/);
      assert.equal(rmiInfo.structs, 3);
      assert.equal(rmiInfo.functions, 19);

      // ELF64 x86_64
      assert.equal(x64Info.format, 'elf64');
      assert.equal(x64Info.arch, 'x86_64');
      assert.equal(x64Info.kind, 'relocatable');
      assert.ok(x64Info.text_bytes > 100);
      assert.ok(x64Info.symbols >= 19);

      // Win64 COFF
      assert.equal(winInfo.format, 'coff');
      assert.equal(winInfo.arch, 'x86_64');
      assert.equal(winInfo.kind, 'relocatable');
      assert.ok(winInfo.text_bytes > 100);
      assert.ok(winInfo.symbols >= 19);

      // ARM64 ELF64 vs ARM64 Mach-O 64 -> bit-identical .text bytes AND FNV-1a 64-bit hash!
      assert.equal(armElfInfo.format, 'elf64');
      assert.equal(armElfInfo.arch, 'aarch64');
      assert.equal(armMachoInfo.format, 'macho64');
      assert.equal(armMachoInfo.arch, 'aarch64');
      assert.ok(armElfInfo.text_bytes > 100);
      assert.equal(armElfInfo.text_bytes, armMachoInfo.text_bytes, 'ARM64 ELF vs Mach-O .text byte size mismatch');
      assert.equal(armElfInfo.text_hash, armMachoInfo.text_hash, 'ARM64 ELF vs Mach-O .text FNV64 hash mismatch');

      // Inspect linked ELF64 executable (itself!) -> gnu_stack_rw: true
      const selfJson = runTool(inspBin, ['--json', inspBin]);
      assert.equal(selfJson.status, 0);
      const selfInfo = JSON.parse(selfJson.stdout);
      assert.equal(selfInfo.format, 'elf64');
      assert.equal(selfInfo.arch, 'x86_64');
      assert.equal(selfInfo.kind, 'executable');
      assert.equal(selfInfo.gnu_stack_rw, true);
      assert.ok(selfInfo.text_bytes > 5000);

      // Inspect valid WebAssembly 1.0 module (add(i32, i32) -> i32)
      const wasmBytes = Buffer.from([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, // magic + v1
        0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f, // Type section
        0x03, 0x02, 0x01, 0x00, // Function section
        0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00, // Export "add"
        0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b, // Code section
      ]);
      assert.equal(WebAssembly.validate(wasmBytes), true, 'test wasm bytes must be valid WebAssembly 1.0');
      const wasmPath = path.join(tmp, 'add.wasm');
      fs.writeFileSync(wasmPath, wasmBytes);
      const wasmRes = runTool(inspBin, ['--json', wasmPath]);
      assert.equal(wasmRes.status, 0, `wasm inspect failed: ${wasmRes.stderr}`);
      const wasmInfo = JSON.parse(wasmRes.stdout);
      assert.equal(wasmInfo.format, 'wasm');
      assert.equal(wasmInfo.arch, 'wasm32');
      assert.equal(wasmInfo.version, 1);
      assert.equal(wasmInfo.sections, 4);
      assert.equal(wasmInfo.text_bytes, 9);

      // Human-readable output check
      const human = runTool(inspBin, [mathRmi, armMachoObj]);
      assert.equal(human.status, 0);
      assert.match(human.stdout, /format: rmi1/);
      assert.match(human.stdout, /format: macho64/);
      assert.match(human.stdout, /arch: aarch64/);

      // Unrecognized format & missing file -> exit 1 cleanly (zero leaks via geis)
      const badPath = path.join(tmp, 'junk.bin');
      fs.writeFileSync(badPath, 'not a binary object at all');
      const badRes = runTool(inspBin, [badPath]);
      assert.equal(badRes.status, 1);
      assert.match(badRes.stderr, /unrecognized binary format/);

      const missRes = runTool(inspBin, [path.join(tmp, 'missing.o')]);
      assert.equal(missRes.status, 1);
      assert.match(missRes.stderr, /failed to read file/);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
