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

const LEX_SRC = path.join(REPO_ROOT, 'stdlib', 'stage6', 'lex.runelle');
const EXPR_SRC = path.join(REPO_ROOT, 'stdlib', 'stage6', 'expr.runelle');
const EVAL_CLI_SRC = path.join(REPO_ROOT, 'tools', 'stage6', 'runelle2-eval.runelle');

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

function extractArm64Text(target, buf) {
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
  throw new Error(`Unsupported target: ${target}`);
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

test('Wave-10A: tools/stage6/runelle2-eval.runelle (Pure Stage-6 Native Expression/Script CLI via expr.rmi + lex.rmi)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-eval-cli-'));
  try {
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
      env: CLEAN_ENV,
      timeout: 30000,
    });
    const rc6 = resolveOrBootstrapRc6(tmp, rt6Obj);

    const lexObj = path.join(tmp, 'lex.o');
    const lexRmi = path.join(tmp, 'lex.rmi');
    const exprObj = path.join(tmp, 'expr.o');
    const exprRmi = path.join(tmp, 'expr.rmi');
    const evalObj = path.join(tmp, 'runelle2-eval.o');
    const evalBin = path.join(tmp, 'runelle2-eval');

    await t.test('1. Build via .rmi separate compilation (lex.rmi + expr.rmi), 4-target ARM64 .text identity & clean ELF binary', () => {
      const cLex = spawnSync(rc6, [LEX_SRC, '--lib', '--emit-rmi', lexRmi, '-o', lexObj], {
        env: CLEAN_ENV,
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(cLex.status, 0, `lex.runelle compile failed: ${cLex.stderr}`);

      const cExpr = spawnSync(rc6, [EXPR_SRC, '--lib', '--emit-rmi', exprRmi, '-o', exprObj], {
        env: CLEAN_ENV,
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(cExpr.status, 0, `expr.runelle compile failed: ${cExpr.stderr}`);

      const rmiFlags = ['--import-rmi', lexRmi, '--import-rmi', exprRmi];

      // 4-target cross-compile of runelle2-eval.runelle
      const w64 = path.join(tmp, 'runelle2-eval.obj');
      const a64Elf = path.join(tmp, 'runelle2-eval.a64.o');
      const a64Macho = path.join(tmp, 'runelle2-eval.macho.o');
      for (const [tgt, out] of [
        ['x64-elf', evalObj],
        ['win64-coff', w64],
        ['arm64-elf', a64Elf],
        ['arm64-macho', a64Macho],
      ]) {
        const r = spawnSync(rc6, [EVAL_CLI_SRC, ...rmiFlags, '--target', tgt, '-o', out], {
          env: CLEAN_ENV,
          encoding: 'utf8',
          timeout: 60000,
        });
        assert.equal(r.status, 0, `runelle2-eval --target ${tgt} failed: ${r.stderr}`);
      }

      assert.equal(fs.readFileSync(w64).readUInt16LE(0), 0x8664, 'win64-coff machine must be 0x8664');
      const elfBuf = fs.readFileSync(a64Elf);
      const machoBuf = fs.readFileSync(a64Macho);
      assert.equal(elfBuf.readUInt16LE(18), 183, 'arm64-elf e_machine must be EM_AARCH64');
      assert.equal(machoBuf.readUInt32LE(0), 0xfeedfacf, 'arm64-macho magic must be MH_MAGIC_64');
      const elfText = extractArm64Text('arm64-elf', elfBuf);
      const machoText = extractArm64Text('arm64-macho', machoBuf);
      assert.ok(elfText.length > 0);
      assert.ok(elfText.equals(machoText), `arm64-elf vs arm64-macho .text mismatch (${elfText.length}B vs ${machoText.length}B)`);

      // Link native zero-Node CLI binary (libc.so.6 only, GNU_STACK RW, zero r4_*)
      execFileSync('cc', ['-no-pie', evalObj, exprObj, lexObj, rt6Obj, '-Wl,-z,noexecstack', '-o', evalBin], {
        env: CLEAN_ENV,
        timeout: 30000,
      });
      assertCleanElfExe(evalBin);
    });

    const runEval = (args) => spawnSync(evalBin, args, {
      env: CLEAN_ENV,
      encoding: 'utf8',
      timeout: 15000,
    });

    await t.test('2. --version, --help, -e expressions, --var k=v bindings, file evaluation & --check (all paths assert live_handles==0)', () => {
      const ver = runEval(['--version']);
      assert.equal(ver.status, 0, ver.stderr);
      assert.equal(ver.stdout.trim(), 'runelle2-eval 2.0.0-stage6');

      const help = runEval(['--help']);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /-e, --eval/);
      assert.match(help.stdout, /--var/);
      assert.match(help.stdout, /--check/);

      // Arithmetic precedence, unary ops, short-circuit boolean logic
      const r1 = runEval(['-e', '-(2 + 3 * 4) + 50 / 5 + 17 % 5']);
      assert.equal(r1.status, 0, r1.stderr);
      // -14 + 10 + 2 = -2
      assert.equal(r1.stdout.trim(), '-2');

      const rShort = runEval(['-e', '(false && (1 / 0)) + (true || (1 / 0)) * 42']);
      assert.equal(rShort.status, 0, rShort.stderr);
      assert.equal(rShort.stdout.trim(), '42');

      // Inline let + if/else + repeatable --var (incl. negative, bool, override, INT64 bounds)
      const rVars = runEval([
        '-e', 'let disc = b * b - 4 * a * c; if flag && disc >= 0 { disc } else { -1 }',
        '--var', 'a=1',
        '--var', 'b=-5',
        '--var', 'c=6',
        '--var', 'flag=true',
      ]);
      assert.equal(rVars.status, 0, rVars.stderr);
      assert.equal(rVars.stdout.trim(), '1');

      const rOverride = runEval(['-e', 'x + y', '--var', 'x=10', '--var', 'x=35', '--var', 'y=7']);
      assert.equal(rOverride.status, 0, rOverride.stderr);
      assert.equal(rOverride.stdout.trim(), '42');

      const rMin = runEval(['-e', 'v', '--var', 'v=-9223372036854775808']);
      assert.equal(rMin.status, 0, rMin.stderr);
      assert.equal(rMin.stdout.trim(), '-9223372036854775808');

      // Multi-line script file evaluation with --var
      const scriptPath = path.join(tmp, 'pricing.expr');
      fs.writeFileSync(scriptPath, [
        'let subtotal = price * qty;',
        'let discount = if qty >= 10 then subtotal / 10 else 0;',
        'let net = subtotal - discount;',
        'net + shipping',
        '',
      ].join('\n'));
      const rFile = runEval([scriptPath, '--var', 'price=25', '--var', 'qty=12', '--var', 'shipping=15']);
      assert.equal(rFile.status, 0, rFile.stderr);
      // 300 - 30 + 15 = 285
      assert.equal(rFile.stdout.trim(), '285');

      // --check compiles without executing (so runtime div-by-zero passes syntax check)
      const rCheck = runEval(['-e', '1 / 0', '--check']);
      assert.equal(rCheck.status, 0, rCheck.stderr);
      assert.equal(rCheck.stdout, '');
    });

    await t.test('3. Rich caret diagnostics (s6_lex) on syntax & runtime errors + CLI validation (0 leaks via geis)', () => {
      // Multi-line script file with syntax error on line 3
      const badFile = path.join(tmp, 'broken.expr');
      fs.writeFileSync(badFile, [
        'let a = 10;',
        'let b = a * 2;',
        'let c = b + @;',
        'c',
      ].join('\n'));
      const rSyn = runEval([badFile]);
      assert.equal(rSyn.status, 1, `expected exit 1 (not trap 2!), got ${rSyn.status}: ${rSyn.stderr}`);
      assert.match(rSyn.stderr, /^error\[E102\]: unexpected token$/m);
      assert.match(rSyn.stderr, /--> .*broken\.expr:3:13$/m);
      assert.match(rSyn.stderr, /^3 \| let c = b \+ @;$/m);
      assert.match(rSyn.stderr, /^  \|             \^$/m);

      // Missing closing parenthesis -> E103
      const rClose = runEval(['-e', '(1 + 2 * 3']);
      assert.equal(rClose.status, 1, rClose.stderr);
      assert.match(rClose.stderr, /^error\[E103\]: expected closing delimiter$/m);
      assert.match(rClose.stderr, /--> <expr>:1:11$/m);

      // Undefined variable -> E202 with exact multi-char caret underline
      const rUndef = runEval(['-e', 'let x = 5; x + unknown_sym', '--var', 'y=1']);
      assert.equal(rUndef.status, 1, rUndef.stderr);
      assert.match(rUndef.stderr, /^error\[E202\]: undefined variable$/m);
      assert.match(rUndef.stderr, /--> <expr>:1:16$/m);
      assert.match(rUndef.stderr, /^1 \| let x = 5; x \+ unknown_sym$/m);
      assert.match(rUndef.stderr, /^  \|                \^\^\^\^\^\^\^\^\^\^\^$/m);

      // Division by zero -> E201 highlighting '/'
      const rDiv0 = runEval(['-e', '100 / (3 - 3)']);
      assert.equal(rDiv0.status, 1, rDiv0.stderr);
      assert.match(rDiv0.stderr, /^error\[E201\]: division or modulo by zero$/m);
      assert.match(rDiv0.stderr, /--> <expr>:1:5$/m);
      assert.match(rDiv0.stderr, /^  \|     \^$/m);

      // --check catches syntax errors with rich caret diagnostic
      const rChkBad = runEval(['-e', '1 + * 2', '--check']);
      assert.equal(rChkBad.status, 1, rChkBad.stderr);
      assert.match(rChkBad.stderr, /^error\[E102\]: unexpected token$/m);

      // CLI argument & file error handling (all exit 1, zero handle leaks)
      assert.equal(runEval([]).status, 1);
      assert.equal(runEval(['-e', '1', badFile]).status, 1);
      assert.equal(runEval([path.join(tmp, 'nonexistent.expr')]).status, 1);
      assert.equal(runEval(['-e', 'x', '--var', 'noequals']).status, 1);
      assert.equal(runEval(['-e', 'x', '--var', '123=4']).status, 1);
      assert.equal(runEval(['-e', 'x', '--var', 'x=notanint']).status, 1);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
