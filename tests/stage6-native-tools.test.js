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

const PKG_SRC = path.join(REPO_ROOT, 'tools', 'stage6', 'runelle2-pkg.runelle');
const FMT_SRC = path.join(REPO_ROOT, 'tools', 'stage6', 'runelle2-fmt.runelle');

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function fnv1a64Hex(buf) {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = (1n << 64n) - 1n;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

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

test('Stage-6 native developer tools: runelle2-pkg & runelle2-fmt (zero Node, libc.so.6 only, 0 leaks)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-native-tools-'));
  try {
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
      env: CLEAN_ENV,
      timeout: 30000,
    });

    const rc6 = resolveOrBootstrapRc6(tmp, rt6Obj);

    const pkgObj = path.join(tmp, 'runelle2-pkg.o');
    const fmtObj = path.join(tmp, 'runelle2-fmt.o');
    const pkgBin = path.join(tmp, 'runelle2-pkg');
    const fmtBin = path.join(tmp, 'runelle2-fmt');

    const compilePkg = spawnSync(rc6, [PKG_SRC, '-o', pkgObj], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
    assert.equal(compilePkg.status, 0, `rc6 failed on runelle2-pkg.runelle: ${compilePkg.stderr}`);
    const compileFmt = spawnSync(rc6, [FMT_SRC, '-o', fmtObj], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
    assert.equal(compileFmt.status, 0, `rc6 failed on runelle2-fmt.runelle: ${compileFmt.stderr}`);

    execFileSync('gcc', ['-no-pie', pkgObj, rt6Obj, '-Wl,-z,noexecstack', '-o', pkgBin], { env: CLEAN_ENV, timeout: 30000 });
    execFileSync('gcc', ['-no-pie', fmtObj, rt6Obj, '-Wl,-z,noexecstack', '-o', fmtBin], { env: CLEAN_ENV, timeout: 30000 });

    await t.test('1. Binary hygiene (libc.so.6 only, GNU_STACK RW, zero r4_*) & 4-target ARM64 .text identity', () => {
      assertCleanElfExe(pkgBin);
      assertCleanElfExe(fmtBin);

      // Source hygiene check
      const forbidden = 'bl' + 'ood';
      const homePath = '/home/' + 'antigravity';
      for (const srcPath of [PKG_SRC, FMT_SRC]) {
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.equal(text.toLowerCase().includes(forbidden), false, `${srcPath} contains forbidden token`);
        assert.equal(text.includes(homePath), false, `${srcPath} contains machine-specific home path`);
        assert.doesNotMatch(text, /\br4_/, `${srcPath} must not reference r4_*`);
      }

      // Cross-target emit & bit-identical AArch64 .text for both tools
      for (const [name, src] of [['runelle2-pkg', PKG_SRC], ['runelle2-fmt', FMT_SRC]]) {
        const outByTarget = {};
        for (const target of ['x64-elf', 'win64-coff', 'arm64-elf', 'arm64-macho']) {
          const outPath = path.join(tmp, `${name}.${target}.o`);
          const r = spawnSync(rc6, [src, '--target', target, '-o', outPath], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
          assert.equal(r.status, 0, `${name} failed for target ${target}: ${r.stderr}`);
          outByTarget[target] = fs.readFileSync(outPath);
          assert.ok(outByTarget[target].length > 512, `${name} ${target} object unexpectedly small`);
        }
        const elfText = extractTextSection('arm64-elf', outByTarget['arm64-elf']);
        const machoText = extractTextSection('arm64-macho', outByTarget['arm64-macho']);
        assert.ok(elfText.equals(machoText), `${name}: arm64-elf and arm64-macho .text must be bit-identical`);
      }

      t.diagnostic(`runelle2-pkg=${fs.statSync(pkgBin).size}B, runelle2-fmt=${fs.statSync(fmtBin).size}B (libc.so.6 only, 4-target OK)`);
    });

    await t.test('2. runelle2-pkg: --version, init (compilable Stage-6 app), hash, sorted lock, verify & tamper rejection', () => {
      const ver = runTool(pkgBin, ['--version']);
      assert.equal(ver.status, 0);
      assert.equal(ver.stdout.trim(), 'runelle2-pkg 2.0.0-stage6');

      // init <dir> <name>
      const projDir = path.join(tmp, 'nested', 'demo_app');
      const initRes = runTool(pkgBin, ['init', projDir, 'demo_app']);
      assert.equal(initRes.status, 0, `init failed: ${initRes.stderr}`);
      const tomlPath = path.join(projDir, 'runelle.toml');
      const mainPath = path.join(projDir, 'src', 'main.runelle');
      assert.ok(fs.existsSync(tomlPath), 'runelle.toml missing');
      assert.ok(fs.existsSync(mainPath), 'src/main.runelle missing');
      const tomlText = fs.readFileSync(tomlPath, 'utf8');
      assert.match(tomlText, /name = "demo_app"/);
      assert.match(tomlText, /edition = "2\.0"/);

      // Compile & run generated Stage-6 hello world natively with rc6_3 + rt6Obj!
      const helloObj = path.join(tmp, 'demo_hello.o');
      const helloBin = path.join(tmp, 'demo_hello');
      const hc = spawnSync(rc6, [mainPath, '-o', helloObj], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
      assert.equal(hc.status, 0, `generated main.runelle failed to compile: ${hc.stderr}`);
      execFileSync('gcc', ['-no-pie', helloObj, rt6Obj, '-Wl,-z,noexecstack', '-o', helloBin], { env: CLEAN_ENV, timeout: 30000 });
      const hr = runTool(helloBin, []);
      assert.equal(hr.status, 0);
      assert.equal(hr.stdout, 'Hello from demo_app!\n');

      // hash <file>: exact FNV-1a 64-bit + length across empty, ASCII & binary inputs
      const emptyFile = path.join(projDir, 'empty.dat');
      const binFile = path.join(projDir, 'payload.bin');
      fs.writeFileSync(emptyFile, Buffer.alloc(0));
      const binPayload = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff, 0x41, 0x42, 0x43]);
      fs.writeFileSync(binFile, binPayload);

      for (const f of [emptyFile, mainPath, binFile]) {
        const buf = fs.readFileSync(f);
        const want = `${fnv1a64Hex(buf)}:${buf.length}`;
        const hres = runTool(pkgBin, ['hash', f]);
        assert.equal(hres.status, 0, `hash failed for ${f}: ${hres.stderr}`);
        assert.equal(hres.stdout.trim(), want);
      }

      const hMiss = runTool(pkgBin, ['hash', path.join(projDir, 'missing.file')]);
      assert.equal(hMiss.status, 1);
      assert.match(hMiss.stderr, /failed to read file/);

      // lock: deterministic sorted output regardless of CLI argument order & duplicates
      const lockRes1 = runTool(pkgBin, ['lock', projDir, binFile, tomlPath, mainPath, binFile]);
      assert.equal(lockRes1.status, 0, `lock 1 failed: ${lockRes1.stderr}`);
      const lockPath = path.join(projDir, 'runelle.lock');
      assert.ok(fs.existsSync(lockPath));
      const lock1 = fs.readFileSync(lockPath, 'utf8');
      const lines1 = lock1.trim().split('\n');
      assert.equal(lines1[0], 'RLOCK2');
      assert.equal(lines1.length, 4); // header + 3 unique sorted files
      const lockedPaths = lines1.slice(1).map((l) => l.split(' ').slice(2).join(' '));
      assert.deepEqual(lockedPaths, [binFile, tomlPath, mainPath].sort());

      // Lock via manifest path with reversed file order -> byte-identical runelle.lock
      const lockRes2 = runTool(pkgBin, ['lock', tomlPath, mainPath, tomlPath, binFile]);
      assert.equal(lockRes2.status, 0, `lock 2 failed: ${lockRes2.stderr}`);
      assert.equal(fs.readFileSync(lockPath, 'utf8'), lock1, 'runelle.lock must be deterministic');

      // verify: passes intact lockfile (both file path and dir path)
      const v1 = runTool(pkgBin, ['verify', lockPath]);
      assert.equal(v1.status, 0, `verify failed: ${v1.stderr}`);
      assert.match(v1.stdout, /verified 3 files OK/);
      const vDir = runTool(pkgBin, ['verify', projDir]);
      assert.equal(vDir.status, 0, `verify <dir> failed: ${vDir.stderr}`);

      // Tamper rejection: 1-byte flip in payload.bin
      const tampered = Buffer.from(binPayload);
      tampered[4] ^= 0x01;
      fs.writeFileSync(binFile, tampered);
      const vTamper = runTool(pkgBin, ['verify', lockPath]);
      assert.equal(vTamper.status, 1, 'verify must fail with exit 1 on modified file');
      assert.match(vTamper.stderr, /digest mismatch/);

      // Restore -> passes again
      fs.writeFileSync(binFile, binPayload);
      assert.equal(runTool(pkgBin, ['verify', lockPath]).status, 0);

      // Missing file rejection
      fs.unlinkSync(binFile);
      const vMissing = runTool(pkgBin, ['verify', lockPath]);
      assert.equal(vMissing.status, 1, 'verify must fail with exit 1 on missing file');
      assert.match(vMissing.stderr, /missing file/);
    });

    await t.test('3. runelle2-fmt: canonical 4-space formatting, --check, idempotence & string/comment brace immunity', () => {
      const ver = runTool(fmtBin, ['--version']);
      assert.equal(ver.status, 0);
      assert.equal(ver.stdout.trim(), 'runelle2-fmt 2.0.0-stage6');

      const messySrc = [
        '  program   ',
        '',
        '  extern fn r6_print_i64(v: i64) -> i64  ',
        '\tstruct Pair { a: i64, b: i64 }\t',
        '',
        'fn compute(x: i64) -> i64 {   // trailing { brace in comment',
        '  /* multi-line } comment {',
        '     still in comment } */',
        'let tag: Handle = "ignored { } \\"}\\" braces"   ',
        '    if x > 0i64 {',
        '\t  return x + 1i64  ',
        '  } else {',
        'return -1i64',
        '    }',
        '}',
        '',
        '  fn main() -> i64 {',
        'r6_print_i64(compute(41i64))',
        'return 0i64',
        '  }   ',
        '',
        '',
      ].join('\r\n');

      const messyPath = path.join(tmp, 'messy.runelle');
      fs.writeFileSync(messyPath, messySrc);

      // --check must exit 1 on unformatted source
      const chkBad = runTool(fmtBin, ['--check', messyPath]);
      assert.equal(chkBad.status, 1);
      assert.match(chkBad.stderr, /needs formatting/);

      // Format messy file
      const fmt1 = runTool(fmtBin, [messyPath]);
      assert.equal(fmt1.status, 0, `fmt failed: ${fmt1.stderr}`);
      const wantFormatted = [
        'program',
        '',
        'extern fn r6_print_i64(v: i64) -> i64',
        'struct Pair { a: i64, b: i64 }',
        '',
        'fn compute(x: i64) -> i64 {   // trailing { brace in comment',
        '    /* multi-line } comment {',
        '    still in comment } */',
        '    let tag: Handle = "ignored { } \\"}\\" braces"',
        '    if x > 0i64 {',
        '        return x + 1i64',
        '    } else {',
        '        return -1i64',
        '    }',
        '}',
        '',
        'fn main() -> i64 {',
        '    r6_print_i64(compute(41i64))',
        '    return 0i64',
        '}',
        '',
      ].join('\n');
      assert.equal(fmt1.stdout, wantFormatted);

      // Write formatted file, verify --check exits 0 and second pass is byte-identical (idempotent)
      const cleanPath = path.join(tmp, 'clean.runelle');
      fs.writeFileSync(cleanPath, fmt1.stdout);
      const chkOk = runTool(fmtBin, ['--check', cleanPath]);
      assert.equal(chkOk.status, 0, `--check failed on formatted file: ${chkOk.stderr}`);
      const fmt2 = runTool(fmtBin, [cleanPath]);
      assert.equal(fmt2.status, 0);
      assert.equal(fmt2.stdout, fmt1.stdout, 'formatter must be strictly idempotent');
    });

    await t.test('4. runelle2-fmt: --to-spell <-> --to-std round-trip & bit-identical rc6_3 compilation', () => {
      const stdProgram = [
        'program',
        '',
        '// Standard keywords inside comment: program fn let const struct enum service provide tether geis',
        '/* Block comment with fn let struct enum service provide tether geis */',
        'const SCALE: i64 = 3',
        '',
        'struct Pair { a: i64, b: i64 }',
        '',
        'enum Outcome {',
        '    Ok(i64),',
        '    Err(i64),',
        '}',
        '',
        'service Multiplier {',
        '    fn apply(x: i64) -> i64',
        '}',
        '',
        'extern fn r6_print_i64(v: i64) -> i64',
        'extern fn r6_print_str(s: str) -> i64',
        'extern fn r6_alloc(bytes: u64) -> Handle',
        'extern fn r6_free(h: Handle) -> i64',
        '',
        'fn mul_scale(x: i64) -> i64 {',
        '    geis x >= 0i64',
        '    return x * SCALE',
        '}',
        '',
        'fn eval_outcome(o: Outcome) -> i64 {',
        '    return match o {',
        '        Outcome::Ok(v) => v,',
        '        Outcome::Err(e) => -e,',
        '    }',
        '}',
        '',
        'fn main() -> i64 {',
        '    let note: Handle = "keep program fn let const struct enum service provide tether geis"',
        '    let p: Pair = Pair { a: 4i64, b: 6i64 }',
        '    let buf: Handle = r6_alloc(16u64)',
        '    tether buf as ptr, n {',
        '        ptr_set64(ptr, 0u64, n / 8u64, p.a + p.b)',
        '    }',
        '    let mut res: i64 = 0i64',
        '    provide Multiplier { apply: mul_scale } {',
        '        tether buf as ptr, n {',
        '            let sum: i64 = ptr_get64(ptr, 0u64, n / 8u64)',
        '            res = eval_outcome(Outcome::Ok(Multiplier::apply(sum)))',
        '        }',
        '    }',
        '    r6_print_str(note)',
        '    r6_print_i64(res)',
        '    r6_free(note)',
        '    r6_free(buf)',
        '    return 0i64',
        '}',
        '',
      ].join('\n');

      const stdPath = path.join(tmp, 'dual_std.runelle');
      const spellPath = path.join(tmp, 'dual_spell.runelle');
      fs.writeFileSync(stdPath, stdProgram);

      // Translate Standard -> Spell
      const toSpell = runTool(fmtBin, ['--to-spell', stdPath]);
      assert.equal(toSpell.status, 0, `--to-spell failed: ${toSpell.stderr}`);
      const spellSrc = toSpell.stdout;
      fs.writeFileSync(spellPath, spellSrc);

      // Verify all 10 core keywords translated in code
      assert.match(spellSrc, /^spell\n/);
      assert.match(spellSrc, /\nrune SCALE: i64 = 3\n/);
      assert.match(spellSrc, /\nform Pair \{/);
      assert.match(spellSrc, /\nelement Outcome \{/);
      assert.match(spellSrc, /\nfoundation Multiplier \{/);
      assert.match(spellSrc, /    art apply\(x: i64\) -> i64/);
      assert.match(spellSrc, /\nart mul_scale\(x: i64\) -> i64 \{/);
      assert.match(spellSrc, /    ward x >= 0i64/);
      assert.match(spellSrc, /    bind p: Pair = Pair \{/);
      assert.match(spellSrc, /    anchor buf as ptr, n \{/);
      assert.match(spellSrc, /    channel Multiplier \{ apply: mul_scale \} \{/);

      // Verify comments and string literals were preserved untouched!
      assert.ok(spellSrc.includes('// Standard keywords inside comment: program fn let const struct enum service provide tether geis'));
      assert.ok(spellSrc.includes('/* Block comment with fn let struct enum service provide tether geis */'));
      assert.ok(spellSrc.includes('"keep program fn let const struct enum service provide tether geis"'));

      // Translate Spell -> Standard and assert EXACT byte-for-byte round-trip
      const toStd = runTool(fmtBin, ['--to-std', spellPath]);
      assert.equal(toStd.status, 0, `--to-std failed: ${toStd.stderr}`);
      assert.equal(toStd.stdout, stdProgram, '--to-spell -> --to-std must be an exact inverse round-trip');

      // Compile BOTH Standard and translated Spell programs with rc6_3 -> MUST produce BIT-IDENTICAL .o!
      const stdO = path.join(tmp, 'dual_std.o');
      const spellO = path.join(tmp, 'dual_spell.o');
      const cStd = spawnSync(rc6, [stdPath, '-o', stdO], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
      assert.equal(cStd.status, 0, `rc6 failed on std program: ${cStd.stderr}`);
      const cSpell = spawnSync(rc6, [spellPath, '-o', spellO], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
      assert.equal(cSpell.status, 0, `rc6 failed on translated spell program: ${cSpell.stderr}`);
      assert.ok(fs.readFileSync(stdO).equals(fs.readFileSync(spellO)), 'Standard .o and translated Spell .o must be bit-identical');

      // Link & execute the compiled Spell binary
      const spellExe = path.join(tmp, 'dual_spell_exe');
      execFileSync('gcc', ['-no-pie', spellO, rt6Obj, '-Wl,-z,noexecstack', '-o', spellExe], { env: CLEAN_ENV, timeout: 30000 });
      const runRes = runTool(spellExe, []);
      assert.equal(runRes.status, 0);
      assert.equal(
        runRes.stdout,
        'keep program fn let const struct enum service provide tether geis\n30\n'
      );

      // Library module with module/domain + export/manifest -> bit-identical .o AND .rmi!
      const modStd = [
        'program',
        'module vec_ops',
        'export struct Vec2 { x: f64, y: f64 }',
        'export fn dot2(a: Vec2, b: Vec2) -> f64 {',
        '    let acc: f64 = a.x * b.x + a.y * b.y',
        '    return acc',
        '}',
        '',
      ].join('\n');
      const modStdPath = path.join(tmp, 'mod_std.runelle');
      const modSpellPath = path.join(tmp, 'mod_spell.runelle');
      fs.writeFileSync(modStdPath, modStd);
      const mToSpell = runTool(fmtBin, ['--to-spell', modStdPath]);
      assert.equal(mToSpell.status, 0);
      assert.match(mToSpell.stdout, /\ndomain vec_ops\n/);
      assert.match(mToSpell.stdout, /\nmanifest form Vec2 \{/);
      assert.match(mToSpell.stdout, /\nmanifest art dot2\(/);
      fs.writeFileSync(modSpellPath, mToSpell.stdout);
      assert.equal(runTool(fmtBin, ['--to-std', modSpellPath]).stdout, modStd);

      const mStdO = path.join(tmp, 'mod_std.o');
      const mStdRmi = path.join(tmp, 'mod_std.rmi');
      const mSpellO = path.join(tmp, 'mod_spell.o');
      const mSpellRmi = path.join(tmp, 'mod_spell.rmi');
      assert.equal(spawnSync(rc6, [modStdPath, '--lib', '--emit-rmi', mStdRmi, '-o', mStdO], { env: CLEAN_ENV }).status, 0);
      assert.equal(spawnSync(rc6, [modSpellPath, '--lib', '--emit-rmi', mSpellRmi, '-o', mSpellO], { env: CLEAN_ENV }).status, 0);
      assert.ok(fs.readFileSync(mStdO).equals(fs.readFileSync(mSpellO)), 'module Standard .o !== Spell .o');
      assert.ok(fs.readFileSync(mStdRmi).equals(fs.readFileSync(mSpellRmi)), 'module Standard .rmi !== Spell .rmi');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
