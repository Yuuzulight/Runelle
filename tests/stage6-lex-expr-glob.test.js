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

test('Runelle Stage-6 Wave-8D: Lexer diagnostics (lex), Pratt bytecode VM (expr) & DP glob/ignore (glob)', { skip: SKIP, timeout: 180000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-lang-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const mods = ['lex', 'expr', 'glob'];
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

    const diagOutPath = path.join(tmp, 'diag_out.txt');
    const exprDiagPath = path.join(tmp, 'expr_diag.txt');

    await t.test('2. Native combined harness tests lex, expr VM, glob/ignore & integrated diagnostics with 0 leaks', () => {
      const appSrc = `program
extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_file_write(path: str, data: Handle) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn assert_eq_lit(actual: str, lit: str) -> i64 {
  if u64(actual) == 0u64 { r6_free(lit) return 1i64 }
  let ok: i64 = r6_str_eq(actual, lit)
  r6_free(lit)
  return if ok != 0i64 { 0i64 } else { 1i64 }
}

fn check_eval(src: str, env: Handle, exp_val: i64) -> i64 {
  let r: ExprResult = expr_eval(src, env)
  r6_free(src)
  if r.ok != 1i64 || r.value != exp_val { return 1i64 }
  return 0i64
}

fn check_glob(pat: str, txt: str, exp: i64) -> i64 {
  let got: i64 = glob_match(pat, txt)
  r6_free(pat)
  r6_free(txt)
  return if got == exp { 0i64 } else { 1i64 }
}

fn check_ig(ig: Handle, path: str, is_dir: i64, exp: i64) -> i64 {
  let got: i64 = ignore_is_ignored(ig, path, is_dir)
  r6_free(path)
  return if got == exp { 0i64 } else { 1i64 }
}

fn test_lex_suite() -> i64 {
  let mut fails: i64 = 0i64
  let src: str = "fn main() {\\n  let x = 1 + @ 2\\n  return x\\n}"
  if lex_line_count(src) != 4i64 { fails = fails + 1i64 }

  // Locate '@' at offset 26 (line 2, col 15)
  let loc: SpanLoc = lex_locate(src, 26u64)
  if loc.valid != 1i64 || loc.line != 2i64 || loc.col != 15i64 { fails = fails + 1i64 }

  let l2: String = lex_extract_line(src, 2i64)
  fails = fails + assert_eq_lit(l2, "  let x = 1 + @ 2")
  r6_free(l2)

  // Format caret diagnostic and write to file for exact Node verification
  let sev: str = "error"
  let code: str = "E001"
  let msg: str = "unexpected token '@'"
  let file: str = "main.runelle"
  let diag: String = lex_format_diag(sev, code, msg, file, src, 26u64, 1u64)
  let dp: str = ${JSON.stringify(diagOutPath)}
  if r6_file_write(dp, diag) != 0i64 { fails = fails + 1i64 }
  r6_free(dp) r6_free(diag) r6_free(sev) r6_free(code) r6_free(msg) r6_free(file)
  r6_free(src)

  // Zero-copy tokenizer with // comments, strings, ints, 2-char puncts
  let tok_src: str = "// header comment\\nlet a == 42 && b != \\"hi\\"\\n"
  if lex_count_tokens(tok_src) != 8i64 { fails = fails + 1i64 }
  let t0: Token = lex_next_token(tok_src, 0u64)
  if t0.kind != 1i64 || t0.len != 3u64 || t0.line != 2i64 { fails = fails + 1i64 }
  let t1: Token = lex_next_token(tok_src, t0.off + t0.len)
  let t2: Token = lex_next_token(tok_src, t1.off + t1.len)
  let t3: Token = lex_next_token(tok_src, t2.off + t2.len)
  if t2.kind != 4i64 || t2.len != 2u64 { fails = fails + 1i64 }
  if t3.kind != 2i64 || t3.int_val != 42i64 { fails = fails + 1i64 }
  r6_free(tok_src)

  if r6_vheap_live_handles() != 0u64 { fails = fails + 1i64 }
  return fails
}

fn test_expr_suite() -> i64 {
  let mut fails: i64 = 0i64
  let env: Handle = expr_env_new()

  // Arithmetic, precedence, unary, comparisons, short-circuit logic
  fails = fails + check_eval("1 + 2 * 3", env, 7i64)
  fails = fails + check_eval("(1 + 2) * 3", env, 9i64)
  fails = fails + check_eval("20 - 6 - 4", env, 10i64)
  fails = fails + check_eval("20 / 3 * 10 + 20 % 3", env, 62i64)
  fails = fails + check_eval("-5 + 12", env, 7i64)
  fails = fails + check_eval("!0 + !42", env, 1i64)
  fails = fails + check_eval("3 < 5 && 5 <= 5 && 6 > 5 && 5 != 4 && 5 == 5", env, 1i64)
  // Short-circuit MUST NOT evaluate 1 / 0!
  fails = fails + check_eval("false && (1 / 0 == 0)", env, 0i64)
  fails = fails + check_eval("true || (1 / 0 == 0)", env, 1i64)
  // Conditionals (both brace and then/else forms)
  fails = fails + check_eval("if 3 < 5 { 100 + 23 } else { 0 }", env, 123i64)
  fails = fails + check_eval("if 3 > 5 then 100 else if 2 == 2 then 77 else 99", env, 77i64)

  // Compile ONCE, execute across multiple variable environments (let + variables + if)
  let prog_src: str = "let tax = price * rate / 100; let gross = price + tax; if gross >= 100 { gross - discount } else { gross }"
  let prog: Handle = expr_compile(prog_src)
  r6_free(prog_src)
  if expr_prog_ok(prog) != 1i64 || expr_prog_code_len(prog) < 10i64 { fails = fails + 1i64 }

  let k_price: str = "price"
  let k_rate: str = "rate"
  let k_disc: str = "discount"
  let _e1: i64 = expr_env_set(env, k_price, 100i64)
  let _e2: i64 = expr_env_set(env, k_rate, 8i64)
  let _e3: i64 = expr_env_set(env, k_disc, 10i64)
  let r1: ExprResult = expr_exec(prog, env)
  if r1.ok != 1i64 || r1.value != 98i64 { fails = fails + 1i64 }

  let _e4: i64 = expr_env_set(env, k_price, 50i64)
  let r2: ExprResult = expr_exec(prog, env)
  if r2.ok != 1i64 || r2.value != 54i64 { fails = fails + 1i64 }

  r6_free(k_price) r6_free(k_rate) r6_free(k_disc)
  expr_prog_free(prog)

  // Runtime errors: div-by-zero (201) & undefined variable (202)
  let div0_src: str = "10 / (5 - 5)"
  let r_div0: ExprResult = expr_eval(div0_src, env)
  r6_free(div0_src)
  if r_div0.ok != 0i64 || r_div0.err_code != 201i64 { fails = fails + 1i64 }

  let undef_src: str = "missing_var + 1"
  let r_undef: ExprResult = expr_eval(undef_src, env)
  r6_free(undef_src)
  if r_undef.ok != 0i64 || r_undef.err_code != 202i64 { fails = fails + 1i64 }

  // Integrated expr compile error -> lex_format_diag caret diagnostic!
  let bad_src: str = "let a = 10;\\na + * 3"
  let bad_prog: Handle = expr_compile(bad_src)
  if expr_prog_ok(bad_prog) != 0i64 { fails = fails + 1i64 }
  let epos: u64 = expr_prog_err_pos(bad_prog)
  let sev: str = "error"
  let ecode: str = "E002"
  let emsg: str = "unexpected operator in expression"
  let fname: str = "policy.expr"
  let ediag: String = lex_format_diag(sev, ecode, emsg, fname, bad_src, epos, 1u64)
  let edp: str = ${JSON.stringify(exprDiagPath)}
  if r6_file_write(edp, ediag) != 0i64 { fails = fails + 1i64 }
  r6_free(edp) r6_free(ediag) r6_free(sev) r6_free(ecode) r6_free(emsg) r6_free(fname)
  expr_prog_free(bad_prog)
  r6_free(bad_src)

  expr_env_free(env)
  if r6_vheap_live_handles() != 0u64 { fails = fails + 1i64 }
  return fails
}

fn test_glob_suite() -> i64 {
  let mut fails: i64 = 0i64

  // Core glob operators: *, ?, **, **/, [abc], [a-z], [!0-9], escape
  fails = fails + check_glob("*.runelle", "main.runelle", 1i64)
  fails = fails + check_glob("*.runelle", "src/main.runelle", 0i64)
  fails = fails + check_glob("**/*.runelle", "main.runelle", 1i64)
  fails = fails + check_glob("**/*.runelle", "stdlib/stage6/glob.runelle", 1i64)
  fails = fails + check_glob("a/**/b.txt", "a/b.txt", 1i64)
  fails = fails + check_glob("a/**/b.txt", "a/x/y/b.txt", 1i64)
  fails = fails + check_glob("a/**/b.txt", "a/xb.txt", 0i64)
  fails = fails + check_glob("file?.log", "file1.log", 1i64)
  fails = fails + check_glob("file?.log", "file/.log", 0i64)
  fails = fails + check_glob("v[0-9].[abc]", "v7.b", 1i64)
  fails = fails + check_glob("v[0-9].[abc]", "va.b", 0i64)
  fails = fails + check_glob("[!0-9]*.c", "app.c", 1i64)
  fails = fails + check_glob("[!0-9]*.c", "9app.c", 0i64)
  fails = fails + check_glob("star\\\\*.txt", "star*.txt", 1i64)
  fails = fails + check_glob("star\\\\*.txt", "starX.txt", 0i64)

  // Pathological ReDoS pattern completes instantaneously in polynomial DP time
  fails = fails + check_glob("*a*a*a*a*a*a*b", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", 0i64)

  // .gitignore-style ignore-rule evaluator
  let ig: Handle = ignore_new()
  let rules: str = "# build outputs\\n*.o\\n*.log\\n!important.log\\nbuild/\\n/root.tmp\\nsrc/**/gen_*.c\\n"
  let added: i64 = ignore_parse(ig, rules)
  r6_free(rules)
  if added != 6i64 || ignore_rule_count(ig) != 6i64 { fails = fails + 1i64 }

  fails = fails + check_ig(ig, "foo.o", 0i64, 1i64)
  fails = fails + check_ig(ig, "nested/dir/bar.o", 0i64, 1i64)
  fails = fails + check_ig(ig, "debug.log", 0i64, 1i64)
  fails = fails + check_ig(ig, "important.log", 0i64, 0i64)
  fails = fails + check_ig(ig, "logs/important.log", 0i64, 0i64)
  fails = fails + check_ig(ig, "build", 1i64, 1i64)
  fails = fails + check_ig(ig, "build", 0i64, 0i64)
  fails = fails + check_ig(ig, "root.tmp", 0i64, 1i64)
  fails = fails + check_ig(ig, "sub/root.tmp", 0i64, 0i64)
  fails = fails + check_ig(ig, "src/gen_api.c", 0i64, 1i64)
  fails = fails + check_ig(ig, "src/a/b/gen_vm.c", 0i64, 1i64)
  fails = fails + check_ig(ig, "src/a/b/hand.c", 0i64, 0i64)

  ignore_free(ig)
  if r6_vheap_live_handles() != 0u64 { fails = fails + 1i64 }
  return fails
}

fn main() -> i64 {
  let mut fails: i64 = 0i64
  fails = fails + test_lex_suite()
  fails = fails + test_expr_suite()
  fails = fails + test_glob_suite()

  let live: u64 = r6_vheap_live_handles()
  r6_print_i64(fails)
  r6_print_u64(live)
  if fails != 0i64 || live != 0u64 { return 1i64 }
  return 0i64
}
`;

      const appPath = path.join(tmp, 'lang_test.runelle');
      const appObj = path.join(tmp, 'lang_test.o');
      const appExe = path.join(tmp, 'lang_test');
      fs.writeFileSync(appPath, appSrc, 'utf8');

      mustRunRc6(rc6, [
        appPath,
        '--import-rmi', modArtifacts.lex.rmiPath,
        '--import-rmi', modArtifacts.expr.rmiPath,
        '--import-rmi', modArtifacts.glob.rmiPath,
        '-o', appObj,
      ]);

      execFileSync(
        'gcc',
        [
          '-no-pie',
          appObj,
          modArtifacts.lex.x64Obj,
          modArtifacts.expr.x64Obj,
          modArtifacts.glob.x64Obj,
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
      assert.equal(run.status, 0, `lang_test failed (${run.status}): stdout=${run.stdout} stderr=${run.stderr}`);
      assert.deepEqual(run.stdout.trim().split('\n'), ['0', '0'], 'expected 0 failures and 0 live vheap handles');
    });

    await t.test('3. Verify exact formatted caret diagnostics from lex & expr->lex pipeline', () => {
      const diag = fs.readFileSync(diagOutPath, 'utf8');
      const expectedDiag = [
        "error[E001]: unexpected token '@'",
        ' --> main.runelle:2:15',
        '  |',
        '2 |   let x = 1 + @ 2',
        '  |               ^',
        '',
      ].join('\n');
      assert.equal(diag, expectedDiag);

      const ediag = fs.readFileSync(exprDiagPath, 'utf8');
      const expectedExprDiag = [
        'error[E002]: unexpected operator in expression',
        ' --> policy.expr:2:5',
        '  |',
        '2 | a + * 3',
        '  |     ^',
        '',
      ].join('\n');
      assert.equal(ediag, expectedExprDiag);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
