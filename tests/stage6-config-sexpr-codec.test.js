'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';

function runRc6(compiler, args) {
  return spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
}

function mustRunRc6(compiler, args) {
  const res = runRc6(compiler, args);
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString('utf8') : ''}`
  );
  return res;
}

function acquireCompiler(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6_OBJ)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6_OBJ };
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Src = path.join(STAGE4_DIR, 'runtime-stage4.c');
  const rc4OptSrc = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
  const rt6Src = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
  const rc6SsaSrc = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
  const rc6SelfSrc = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', rt4Src, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', rt6Src, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });

  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (comp, srcBuf, outObj) => {
    const r = spawnSync(comp, [], { input: srcBuf, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
    assert.equal(r.status, 0, `${path.basename(comp)} failed: ${r.stderr.toString('utf8')}`);
    fs.writeFileSync(outObj, r.stdout);
  };
  const rc4OptBuf = fs.readFileSync(rc4OptSrc);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = path.join(tmp, `rc4opt_${i}.o`);
    c4(prev, rc4OptBuf, obj);
    execFileSync('gcc', ['-no-pie', obj, rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(rc6SsaSrc), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const obj = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', obj]);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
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

test('Runelle Stage-6 Wave-10B: DotEnv/INI (dotenv), S-Expr engine (sexpr) & Z85/Ascii85/RLE codecs (base85)', { skip: SKIP, timeout: 180000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-w10b-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const mods = ['dotenv', 'sexpr', 'base85'];
    const modArtifacts = {};

    await t.test('1. Separate .rmi compilation across all 4 targets + bit-identical ARM64 .text + hygiene', () => {
      const forbiddenRe = new RegExp('b' + 'lood', 'i');
      const homeRe = new RegExp('/home/' + 'antigravity');
      for (const name of mods) {
        const srcPath = path.join(STDLIB6_DIR, `${name}.runelle`);
        assert.ok(fs.existsSync(srcPath), `missing ${srcPath}`);
        const srcText = fs.readFileSync(srcPath, 'utf8');
        assert.doesNotMatch(srcText, forbiddenRe, `${name}.runelle contains forbidden word`);
        assert.doesNotMatch(srcText, homeRe, `${name}.runelle contains hardcoded user home path`);
        assert.doesNotMatch(srcText, /\br4_[a-zA-Z0-9_]+/, `${name}.runelle must have zero r4_* calls`);

        const x64Obj = path.join(tmp, `${name}.x64-elf.o`);
        const rmiPath = path.join(tmp, `${name}.rmi`);
        const winObj = path.join(tmp, `${name}.win64-coff.o`);
        const armElfObj = path.join(tmp, `${name}.arm64-elf.o`);
        const armMachoObj = path.join(tmp, `${name}.arm64-macho.o`);

        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', x64Obj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', armElfObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', armMachoObj]);

        const rmiText = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmiText, /^RMI1\nHASH [0-9a-f]{16}\n/m, `invalid RMI1 header in ${name}.rmi`);

        const elfText = extractTextSection('arm64-elf', fs.readFileSync(armElfObj));
        const machoText = extractTextSection('arm64-macho', fs.readFileSync(armMachoObj));
        assert.ok(elfText.length > 0, `empty arm64 .text for ${name}`);
        assert.ok(
          elfText.equals(machoText),
          `arm64-elf vs arm64-macho .text mismatch for ${name} (${elfText.length}B vs ${machoText.length}B)`
        );

        const nmUndef = execFileSync('nm', ['-u', x64Obj], { env: CLEAN_ENV, encoding: 'utf8' });
        assert.doesNotMatch(nmUndef, /\br4_/, `${name}.o must not reference r4_* symbols`);

        modArtifacts[name] = { x64Obj, rmiPath, winObj, armElfObj, armMachoObj, rmiText };
      }
    });

    const prettyOutPath = path.join(tmp, 'sexpr_pretty.txt');

    await t.test('2. Native combined harness tests dotenv/ini, sexpr AST/pretty/eval & Z85/Ascii85/RLE with 0 leaks', () => {
      const appSrc = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_file_write(path: str, data: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn eq_lit(actual: str, lit: str) -> i64 {
  if u64(actual) == 0u64 { r6_free(lit) return 1i64 }
  let ok: i64 = r6_str_eq(actual, lit)
  r6_free(lit)
  return if ok != 0i64 { 0i64 } else { 1i64 }
}

fn check_dotenv_val(doc: Handle, key: str, exp: str) -> i64 {
  let got: String = dotenv_get(doc, key)
  r6_free(key)
  let bad: i64 = eq_lit(got, exp)
  if u64(got) != 0u64 { r6_free(got) }
  return bad
}

fn test_dotenv_suite() -> i64 {
  let mut fails: i64 = 0i64
  let cfg: str = "# top comment\\nexport HOST=127.0.0.1 # inline note\\nPORT=8080\\nURL=\\"http://\${HOST}:\${PORT}/api\\"\\nRAW='literal \${HOST}\\\\n'\\nGREET=\\"hi\\\\tthere\\\\nline2\\"\\nFALLBACK=\${UNSET_KEY:-default_val}\\nDEBUG=yes\\nTLS=off\\n\\n[database]\\nhost = db.local\\nport = 5432\\ndsn = \\"pg://\${database.host}:\${database.port}/app\\"\\n"
  let doc: Handle = dotenv_parse(cfg)
  r6_free(cfg)

  if dotenv_count(doc) != 11i64 { fails = fails + 1i64 }
  fails = fails + check_dotenv_val(doc, "HOST", "127.0.0.1")
  fails = fails + check_dotenv_val(doc, "URL", "http://127.0.0.1:8080/api")
  fails = fails + check_dotenv_val(doc, "RAW", "literal \${HOST}\\\\n")
  fails = fails + check_dotenv_val(doc, "GREET", "hi\\tthere\\nline2")
  fails = fails + check_dotenv_val(doc, "FALLBACK", "default_val")
  fails = fails + check_dotenv_val(doc, "database.dsn", "pg://db.local:5432/app")

  let sec: str = "database"
  let sk: str = "host"
  let sv: String = dotenv_get_section(doc, sec, sk)
  fails = fails + eq_lit(sv, "db.local")
  r6_free(sec) r6_free(sk) if u64(sv) != 0u64 { r6_free(sv) }

  let kport: str = "database.port"
  if dotenv_get_i64(doc, kport, -1i64) != 5432i64 { fails = fails + 1i64 }
  r6_free(kport)

  let kdbg: str = "DEBUG"
  let ktls: str = "TLS"
  if dotenv_get_bool(doc, kdbg, 0i64) != 1i64 { fails = fails + 1i64 }
  if dotenv_get_bool(doc, ktls, 1i64) != 0i64 { fails = fails + 1i64 }
  r6_free(kdbg) r6_free(ktls)

  dotenv_free(doc)
  if r6_vheap_live_handles() != 0u64 { fails = fails + 1i64 }
  return fails
}

fn check_sexpr_eval(src: str, exp_val: i64) -> i64 {
  let ast: Handle = sexpr_parse(src)
  r6_free(src)
  if u64(ast) == 0u64 { return 1i64 }
  let res: SexprEvalRes = sexpr_eval(ast)
  sexpr_free(ast)
  if res.ok != 1i64 || res.value != exp_val { return 1i64 }
  return 0i64
}

fn test_sexpr_suite() -> i64 {
  let mut fails: i64 = 0i64

  // Parse, format round-trip, pretty-print & evaluate nested lexical let + if + variadic ops
  let src: str = "; sample sexpr\\n(let ((x 10) (y 20)) (if (< x y) (+ x (* y 2) (abs -5)) 0))"
  let ast: Handle = sexpr_parse(src)
  r6_free(src)
  if u64(ast) == 0u64 { return 1i64 }

  let flat: String = sexpr_format(ast)
  fails = fails + eq_lit(flat, "(let ((x 10) (y 20)) (if (< x y) (+ x (* y 2) (abs -5)) 0))")
  r6_free(flat)

  let pretty: String = sexpr_pretty(ast, 2i64)
  let pp: str = ${JSON.stringify(prettyOutPath)}
  if r6_file_write(pp, pretty) != 0i64 { fails = fails + 1i64 }
  r6_free(pp) r6_free(pretty)

  let ev: SexprEvalRes = sexpr_eval(ast)
  if ev.ok != 1i64 || ev.value != 55i64 { fails = fails + 1i64 }
  sexpr_free(ast)

  // Additional evaluation checks: short-circuit and/or, min/max, unary minus, mod
  fails = fails + check_sexpr_eval("(and false (/ 1 0))", 0i64)
  fails = fails + check_sexpr_eval("(or true (/ 1 0))", 1i64)
  fails = fails + check_sexpr_eval("(+ (min 9 3 7) (max -4 12 8) (- 10 3 2) (mod 17 5))", 22i64)
  fails = fails + check_sexpr_eval("(- 42)", -42i64)

  // Runtime errors: div by zero (201) & unbound symbol (202)
  let d0s: str = "(/ 10 0)"
  let d0: Handle = sexpr_parse(d0s)
  r6_free(d0s)
  let d0r: SexprEvalRes = sexpr_eval(d0)
  if d0r.ok != 0i64 || d0r.err_code != 201i64 { fails = fails + 1i64 }
  sexpr_free(d0)

  let ubs: str = "(+ unknown_sym 1)"
  let ub: Handle = sexpr_parse(ubs)
  r6_free(ubs)
  let ubr: SexprEvalRes = sexpr_eval(ub)
  if ubr.ok != 0i64 || ubr.err_code != 202i64 { fails = fails + 1i64 }
  sexpr_free(ub)

  // Syntax error rejection (unbalanced parens & trailing junk) with 0 leaked AST nodes
  let bad1: str = "(+ 1 (* 2 3)"
  let b1: Handle = sexpr_parse(bad1)
  r6_free(bad1)
  if u64(b1) != 0u64 { fails = fails + 1i64 sexpr_free(b1) }

  let bad2: str = "(+ 1 2) extra"
  let b2: Handle = sexpr_parse(bad2)
  r6_free(bad2)
  if u64(b2) != 0u64 { fails = fails + 1i64 sexpr_free(b2) }

  if r6_vheap_live_handles() != 0u64 { fails = fails + 1i64 }
  return fails
}

fn test_base85_rle_suite() -> i64 {
  let mut fails: i64 = 0i64

  // 1. Official ZeroMQ RFC 32 Z85 test vector: 0x864FD26FB559F75B <-> "HelloWorld"
  let zvec: Handle = r6_alloc(8u64)
  r6_set8(zvec, 0u64, 0x86i64) r6_set8(zvec, 1u64, 0x4Fi64) r6_set8(zvec, 2u64, 0xD2i64) r6_set8(zvec, 3u64, 0x6Fi64)
  r6_set8(zvec, 4u64, 0xB5i64) r6_set8(zvec, 5u64, 0x59i64) r6_set8(zvec, 6u64, 0xF7i64) r6_set8(zvec, 7u64, 0x5Bi64)
  let zenc: String = z85_encode(zvec)
  fails = fails + eq_lit(zenc, "HelloWorld")
  let zdec: Handle = z85_decode(zenc)
  if u64(zdec) == 0u64 || r6_str_eq(zdec, zvec) == 0i64 { fails = fails + 1i64 }
  r6_free(zvec) r6_free(zenc) if u64(zdec) != 0u64 { r6_free(zdec) }

  // Z85 negative checks: non-multiple-of-4 length & 32-bit overflow "#####"
  let zbad_len: Handle = r6_alloc(3u64)
  let zb1: String = z85_encode(zbad_len)
  if u64(zb1) != 0u64 { fails = fails + 1i64 r6_free(zb1) }
  r6_free(zbad_len)

  let zovf_s: str = "#####"
  let zovf: Handle = z85_decode(zovf_s)
  r6_free(zovf_s)
  if u64(zovf) != 0u64 { fails = fails + 1i64 r6_free(zovf) }

  // 2. Adobe Ascii85 official test vector ("Man " -> "9jqo^"), 'z' zero shortcut, <~ ~> wrapper, and partial tails (1..3 bytes)
  let aman: str = "Man "
  let aenc: String = ascii85_encode(aman)
  fails = fails + eq_lit(aenc, "9jqo^")
  let adec: Handle = ascii85_decode(aenc)
  if u64(adec) == 0u64 || r6_str_eq(adec, aman) == 0i64 { fails = fails + 1i64 }
  r6_free(aman) r6_free(aenc) if u64(adec) != 0u64 { r6_free(adec) }

  // All-zero 4-byte block -> "z", and wrapped "<~ z ~>" decodes back to 4 zero bytes
  let z4: Handle = r6_alloc(4u64)
  let z4enc: String = ascii85_encode(z4)
  fails = fails + eq_lit(z4enc, "z")
  let wrapped: str = "<~ z ~>"
  let wdec: Handle = ascii85_decode(wrapped)
  if u64(wdec) == 0u64 || r6_str_eq(wdec, z4) == 0i64 { fails = fails + 1i64 }
  r6_free(z4) r6_free(z4enc) r6_free(wrapped) if u64(wdec) != 0u64 { r6_free(wdec) }

  // Arbitrary lengths 1..11 round-trip
  let mut sz: u64 = 1u64
  while sz <= 11u64 {
    let raw: Handle = r6_alloc(sz)
    let mut k: u64 = 0u64
    while k < sz { r6_set8(raw, k, i64((k * 37u64 + 13u64) & 255u64)) k = k + 1u64 }
    let e: String = ascii85_encode(raw)
    let d: Handle = ascii85_decode(e)
    if u64(d) == 0u64 || r6_str_eq(d, raw) == 0i64 { fails = fails + 1i64 }
    r6_free(raw) r6_free(e) if u64(d) != 0u64 { r6_free(d) }
    sz = sz + 1u64
  }

  // 3. Byte RLE codec: repetitive 300B compresses sharply; mixed + all-256 distinct round-trip; truncated stream rejected
  let rep: Handle = r6_alloc(300u64)
  let mut ri: u64 = 0u64
  while ri < 300u64 { r6_set8(rep, ri, 65i64) ri = ri + 1u64 }
  let rep_enc: Handle = rle_encode(rep)
  if r6_len(rep_enc) >= 16u64 { fails = fails + 1i64 }
  let rep_dec: Handle = rle_decode(rep_enc)
  if u64(rep_dec) == 0u64 || r6_str_eq(rep_dec, rep) == 0i64 { fails = fails + 1i64 }
  r6_free(rep) r6_free(rep_enc) if u64(rep_dec) != 0u64 { r6_free(rep_dec) }

  let all256: Handle = r6_alloc(256u64)
  let mut ai: u64 = 0u64
  while ai < 256u64 { r6_set8(all256, ai, i64(ai)) ai = ai + 1u64 }
  let a256_enc: Handle = rle_encode(all256)
  let a256_dec: Handle = rle_decode(a256_enc)
  if u64(a256_dec) == 0u64 || r6_str_eq(a256_dec, all256) == 0i64 { fails = fails + 1i64 }
  r6_free(all256) r6_free(a256_enc) if u64(a256_dec) != 0u64 { r6_free(a256_dec) }

  // Truncated RLE stream (ctrl=10 expects 11 literal bytes, only 1 present) -> Handle(0u64)
  let trunc: Handle = r6_alloc(2u64)
  r6_set8(trunc, 0u64, 10i64)
  r6_set8(trunc, 1u64, 99i64)
  let tdec: Handle = rle_decode(trunc)
  if u64(tdec) != 0u64 { fails = fails + 1i64 r6_free(tdec) }
  r6_free(trunc)

  if r6_vheap_live_handles() != 0u64 { fails = fails + 1i64 }
  return fails
}

fn main() -> i64 {
  let f1: i64 = test_dotenv_suite()
  let f2: i64 = test_sexpr_suite()
  let f3: i64 = test_base85_rle_suite()
  let fails: i64 = f1 + f2 + f3

  let live: u64 = r6_vheap_live_handles()
  if fails != 0i64 {
    r6_print_i64(f1)
    r6_print_i64(f2)
    r6_print_i64(f3)
  }
  r6_print_i64(fails)
  r6_print_u64(live)
  if fails != 0i64 || live != 0u64 { return 1i64 }
  return 0i64
}
`;

      const appPath = path.join(tmp, 'w10b_test.runelle');
      const appObj = path.join(tmp, 'w10b_test.o');
      const appExe = path.join(tmp, 'w10b_test');
      fs.writeFileSync(appPath, appSrc, 'utf8');

      mustRunRc6(rc6, [
        appPath,
        '--import-rmi', modArtifacts.dotenv.rmiPath,
        '--import-rmi', modArtifacts.sexpr.rmiPath,
        '--import-rmi', modArtifacts.base85.rmiPath,
        '-o', appObj,
      ]);

      execFileSync(
        'gcc',
        [
          '-no-pie',
          appObj,
          modArtifacts.dotenv.x64Obj,
          modArtifacts.sexpr.x64Obj,
          modArtifacts.base85.x64Obj,
          rt6Obj,
          '-Wl,-z,noexecstack',
          '-o',
          appExe,
        ],
        { env: CLEAN_ENV, timeout: 30000 }
      );

      // ELF hygiene: NEEDED [libc.so.6] only & GNU_STACK RW
      const dyn = execFileSync('readelf', ['-d', appExe], { env: CLEAN_ENV, encoding: 'utf8' });
      const needed = dyn
        .split('\n')
        .filter((l) => l.includes('(NEEDED)'))
        .map((l) => {
          const m = l.match(/\[([^\]]+)\]/);
          return m ? m[1] : l;
        });
      assert.deepEqual(needed, ['libc.so.6'], `unexpected NEEDED libs: ${needed.join(', ')}`);
      const phdrs = execFileSync('readelf', ['-l', appExe], { env: CLEAN_ENV, encoding: 'utf8' });
      assert.match(phdrs, /GNU_STACK[\s\S]*?\bRW\b/, 'expected non-executable GNU_STACK RW');
      assert.doesNotMatch(phdrs, /GNU_STACK[\s\S]*?\bRWE\b/, 'GNU_STACK must not be executable');

      const run = spawnSync(appExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 30000 });
      assert.equal(run.status, 0, `w10b_test failed (${run.status}): stdout=${run.stdout} stderr=${run.stderr}`);
      assert.deepEqual(run.stdout.trim().split('\n'), ['0', '0'], 'expected 0 failures and 0 live vheap handles');
    });

    await t.test('3. Verify indented S-expression pretty-printer output', () => {
      const pretty = fs.readFileSync(prettyOutPath, 'utf8');
      assert.ok(pretty.includes('\n  ((x 10)'), `expected indented let bindings:\n${pretty}`);
      assert.ok(pretty.includes('(if'), `expected if form:\n${pretty}`);
      assert.ok(pretty.includes('(abs -5)'), `expected compact leaf list:\n${pretty}`);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
