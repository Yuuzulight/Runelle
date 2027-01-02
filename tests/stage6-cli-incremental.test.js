'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Decode the fixed ARM64 fixture's instructions independently of the
// compiler. The Apple frame format packs complete pairs below FP.
function checkCompactFrames(obj, count) {
  const u = p => obj.readUInt32LE(p);
  const text = u(104 + 48);
  const section = 104 + (u(96) - 1) * 80;
  assert.equal(obj.toString('ascii', section, section + 20), '__compact_unwind__LD');
  assert.equal(Number(obj.readBigUInt64LE(section + 40)), 32 * count);
  const base = u(section + 48), reloc = u(section + 56);
  assert.equal(base % 8, 0);
  assert.equal(u(section + 60), count);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const p = base + 32 * i, r = reloc + 8 * (count - i - 1);
    assert.equal(u(r), 32 * i);
    assert.equal(u(r + 4), 0x06000001);
    assert.ok(obj.subarray(p + 16, p + 32).equals(Buffer.alloc(16)));
    const start = Number(obj.readBigUInt64LE(p)), end = start + u(p + 8);
    if (i) assert.equal(start, frames[i - 1].end);
    const words = [];
    for (let pc = start; pc < end; pc += 4) words.push(u(text + pc));
    assert.deepEqual(words.slice(0, 2), [0xa9bf7bfd, 0x910003fd]);
    const restore = [];
    for (let k = 0; k < 10; k++) {
      const store = 0xf80003a0 + ((512 - 8 * (k + 1)) << 12) + 19 + k;
      if (words[3 + k] !== store) break;
      restore.push(store + 0x400000);
    }
    assert.equal(restore.length % 2, 0);
    const encoding = 0x04000000 + (1 << (restore.length / 2)) - 1;
    assert.equal(u(p + 12), encoding);
    restore.push(0x910003bf, 0xa8c17bfd, 0xd65f03c0);
    assert.equal(words.at(-1), 0xd65f03c0);
    words.forEach((w, j) => {
      if (w === 0xd65f03c0) assert.deepEqual(words.slice(j + 1 - restore.length, j + 1), restore);
    });
    frames.push({start, end, encoding});
  }
  assert.equal(frames.at(-1).end, Number(obj.readBigUInt64LE(104 + 40)));
  return frames;
}

const checkWinFrames = require('../tools/ci/stage6-win-frames');
const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SELFHOST_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const CLI_SRC = path.join(REPO_ROOT, 'tools', 'stage6', 'runelle2-cli.runelle');
const BUILD_GRAPH_JS = path.join(REPO_ROOT, 'tools', 'stage6', 'build-graph.js');
const {
  buildGraph,
  parseRmi,
  parseRmiFile,
  topoSortModules,
} = require(BUILD_GRAPH_JS);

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

test('Stage-6 native CLI (runelle2) & .rmi content-hash incremental DAG build graph', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-cli-inc-'));
  try {
    // Compile latest runtime-stage6-vheap.c strictly under C11
    const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
    execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
      env: CLEAN_ENV,
      timeout: 30000,
    });

    const rc6 = resolveOrBootstrapRc6(tmp, rt6Obj);
    const cliObj = path.join(tmp, 'runelle2-cli.o');
    const cliBin = path.join(tmp, 'runelle2');

    await t.test('1. Compile & link pure Stage-6c runelle2-cli natively (libc.so.6 only, GNU_STACK RW, zero r4_*) & 4-target portability', () => {
      const cRes = spawnSync(rc6, [CLI_SRC, '-o', cliObj], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
      assert.equal(cRes.status, 0, `rc6_3 failed on runelle2-cli.runelle: ${cRes.stderr}`);
      execFileSync('cc', ['-no-pie', cliObj, rt6Obj, '-Wl,-z,noexecstack', '-o', cliBin], {
        env: CLEAN_ENV,
        timeout: 30000,
      });
      assertCleanElfExe(cliBin);

      // Verify runelle2-cli.runelle also cross-compiles cleanly to win64-coff, arm64-elf & arm64-macho with identical ARM64 .text
      const w64 = path.join(tmp, 'runelle2-cli.obj');
      const a64Elf = path.join(tmp, 'runelle2-cli.arm64.o');
      const a64Macho = path.join(tmp, 'runelle2-cli.macho.o');
      for (const [tgt, out] of [['win64-coff', w64], ['arm64-elf', a64Elf], ['arm64-macho', a64Macho]]) {
        const r = spawnSync(rc6, [CLI_SRC, '--target', tgt, '-o', out], { env: CLEAN_ENV, encoding: 'utf8', timeout: 60000 });
        assert.equal(r.status, 0, `rc6_3 --target ${tgt} failed on runelle2-cli.runelle: ${r.stderr}`);
      }
      assert.equal(fs.readFileSync(w64).readUInt16LE(0), 0x8664);
      const elfBuf = fs.readFileSync(a64Elf);
      const machoBuf = fs.readFileSync(a64Macho);
      const elfShoff = Number(elfBuf.readBigUInt64LE(40));
      const elfTextOff = Number(elfBuf.readBigUInt64LE(elfShoff + 64 + 24));
      const elfTextSz = Number(elfBuf.readBigUInt64LE(elfShoff + 64 + 32));
      const machoTextSz = Number(machoBuf.readBigUInt64LE(32 + 72 + 40));
      const machoTextOff = machoBuf.readUInt32LE(32 + 72 + 48);
      assert.ok(
        elfBuf.subarray(elfTextOff, elfTextOff + elfTextSz).equals(machoBuf.subarray(machoTextOff, machoTextOff + machoTextSz)),
        'runelle2-cli arm64-elf vs arm64-macho .text words must be bit-identical',
      );
    });

    const cliEnv = {
      ...CLEAN_ENV,
      RUNELLE_RC6: rc6,
      RUNELLE_RT6: rt6Obj,
      TMPDIR: tmp,
    };

    const runCli = (args, env = cliEnv) => spawnSync(cliBin, args, {
      env,
      encoding: 'utf8',
      timeout: 60000,
    });

    await t.test('Stage-6 carets recover only up to the error limit and never publish a failed object', () => {
      const src = path.join(tmp, 'broken.runelle');
      const out = path.join(tmp, 'broken.o');
      fs.writeFileSync(src, 'fn main() -> i64 {\n let x = ;\n x = 7\n missing(1)\n return bad\n}\n');
      for (const args of [['check', src], ['build', src, '-g', '-o', out]]) {
        const r = runCli(args);
        assert.equal(r.status, 2, r.stderr);
        assert.equal(r.stdout, '');
        assert.ok(!r.stderr.includes(tmp));
        assert.match(r.stderr, /broken\.runelle:2:10: error: expected expression\n let x = ;\n {9}\^/);
        assert.match(r.stderr, /:3:2: error: immutable binding[\s\S]*:4:2: error: unknown function[\s\S]*:5:9: error: unknown name/);
        assert.ok(!fs.existsSync(out));
      }
      fs.writeFileSync(src, 'fn main() -> i64 {\n' + ' unknown\n'.repeat(30) + ' return 0\n}\n');
      const many = runCli(['check', src]);
      assert.equal(many.status, 2);
      assert.equal((many.stderr.match(/error: unknown name/g) || []).length, 16);
    });

    await t.test('Opt-in check preserves byte carets and isolates structural failures by input', () => {
      const file = (name, text) => {
        const p = path.join(tmp, name);
        fs.writeFileSync(p, text);
        return p;
      };
      const broken = file('syntax.runelle', 'fn main( -> i64 { return 1 }\n');
      const second = file('second file.runelle', 'fn main() -> i64 {\r\n\tlet a 1.0;\r\n\tlet b = (2;\r\n\treturn bad\r\n}\r\n');
      const tail = file('tail.runelle', 'fn main() -> i64 {return (4}\n');
      const first = "second_file.runelle:2:8: error: expected '='\n\tlet a 1.0; \n\t      ^\n";
      const old = runCli(['check', second]);
      assert.equal(old.status, 2);
      assert.equal(old.stderr, first + 'error: check failed\n');
      const check = (...args) => runCli(['check', '--keep-going', ...args]);
      const r = check(broken, second, tail);
      assert.equal(r.status, 2);
      assert.equal(r.stdout, '');
      assert.equal(r.stderr,
        'syntax.runelle:1:10: error: expected identifier\nfn main( -> i64 { return 1 }\n         ^\n' +
        'error: check failed for input 1\n' + first +
        "second_file.runelle:3:12: error: expected ')'\n\tlet b = (2; \n\t          ^\n" +
        'second_file.runelle:4:9: error: unknown name\n\treturn bad \n\t       ^\n' +
        'error: check failed for input 2\n' +
        "tail.runelle:1:28: error: expected ')'\nfn main() -> i64 {return (4}\n                           ^\n" +
        'error: check failed for input 3\n');
      const many = file('many.runelle', 'fn main() -> i64 {\n' + Array.from({length: 30}, (_, i) => ' let x' + i + ' 1;\n').join('') + ' return 0\n}\n');
      const capped = check(many, second);
      assert.equal(capped.status, 2);
      assert.equal((capped.stderr.match(/many\.runelle:/g) || []).length, 16);
      assert.ok(capped.stderr.includes(first));
      const missing = check(tail, path.join(tmp, 'absent.runelle'), broken);
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /source file not found at input 2\n$/);
      assert.ok(!missing.stderr.includes(tmp));
    });

    await t.test('Batch check validates shared options, consumes interfaces and publishes nothing', () => {
      const lib = path.join(tmp, 'value.runelle');
      const rmi = path.join(tmp, 'value.rmi');
      const src = path.join(tmp, 'consumer.runelle');
      fs.writeFileSync(lib, 'module value\nexport fn answer() -> i64 { return 42 }\n');
      fs.writeFileSync(src, 'import value\nfn main() -> i64 { return answer() }\n');
      const build = spawnSync(rc6, [lib, '--lib', '--emit-rmi', rmi, '-o', lib + '.o'], {env: cliEnv, encoding: 'utf8'});
      assert.equal(build.status, 0, build.stderr);
      const check = (...args) => runCli(['check', '--keep-going', ...args]);
      const ok = check(...Array(16).fill(src), '--target', 'x64-elf', '--import-rmi', rmi);
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(ok.stdout + ok.stderr, '');
      assert.equal(check(src).status, 2);
      assert.equal(check('--lib', lib).status, 0);
      for (const args of [[], Array(17).fill(src), [src, '--keep-going'], [src, '--wasm-input'], [src, '--bad']]) {
        const refusal = check(...args);
        assert.equal(refusal.status, 1);
        assert.equal(refusal.stdout, '');
        assert.ok(!refusal.stderr.includes('consumer.runelle'));
      }
      for (const flag of ['-o', '--emit-rmi', '--emit-exe', '--c-abi']) {
        const out = path.join(tmp, 'preserve');
        fs.writeFileSync(out, 'original');
        const result = spawnSync(rc6, ['--diagnose', lib, '--lib', flag, out], {env: cliEnv, encoding: 'utf8'});
        assert.equal(result.status, 2);
        assert.equal(result.stdout, '');
        assert.equal(fs.readFileSync(out, 'utf8'), 'original');
      }
    });

    await t.test('Native debugger locations and trap frames survive both optimization modes', () => {
      const src = path.join(tmp, 'divide.runelle');
      const text = [
        'fn divide(x: i64) -> i64 {', '  let a = 40 + 2', '  return a / x', '}',
        'fn middle(n: i64) -> i64 {', '  return divide(n)', '}',
        'fn main() -> i64 {', '  return middle(0)', '}', '',
      ].join('\n');
      fs.writeFileSync(src, text);
      const other = path.join(tmp, 'private-folder');
      fs.mkdirSync(other);
      const copy = path.join(other, path.basename(src));
      fs.writeFileSync(copy, text);
      const plain = runCli(['run', src]);
      assert.equal(plain.status, 3);
      assert.equal(plain.stderr, '');
      const obj = path.join(tmp, 'locations.o');
      const exe = path.join(tmp, 'locations');
      for (const mode of [[], ['-O0']]) {
        const args = ['-g', ...mode];
        const trap = runCli(['run', src, ...args]);
        assert.equal(trap.status, 3, trap.stderr);
        assert.equal(trap.stderr, 'trap 3\n  at divide divide.runelle:3:12\n  at middle divide.runelle:6:10\n  at main divide.runelle:9:10\n');
        for (const target of ['x64-elf', 'arm64-elf', 'arm64-macho', 'win64-coff']) {
          const build = (file) => {
            const r = runCli(['build', file, ...args, '--target', target, '-o', obj]);
            assert.equal(r.status, 0, r.stderr);
            return fs.readFileSync(obj);
          };
          const bytes = build(src);
          assert.ok(bytes.equals(build(copy)), target);
          assert.ok(!bytes.includes(tmp) && !bytes.includes('private-folder'));
          assert.ok(bytes.includes('divide.runelle'));
          if (target === 'win64-coff') {
            assert.equal(checkWinFrames(bytes).length, 3);
            // Mutations are only passed to the structural checker.
            const header = 20 + (bytes.readUInt16LE(2) - 3) * 40;
            const x = bytes.readUInt32LE(header + 20);
            const rel = bytes.readUInt32LE(header + 40 + 24);
            for (const bad of [x, x + 1, x + 2, x + 4, rel + 8]) {
              const damaged = Buffer.from(bytes);
              damaged[bad] ^= 1;
              assert.throws(() => checkWinFrames(damaged));
            }
          }
          if (target === 'arm64-macho') checkCompactFrames(bytes, 3);
          if (target.endsWith('-elf')) {
            const lines = execFileSync('readelf', ['--debug-dump=decodedline', obj], { encoding: 'utf8', env: CLEAN_ENV });
            for (const n of [3, 6, 9]) assert.match(lines, new RegExp('divide\\.runelle\\s+' + n + '\\s+0x'));
          } else assert.ok(bytes.includes(target === 'win64-coff' ? '.debug$S' : '__debug_line'));
        }
        const linked = runCli(['build', src, ...args, '-o', exe]);
        assert.equal(linked.status, 0, linked.stderr);
        assert.ok(!fs.readFileSync(exe).includes(tmp));
        if (process.env.RUNELLE_TEST_GDB) {
          const session = spawnSync(process.env.RUNELLE_TEST_GDB, [
            '-nx', '-batch', '-iex', 'set auto-load off', '-ex', 'set disable-randomization off',
            '-ex', 'break divide.runelle:3', '-ex', 'run', '-ex', 'bt', '-ex', 'continue', exe,
          ], { cwd: tmp, encoding: 'utf8', timeout: 30000 });
          assert.equal(session.status, 0, session.stderr);
          assert.match(session.stdout, /#0\s+.*divide .*divide\.runelle:3[\s\S]*#1\s+.*middle .*divide\.runelle:6[\s\S]*#2\s+.*main .*divide\.runelle:9/);
          assert.match(session.stdout, /exited with code 03/);
        }
        for (const [stmt, status, col] of [['geis 0 return 0', 2, 3], ['return 9223372036854775807 + 1', 3, 30]]) {
          const edge = path.join(tmp, 'edge.runelle');
          fs.writeFileSync(edge, 'fn main() -> i64 {\n  ' + stmt + '\n}\n');
          const result = runCli(['run', edge, ...args]);
          assert.equal(result.status, status);
          assert.equal(result.stderr, 'trap ' + status + '\n  at main edge.runelle:2:' + col + '\n');
        }
      }
    });

    await t.test('C runtime failure maps the external return PC and preserves exit status', () => {
      const src = path.join(tmp, 'runtime.runelle');
      for (const [make, use, status] of [['r6_alloc', 'r6_get8', 2], ['r6_atomic_new', 'r6_atomic_add', 3]]) {
        const signature = status === 2 ? 'u64' : 'i64';
        const init = status === 2 ? '1u64' : '9223372036854775807';
        fs.writeFileSync(src, [
          'extern fn ' + make + '(x: ' + signature + ') -> Handle',
          'extern fn ' + use + '(h: Handle, n: ' + signature + ') -> i64',
          'fn main() -> i64 {', '  let h = ' + make + '(' + init + ')',
          '  return ' + use + '(h, 1)', '}', '',
        ].join('\n'));
        for (const mode of [[], ['-g'], ['-O0', '-g']]) {
          const run = runCli(['run', src, ...mode]);
          assert.equal(run.status, status, run.stderr);
          assert.equal(run.stdout, '');
          const glibc = process.report.getReport().header.glibcVersionRuntime;
          assert.equal(run.stderr, glibc && mode.length ? 'trap ' + status + '\n  at main runtime.runelle:5:10\n' : '');
        }
      }
    });

    await t.test('Allocator debug ranges include spill slots and exclude stale values', () => {
      const src = path.join(tmp, 'live.runelle');
      const vars = Array.from({ length: 18 }, (_, i) => 'v' + i);
      const text = [
        'fn many(x: i64) -> i64 {',
        ...vars.map((name, i) => '  let ' + name + ' = x + ' + (i + 1)),
        '  let unused = 123', '  return ' + vars.join(' + '), '}',
        'fn main() -> i64 { return many(5) - 261 }', '',
      ].join('\n');
      fs.writeFileSync(src, text);
      for (const mode of [[], ['-O0']]) {
        const exe = path.join(tmp, 'live');
        const build = runCli(['build', src, '-g', ...mode, '-o', exe]);
        assert.equal(build.status, 0, build.stderr);
        const loc = execFileSync('readelf', ['--debug-dump=loc', exe], { encoding: 'utf8', env: CLEAN_ENV });
        assert.match(loc, /DW_OP_breg6 .*-\d+/);
        assert.match(loc, /DW_OP_reg\d+/);
        if (process.env.RUNELLE_TEST_GDB) {
          const session = execFileSync(process.env.RUNELLE_TEST_GDB, [
            '-nx', '-batch', '-iex', 'set auto-load off', '-ex', 'set disable-randomization off',
            '-ex', 'tbreak live.runelle:21', '-ex', 'run', '-ex', 'info locals', '-ex', 'continue', exe,
          ], { cwd: tmp, encoding: 'utf8', timeout: 30000 });
          for (const [i, name] of vars.entries()) assert.match(session, new RegExp('^' + name + ' = ' + (i + 6) + '$', 'm'));
          assert.match(session, /unused = <optimized out>/);
          assert.match(session, /exited normally/);
        }
      }
    });

    const scopeFile = path.join(tmp, 'scope.runelle');
    fs.writeFileSync(scopeFile, `program
extern fn r6_write_byte(n: i64) -> i64
struct Pair { left: i64, right: i64 }
fn cleanup(n: i64) -> i64 {
  return r6_write_byte(n)
}
fn select(x: i64) -> i64 {
  let mut total = x + 1
  let pair = Pair { left: x + 4, right: x + 7 }
  if x > 3 {
    defer cleanup(65)
    total = total + pair.left
  } else {
    defer cleanup(66)
    total = total + pair.right
  }
  return total + x + pair.left + pair.right
}
fn empty() {}
fn main() -> i64 {
  empty()
  return select(5) + select(2) - 70
}
`);
    await t.test('Scope exits retain defer origins and inspectable scalar homes', () => {
      const exe = path.join(tmp, 'scope');
      for (const mode of [[], ['-O0']]) {
        const r = runCli(['build', scopeFile, '-g', ...mode, '-o', exe]);
        assert.equal(r.status, 0, r.stderr);
        const opts = { cwd: tmp, timeout: 30000, encoding: 'utf8' };
        assert.equal(execFileSync(exe, [], opts), 'AB');
        const info = execFileSync('readelf', ['-wi', exe], opts);
        assert.match(info, /DW_TAG_formal_parameter[\s\S]*pair\$left[\s\S]*pair\$right/);
        const frames = execFileSync('readelf', ['-wf', exe], opts).split('Contents of the .debug_frame section:')[1];
        assert.match(frames, /DW_CFA_def_cfa_register: r6/);
        // An empty function must never inherit a prior function's PC.
        const ranges = Array.from(frames.matchAll(/FDE cie=.* pc=([a-f0-9]+)\.\.([a-f0-9]+)/g), m =>
          [parseInt(m[1], 16), parseInt(m[2], 16)]);
        assert.equal(ranges.length, 4);
        for (const [i, [lo, hi]] of ranges.entries()) assert.ok(lo < hi && (!i || ranges[i - 1][1] <= lo));
        for (const [path, lldb] of [[process.env.RUNELLE_TEST_GDB, false], [process.env.RUNELLE_TEST_LLDB_BIN, true]]) {
          if (!path) continue;
          const inspect = lldb ? 'frame variable' : 'info locals';
          const cmds = ['b scope.runelle:12', 'b scope.runelle:15', 'run', inspect, 'next', inspect, 'step', 'bt',
            'continue', inspect, 'next', inspect, 'step', 'bt', 'continue'];
          const init = lldb ? ['-x', '-b', '-o', 'settings set target.disable-aslr false']
            : ['-nx', '-batch', '-iex', 'set auto-load off', '-ex', 'set disable-randomization off'];
          const session = execFileSync(path, [...init, ...cmds.flatMap(c => [lldb ? '-o' : '-ex', c]), exe], opts);
          assert.deepEqual(Array.from(session.matchAll(/total = (\d+)/g), m => +m[1]), [6, 15, 3, 12]);
          assert.match(session, /pair\$left = 9[\s\S]*pair\$right = 12[\s\S]*pair\$left = 6[\s\S]*pair\$right = 9/);
          for (const [arg, n, line] of [[5, 65, 11], [2, 66, 14]]) {
            assert.match(session, new RegExp('#0:?[ ]+.*cleanup ?\\(n=' + n + '\\).*scope.runelle:5'));
            assert.match(session, new RegExp('#1.*select ?\\(x=' + arg + '\\).*scope.runelle:' + line));
          }
          assert.match(session, /exited normally|exited with status = 0/);
        }
      }
    });

    await t.test('Copied cleanup faults retain origins and loop-local homes stay unavailable', () => {
      const src = path.join(tmp, 'exit.runelle');
      const obj = path.join(tmp, 'exit.o');
      for (const exit of ['break', 'continue', 'return x']) {
        fs.writeFileSync(src, `fn bad(x: i64) -> i64 {
  return 5 / x
}
fn main() -> i64 {
  let mut x = 1
  while x > 0 {
    defer bad(0)
    let mut inner = x - 1 x = inner
    ${exit}
  }
  return x
}
`);
        for (const mode of [[], ['-O0']]) {
          const r = runCli(['run', src, '-g', ...mode]);
          assert.equal(r.status, 3, r.stderr);
          assert.equal(r.stderr, 'trap 3\n  at bad exit.runelle:2:12\n  at main exit.runelle:7:5\n');
          const build = runCli(['build', src, '-g', ...mode, '--target', 'x64-elf', '-o', obj]);
          assert.equal(build.status, 0, build.stderr);
          const info = execFileSync('readelf', ['-wi', obj], { encoding: 'utf8', env: CLEAN_ENV });
          const variable = info.slice(info.indexOf('DW_TAG_variable'));
          assert.match(variable, /DW_AT_name\s+: x/);
          const [outer, inner] = variable.split('DW_TAG_variable').slice(1);
          assert.match(inner, /DW_AT_name\s+: inner/);
          assert.doesNotMatch(inner, /DW_AT_location/);
          if (exit === 'return x') assert.doesNotMatch(outer, /DW_AT_location/);
          else assert.match(outer, /DW_AT_location/);
        }
      }
    });

    // Pinned tool directory is optional. A normal test run still checks all
    // four native objects above. Foreign link products are inspected only.
    if (process.env.RUNELLE_TEST_LLVM) {
      await t.test('Cross-link CodeView/PDB and Mach-O/dSYM with native LLVM tools', () => {
        const tool = (name, ...args) => execFileSync(path.join(process.env.RUNELLE_TEST_LLVM, name), args, {
          cwd: tmp, timeout: 30000, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
        });
        const src = path.join(tmp, 'trace.runelle');
        fs.writeFileSync(src, 'fn inc(x: i64) -> i64 {\n  let value = x + 1\n  return value + 2\n}\nfn main() -> i64 {\n  return inc(1)\n}\n');
        // Only supply the Windows import descriptor. The cross-link has no
        // executable runtime implementation and is never launched.
        fs.writeFileSync(path.join(tmp, 'rt.def'), 'LIBRARY rt6.dll\nEXPORTS\nr6_abort\nr6_write_byte\n');
        tool('llvm-dlltool', '-m', 'i386:x86-64', '-d', 'rt.def', '-l', 'rt.lib');
        for (const mode of [[], ['-O0']]) {
          for (const [target, file] of [['win64-coff', 't.obj'], ['arm64-macho', 'm.o'], ['arm64-elf', 'a.o'], ['x64-elf', 'x.o']]) {
            const r = runCli(['build', src, '-g', ...mode, '--target', target, '-o', path.join(tmp, file)]);
            assert.equal(r.status, 0, r.stderr);
            if (target !== 'win64-coff') tool('llvm-dwarfdump', '--verify', file);
          }
          assert.match(tool('llvm-readobj', '--codeview', 't.obj'), /LineNumberStart: 6/);
          tool('lld-link', '/entry:runelle_stage6_entry', '/nodefaultlib', '/subsystem:console', '/debug:full',
            '/pdb:t.pdb', '/pdbaltpath:t.pdb', '/pdbsourcepath:C:\\src', 't.obj', 'rt.lib');
          const pdb = tool('llvm-pdbutil', 'dump', '-l', '--files', '--symbols', 't.pdb');
          assert.match(pdb, /trace\.runelle[\s\S]*\b2 0+[\dA-F]+[\s\S]*\b6 0+[\dA-F]+/);
          assert.match(pdb, /S_GPROC32 .*inc/);
          assert.match(pdb, /S_LOCAL .*value[\s\S]*S_DEFRANGE_REGISTER/);
          const loop = path.join(__dirname, 'fixtures', 'stage6-debug-loop.runelle');
          for (const target of ['x64-elf', 'arm64-elf', 'arm64-macho', 'win64-coff']) {
            const file = 'loop.obj';
            const built = runCli(['build', loop, '-g', ...mode, '--target', target, '-o', path.join(tmp, file)]);
            assert.equal(built.status, 0, built.stderr);
            const bytes = fs.readFileSync(path.join(tmp, file));
            assert.ok(!bytes.includes(REPO_ROOT));
            for (const lane of ['p$a', 'p$b', 'q$a', 'q$b']) assert.ok(bytes.includes('state$box$' + lane));
            if (target === 'win64-coff') {
              tool('lld-link', '/entry:runelle_stage6_entry', '/nodefaultlib', '/subsystem:console', '/debug:full',
                '/pdb:l.pdb', '/out:l.exe', '/pdbaltpath:l.pdb', '/pdbsourcepath:C:\\src', file, 'rt.lib');
              assert.match(tool('llvm-pdbutil', 'dump', '--symbols', 'l.pdb'), /state\$box\$q\$b[\s\S]*S_DEFRANGE_REGISTER/);
              const mixed = path.join(__dirname, 'fixtures', 'stage6-debug-windows.runelle');
              const win = runCli(['build', mixed, '-g', ...mode, '--target', target, '-o', path.join(tmp, 'mixed.obj')]);
              assert.equal(win.status, 0, win.stderr);
              const frames = checkWinFrames(fs.readFileSync(path.join(tmp, 'mixed.obj')));
              assert.deepEqual(frames.map(f => f.exits.length), [1, 2, 1]);
              tool('lld-link', '/entry:runelle_stage6_entry', '/nodefaultlib', '/subsystem:console',
                '/out:mixed.exe', 'mixed.obj', 'rt.lib');
              const unwind = tool('llvm-readobj', '--unwind', 'mixed.exe');
              const linked = [...unwind.matchAll(/StartAddress: .*?\(0x([\da-f]+)\)\s+EndAddress: .*?\(0x([\da-f]+)\)/gi)]
                .map(m => [parseInt(m[1], 16), parseInt(m[2], 16)]);
              const code = tool('llvm-objdump', '-d', 'mixed.exe');
              const origin = parseInt(code.match(/^\s*([\da-f]+):/im)[1], 16);
              assert.deepEqual(linked, frames.map(f => [origin + f.start, origin + f.end]));
              const ret = [...code.matchAll(/^\s*([\da-f]+):.*\bretq?\s*$/gim)].map(m => parseInt(m[1], 16) - origin);
              assert.deepEqual(ret.slice(1), frames.flatMap(f => f.exits));
              assert.match(unwind, /SAVE_XMM128 reg=XMM15[\s\S]*SAVE_NONVOL reg=RBX/);
              continue;
            }
            tool('llvm-dwarfdump', '--verify', file);
            if (target === 'arm64-macho') {
              const frames = checkCompactFrames(bytes, 4);
              assert.match(tool('llvm-dwarfdump', '--debug-info', file), /DW_AT_comp_dir\s+\("\."\)/);
              tool('ld64.lld', '-arch', 'arm64', '-platform_version', 'macos', '11', '11', '-oso_prefix', tmp + '/',
                '-dylib', '-undefined', 'dynamic_lookup', '-o', 'loop.dylib', file);
              const unwind = tool('llvm-objdump', '--unwind-info', 'loop.dylib');
              const entries = Array.from(unwind.matchAll(/function offset=0x([\da-f]+), encoding\[\d+\]=0x([\da-f]+)/gi),
                m => ({pc: parseInt(m[1], 16), encoding: parseInt(m[2], 16)}));
              const origin = parseInt(tool('llvm-nm', 'loop.dylib').match(/([\da-f]+) T _runelle_stage6_entry/i)[1], 16);
              for (const frame of frames) {
                // Adjacent identical unwind rows may be coalesced by ld64.
                for (const pc of [frame.start, frame.end - 4]) {
                  assert.equal(entries.findLast(e => e.pc <= origin + pc)?.encoding, frame.encoding);
                }
              }
              tool('dsymutil', 'loop.dylib', '-o', 'loop.dSYM');
              tool('llvm-dwarfdump', '--verify', 'loop.dSYM');
              assert.match(tool('llvm-dwarfdump', '--debug-info', 'loop.dSYM'),
                /"state\$box\$q\$b"\)\s+DW_AT_type[^\n]+\s+DW_AT_location/);
              const pressure = path.join(__dirname, 'fixtures', 'stage6-debug-pressure.runelle');
              const build = runCli(['build', pressure, '-g', ...mode, '--target', target, '-o', path.join(tmp, 'pressure.o')]);
              assert.equal(build.status, 0, build.stderr);
              assert.equal(checkCompactFrames(fs.readFileSync(path.join(tmp, 'pressure.o')), 3)[1].encoding, 0x0400001f);
              const elf = runCli(['build', pressure, '-g', ...mode, '--target', 'arm64-elf', '-o', path.join(tmp, 'pressure.elf')]);
              assert.equal(elf.status, 0, elf.stderr);
              tool('llvm-dwarfdump', '--verify', 'pressure.elf');
              assert.match(tool('llvm-dwarfdump', '--debug-frame', 'pressure.elf'), /W28=\[CFA-96\][\s\S]*W28=same/);
              continue;
            }
            const arm = target === 'arm64-elf';
            const dump = tool('llvm-dwarfdump', '--debug-frame', file);
            const fdes = Array.from(dump.matchAll(/ FDE .* pc=([\da-f]+)\.+([\da-f]+)/g), m =>
              [parseInt(m[1], 16), parseInt(m[2], 16)]);
            assert.equal(fdes.length, 4);
            const rows = new Map(Array.from(dump.matchAll(/^\s*0x([\da-f]+): CFA=(.+)$/gm), m => [parseInt(m[1], 16), m[2]]));
            const entry = arm ? /^WSP:.*W29=same, W30=same/ : /^RSP\+8:.*RBP=same.*RIP=\[CFA-8\]/;
            const body = arm ? /^W29\+16:/ : /^RBP\+16:/;
            const instructions = tool('llvm-objdump', '-d', file);
            const returns = Array.from(instructions.matchAll(/^\s*([\da-f]+):.*\bretq?\s*$/gm), m => parseInt(m[1], 16));
            for (const [lo, hi] of fdes) {
              assert.match(rows.get(lo), entry);
              assert.match(rows.get(lo + (arm ? 4 : 1)), arm ? /^WSP\+16:/ : /^RSP\+16:/);
              assert.match(rows.get(lo + (arm ? 8 : 4)), body);
              const exits = returns.filter(pc => pc >= lo && pc < hi);
              assert.ok(exits.length);
              for (const pc of exits) {
                const restore = rows.get(pc - (arm ? 4 : 1));
                assert.match(restore, body);
                assert.doesNotMatch(restore, /\[CFA-(?:2[4-9]|[3-9]\d)\]/);
                assert.match(rows.get(pc), entry);
                const next = pc + (arm ? 4 : 1);
                if (next < hi) assert.match(rows.get(next), body);
              }
            }
          }
          const scoped = runCli(['build', scopeFile, '-g', ...mode,
            '--target', 'win64-coff', '-o', path.join(tmp, 'scope.obj')]);
          assert.equal(scoped.status, 0, scoped.stderr);
          tool('lld-link', '/entry:runelle_stage6_entry', '/nodefaultlib', '/subsystem:console', '/debug:full',
            '/pdb:s.pdb', '/out:s.exe', '/pdbaltpath:s.pdb', '/pdbsourcepath:C:\\src', 'scope.obj', 'rt.lib');
          const locals = tool('llvm-pdbutil', 'dump', '--symbols', 's.pdb');
          for (const name of ['total', 'pair$left', 'pair$right']) assert.ok(locals.includes(name));
          assert.match(locals, /S_LOCAL .*x[\s\S]*param[\s\S]*S_DEFRANGE_REGISTER/i);
          tool('ld64.lld', '-arch', 'arm64', '-platform_version', 'macos', '11', '11', '-oso_prefix', tmp + '/',
            '-dylib', '-undefined', 'dynamic_lookup', '-o', 'm.dylib', 'm.o');
          tool('dsymutil', 'm.dylib', '-o', 'm.dSYM');
          tool('llvm-dwarfdump', '--verify', 'm.dSYM');
          assert.match(tool('llvm-dwarfdump', '--debug-info', 'm.dSYM'), /DW_TAG_subprogram[\s\S]*"inc"[\s\S]*DW_TAG_variable[\s\S]*"value"[\s\S]*DW_AT_location/);
          for (const file of ['m.dylib', 'm.dSYM/Contents/Resources/DWARF/m.dylib', 't.exe', 't.pdb', 's.exe', 's.pdb', 'l.exe', 'l.pdb']) {
            const bytes = fs.readFileSync(path.join(tmp, file));
            for (const prefix of [tmp, tmp.replaceAll('/', '\\')]) {
              assert.ok(!bytes.includes(prefix) && !bytes.includes(Buffer.from(prefix, 'utf16le')), file);
            }
          }
        }
      });
    }

    await t.test('2. runelle2 --version, --help, rmi-hash, check, build & run end-to-end', () => {
      // --version
      const ver = runCli(['--version']);
      assert.equal(ver.status, 0, ver.stderr);
      assert.equal(ver.stdout.trim(), 'runelle 2.0.0-stage6');

      // --help
      const help = runCli(['--help']);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /runelle 2\.0\.0-stage6/);
      assert.match(help.stdout, /\bbuild\b/);
      assert.match(help.stdout, /\brun\b/);
      assert.match(help.stdout, /\bcheck\b/);
      assert.match(help.stdout, /\brmi-hash\b/);

      // unknown command fails cleanly with stderr
      const badCmd = runCli(['no-such-cmd']);
      assert.equal(badCmd.status, 1);
      assert.match(badCmd.stderr, /unknown command/);

      // Prepare library + consumer program
      const cliWork = path.join(tmp, 'cli_work');
      fs.mkdirSync(cliWork, { recursive: true });
      const depSrc = path.join(cliWork, 'math_dep.runelle');
      const depObj = path.join(cliWork, 'math_dep.o');
      const depRmi = path.join(cliWork, 'math_dep.rmi');
      fs.writeFileSync(depSrc, `module math_dep
export fn triple_plus(x: i64) -> i64 {
  return x * 3i64 + 1i64
}
`);

      // build --lib --emit-rmi -o
      const bLib = runCli(['build', depSrc, '--lib', '--emit-rmi', depRmi, '-o', depObj]);
      assert.equal(bLib.status, 0, `build --lib failed: ${bLib.stderr}`);
      assert.ok(fs.existsSync(depObj), 'expected math_dep.o');
      assert.ok(fs.existsSync(depRmi), 'expected math_dep.rmi');

      // rmi-hash matches RMI1 file HASH line & supports -o
      const parsedRmi = parseRmiFile(depRmi);
      const rh = runCli(['rmi-hash', depRmi]);
      assert.equal(rh.status, 0, `rmi-hash failed: ${rh.stderr}`);
      assert.match(rh.stdout.trim(), /^[0-9a-f]{16}$/);
      assert.equal(rh.stdout.trim(), parsedRmi.hash);

      const hashOut = path.join(cliWork, 'math_dep.hash');
      const rhOut = runCli(['rmi-hash', depRmi, '-o', hashOut]);
      assert.equal(rhOut.status, 0, rhOut.stderr);
      assert.equal(fs.readFileSync(hashOut, 'utf8').trim(), parsedRmi.hash);

      // rmi-hash rejects non-RMI1 file
      const badRmi = path.join(cliWork, 'not_rmi.txt');
      fs.writeFileSync(badRmi, 'NOT_RMI\nHASH 0000000000000000\n');
      const rhBad = runCli(['rmi-hash', badRmi]);
      assert.notEqual(rhBad.status, 0);

      // Consumer app using --import-rmi & CLI args
      const appSrc = path.join(cliWork, 'app.runelle');
      fs.writeFileSync(appSrc, `program
import math_dep
extern fn r6_argc() -> i64
extern fn r6_argv(i: i64) -> Handle
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_free(h: Handle) -> i64

fn main() -> i64 {
  r6_print_i64(triple_plus(13i64))
  let ac: i64 = r6_argc()
  r6_print_i64(ac - 1i64)
  let mut i: i64 = 1i64
  while i < ac {
    let a: Handle = r6_argv(i)
    r6_print_str(a)
    r6_free(a)
    i = i + 1i64
  }
  return 0i64
}
`);

      // check (valid)
      const chkOk = runCli(['check', appSrc, '--import-rmi', depRmi]);
      assert.equal(chkOk.status, 0, `check valid failed: ${chkOk.stderr}`);
      assert.ok(!fs.existsSync(path.join(cliWork, 'app.o')), 'check must discard object output');

      // check (invalid: non-exhaustive match)
      const badSrc = path.join(cliWork, 'bad_check.runelle');
      fs.writeFileSync(badSrc, `program
enum State { A, B, C }
fn f(s: State) -> i64 {
  return match s {
    State::A => 1i64,
    State::B => 2i64,
  }
}
fn main() -> i64 { return f(State::A) }
`);
      const chkBad = runCli(['check', badSrc]);
      assert.notEqual(chkBad.status, 0, 'check must reject non-exhaustive match');

      // build --emit-exe (auto-links sibling math_dep.o + runtime-stage6-vheap.o)
      const appExe = path.join(cliWork, 'app_bin');
      const bExe = runCli(['build', appSrc, '--import-rmi', depRmi, '--emit-exe', appExe]);
      assert.equal(bExe.status, 0, `build --emit-exe failed: ${bExe.stderr}`);
      assertCleanElfExe(appExe);
      const runBuilt = spawnSync(appExe, ['hello', 'stage6'], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(runBuilt.status, 0, runBuilt.stderr);
      assert.deepEqual(runBuilt.stdout.trim().split('\n'), ['40', '2', 'hello', 'stage6']);

      // build -o <exe> (native executable directly via -o without .o suffix)
      const appExe2 = path.join(cliWork, 'app_bin_o');
      const bExe2 = runCli(['build', appSrc, '--import-rmi', depRmi, '-o', appExe2]);
      assert.equal(bExe2.status, 0, `build -o <exe> failed: ${bExe2.stderr}`);
      assertCleanElfExe(appExe2);
      const runBuilt2 = spawnSync(appExe2, ['direct'], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(runBuilt2.status, 0, runBuilt2.stderr);
      assert.deepEqual(runBuilt2.stdout.trim().split('\n'), ['40', '1', 'direct']);

      // build cross-target objects (--target arm64-elf, --target win64-coff)
      const a64Obj = path.join(cliWork, 'math_dep.arm64.o');
      const bA64 = runCli(['build', depSrc, '--lib', '--target', 'arm64-elf', '-o', a64Obj]);
      assert.equal(bA64.status, 0, bA64.stderr);
      const a64Buf = fs.readFileSync(a64Obj);
      assert.equal(a64Buf.subarray(0, 4).toString('binary'), '\x7fELF');
      assert.equal(a64Buf.readUInt16LE(18), 183, 'expected EM_AARCH64 (183)');

      const w64Obj = path.join(cliWork, 'math_dep.obj');
      const bW64 = runCli(['build', depSrc, '--lib', '--target', 'win64-coff', '-o', w64Obj]);
      assert.equal(bW64.status, 0, bW64.stderr);
      assert.equal(fs.readFileSync(w64Obj).readUInt16LE(0), 0x8664, 'expected AMD64 COFF');

      // run <src.runelle> [-- args...]
      const rCmd = runCli(['run', appSrc, '--import-rmi', depRmi, '--', 'alpha', 'beta', '42']);
      assert.equal(rCmd.status, 0, `run failed: ${rCmd.stderr}`);
      assert.deepEqual(rCmd.stdout.trim().split('\n'), ['40', '3', 'alpha', 'beta', '42']);

      // run propagates non-zero exit code from user program
      const rcSrc = path.join(cliWork, 'ret7.runelle');
      fs.writeFileSync(rcSrc, 'program\nfn main() -> i64 { return 7i64 }\n');
      const r7 = runCli(['run', rcSrc]);
      assert.equal(r7.status, 7, `expected exit code 7 from run, got ${r7.status}`);

      // Sibling auto-discovery without RUNELLE_RC6 / RUNELLE_RT6 env vars
      const sibDir = path.join(tmp, 'sibling_bin');
      fs.mkdirSync(sibDir, { recursive: true });
      const sibCli = path.join(sibDir, 'runelle2');
      fs.copyFileSync(cliBin, sibCli);
      fs.copyFileSync(rc6, path.join(sibDir, 'rc6_3'));
      fs.copyFileSync(rt6Obj, path.join(sibDir, 'runtime-stage6-vheap.o'));
      fs.chmodSync(sibCli, 0o755);
      fs.chmodSync(path.join(sibDir, 'rc6_3'), 0o755);
      // Check installed sibling dispatch and implicit target-specific extensions.
      const inputSrc=path.join(REPO_ROOT,'tools/stage6/wasm-kit/input.runelle');
      const inputOut=path.join(tmp,'input.wasm');
      const inputArgs=['--target','wasm32','--wasm-input'];
      const opts={env:{...CLEAN_ENV,TMPDIR:tmp},cwd:tmp,timeout:10000};
      for (const cmd of ['check','build']) {
        const tail=cmd==='build'?['-o',inputOut]:[];
        execFileSync(sibCli,[cmd,inputSrc,...inputArgs,...tail],opts);
        for (const flags of [['--target','wasm32'],[...inputArgs,'--wasm-input'],
          ['--target','ptx','--wasm-input'],['--target','spirv','--wasm-input'],['--wasm-input']]) {
          const r=spawnSync(sibCli,[cmd,inputSrc,...flags,...tail],opts);
          assert.equal(r.status,flags.length===2?2:1,String(r.stderr));
        }
      }
      assert.deepEqual(fs.readFileSync(inputOut),execFileSync(rc6,[inputSrc,...inputArgs],opts));
      const fixture = path.join(tmp,'compute.runelle');
      fs.copyFileSync(path.join(REPO_ROOT,'tools/stage6/ptx-kit/score.runelle'),fixture);
      for (const [target,extension] of [['wasm32','wasm'],['ptx','ptx'],['spirv','spv']]) {
        const options = { env: { ...CLEAN_ENV, TMPDIR: tmp }, cwd: tmp, timeout: 10000 };
        for (const command of ['check','build']) {
          const result = spawnSync(sibCli,[command,'compute.runelle','--target',target],options);
          assert.equal(result.status,0,String(result.stderr));
        }
        const direct = execFileSync(rc6,[fixture,'--target',target],options);
        fs.writeFileSync(path.join(tmp,'bad.compute.runelle'),
          'extern fn outside(x:i64)->i64 export fn f(x:i64)->i64{return outside(x)}');
        for (const command of ['check','build']) {
          const r=spawnSync(sibCli,[command,'bad.compute.runelle','--target',target],options);
          assert.equal(r.status,2,String(r.stderr));
          assert.match(String(r.stderr),new RegExp(target+' requires'));
        }
        for (const opt of ['--runtime','--link-obj','--emit-rmi','--import-rmi']) {
          const r=spawnSync(sibCli,['build','compute.runelle','--target',target,opt,'unused'],options);
          assert.equal(r.status,1,String(r.stderr));
          assert.match(String(r.stderr),/direct compute targets/);
        }
        assert.deepEqual(fs.readFileSync(path.join(tmp,'compute.'+extension)),direct);
      }
      const sibRun = spawnSync(sibCli, ['run', appSrc, '--import-rmi', depRmi, '--', 'sib'], {
        env: { ...CLEAN_ENV, TMPDIR: tmp },
        encoding: 'utf8',
        timeout: 60000,
      });
      assert.equal(sibRun.status, 0, `sibling run failed: ${sibRun.stderr}`);
      assert.deepEqual(sibRun.stdout.trim().split('\n'), ['40', '1', 'sib']);
    });

    await t.test('CPair preserves nominal parameters, refuses ABI drift and requires staged host linking', () => {
      const dir = fs.mkdtempSync(path.join(tmp,'pair-'));
      const src = path.join(dir,'pair.runelle');
      const lib = path.join(dir,'pairdemo.so');
      const header = path.join(dir,'pairdemo.h');
      const cmd = ['build', src, '--emit-cdylib', lib];
      const declaration = 'struct CPair { first:i64, second:i64 }';
      const host = 'extern fn c_pair(p:CPair) -> i64';
      const identity = 'export fn first(p:CPair) -> i64 { return p.first }';
      const write = body => fs.writeFileSync(src, 'module pairs\n'+body+'\n');
      const reject = (body,stage=true) => {
        write(body);
        const result=runCli(stage ? [...cmd,'--stage-link'] : cmd);
        assert.equal(result.status,1,body+' '+result.stderr);
        assert.deepEqual(fs.readdirSync(dir),['pair.runelle']);
      };
      for (const fields of ['first:i64','second:i64,first:i64','first:i64,other:i64',
        'first:i64,second:u64','first:i64,second:Handle','first:i64,second:Bool',
        'first:i64,second:i64,third:i64','first:i64,second:Inner']) {
        reject('struct Inner { n:i64 } struct CPair { '+fields+' } '+identity);
      }
      for (const body of [
        'export fn bad(p:fn(i64)->i64) -> i64 { return p(1i64) }',
        'extern fn c_pair(p:fn(i64)->i64) -> i64 '+identity,
        'export fn bad(p:CPair) -> CPair { return p }',
        'export fn bad(p:CPair) -> i32 { return 1i32 }',
        ...['i32','u64','f32','f64','Handle','bool'].flatMap(type=>[
          'export fn bad(x:'+type+',p:CPair) -> i64 { return p.first }',
          'export fn bad(p:CPair,x:'+type+') -> i64 { return p.first }',
        ]),
        'export fn bad(x:i64,p:CPair) -> i32 { return 1i32 }',
        'export fn bad(p:CPair,x:i64) -> CPair { return p }',
        'export fn bad(x:i64,p:CPair,y:i64) -> i64 { return y }',
        'export fn bad(x:i64,y:i64,p:CPair) -> i64 { return y }',
        'export fn bad(p:CPair,x:i64,q:CPair) -> i64 { return x }',
        'struct Other { first:i64,second:i64 } export fn bad(x:i64,q:Other) -> i64 { return x }',
        'extern fn c_pair(p:CPair,x:i64) -> i64 '+identity,
        'extern fn c_pair(x:i64,p:CPair) -> i64 '+identity,
        'export fn bad(p:CPair,q:CPair,r:CPair) -> i64 { return r.first }',
        'export fn bad(p:CPair,q:CPair) -> u64 { return 1u64 }',
        'export fn bad(p:CPair,q:CPair) -> CPair { return q }',
        'export fn bad(p:CPair,q:CPair,x:i64) -> i64 { return x }',
        'export fn bad(p:CPair,q:fn(i64)->i64) -> i64 { return q(p.first) }',
        'struct Other { first:i64,second:i64 } export fn bad(p:CPair,q:Other) -> i64 { return q.first }',
        'extern fn c_pair(p:CPair,q:CPair) -> i64 '+identity,
        host+' export fn bad(p:CPair,q:CPair) -> i64 { return c_pair(p,q) }',
        'export fn pair(p:CPair) -> i64 { return p.first }',
        'export fn host_pair(p:CPair) -> i64 { return p.second }',
        'extern fn arbitrary(p:CPair) -> i64 '+identity,
        'extern fn c_pair(a:i64,b:i64) -> i64 '+identity,
        'extern fn c_pair(p:CPair) -> u64 '+identity,
        host+' '+host+' '+identity,
        host+' export fn bad() -> i64 { return c_pair(1i64,2i64) }',
        host+' struct Other { first:i64,second:i64 } fn bad(p:Other) -> i64 { return c_pair(p) } '+identity,
        host+' export fn bad(p:CPair) -> i64 { return if false { c_pair(p.first,p.second) } else { 1i64 } }',
      ]) reject(declaration+' '+body);
      reject(declaration+' '+host+' '+identity,false);
      write(declaration+' '+identity+' export fn answer() -> i64 { return 42i64 } '+
        'export fn difference(p:CPair,q:CPair) -> i64 { return p.second - q.first } '+
        'export fn bias(p:CPair,x:i64) -> i64 { return p.first + x } '+
        'export fn delta(x:i64,p:CPair) -> i64 { return x - p.second }');
      const desc = path.join(dir,'pair.abi');
      execFileSync(rc6,[src,'--lib','--c-abi',desc,'-o',path.join(dir,'pair.o')],{env:CLEAN_ENV});
      assert.deepEqual(fs.readFileSync(desc),Buffer.from(
        'R6C2\x00\x01\x02\x06first\n\x00\x02answer\n\x02\x02\x06\x06difference\n'+
        '\x02\x02\x06\x02bias\n\x02\x02\x02\x06delta\n','ascii'));
      const result=runCli(cmd);
      assert.equal(result.status,0,result.stderr);
      const api=fs.readFileSync(header,'utf8');
      assert.match(api,/rn6_first\(rn6_pair a0, int64_t \*out\)/);
      assert.match(api,/rn6_answer\(int64_t \*out\)/);
      assert.doesNotMatch(api,/rn6_host_pair/);
      const caller=path.join(dir,'call.c');
      const exe=path.join(dir,'call');
      fs.writeFileSync(caller, '#include "pairdemo.h"\nint main(void) { rn6_pair p={-42,7}; int64_t n=0; return rn6_first(p,&n) || n != -42 || rn6_answer(&n) || n != 42 || rn6_difference(p,p,&n) || n != 49 || rn6_bias(p,1,&n) || n != -41 || rn6_delta(1,p,&n) || n != -6; }\n');
      execFileSync('cc',['-std=c11','-Wall','-Wextra','-Werror',caller,lib,'-o',exe],{env:CLEAN_ENV});
      execFileSync(exe,[],{env:CLEAN_ENV});
    });

    await t.test('runelle2 build --emit-cdylib: native SysV calls, private symbols, trapped faults and closed exports', () => {
      const dir = path.join(tmp, 'cdylib with spaces');
      fs.mkdirSync(dir);
      const src = path.join(dir, 'math.runelle');
      const so = path.join(dir, 'libmath.so');
      const hdr = path.join(dir, 'math.h');
      const args = ['build', src, '--emit-cdylib', so, '--emit-header', hdr];
      const libSource = `module maths
fn internal(x: i64) -> i64 { return x + 1i64 }
export fn sum(x: i64, y: i64) -> i64 { return internal(x) + y }
export fn quot(x: i32, y: i32) -> i32 { return x / y }
export fn plus(x: u64) -> u64 { return x + 1u64 }
export fn mixed(a: i32, b: f32, c: u64, d: f64) -> f64 { return f64(a) + f64(b) + f64(c) + d }
export fn half(x: f32) -> f32 { return x * 0.5f32 }
export fn answer() -> i64 { return 42i64 }
export fn guard(x: i64) { geis(x != 0i64) return }
`;
      fs.writeFileSync(src, libSource);
      const build = runCli(args, { ...cliEnv, RUNELLE_RT6: '/missing/runtime.o' });
      assert.equal(build.status, 0, build.stderr);
      const header = fs.readFileSync(hdr, 'utf8');
      assert.match(header, /extern "C"/);
      assert.match(header, /int32_t rn6_sum\(int64_t a0, int64_t a1, int64_t \*out\);/);
      assert.doesNotMatch(header, /internal|r6i_/);
      const symbols = execFileSync('nm', ['-D', '--defined-only', so], { env: CLEAN_ENV, encoding: 'utf8' });
      assert.deepEqual(symbols.trim().split('\n').map(s => s.split(/\s+/).pop()).sort(),
        ['answer','guard','half','mixed','plus','quot','sum'].map(s => 'rn6_' + s));
      const dyn = execFileSync('readelf', ['-d', so], { env: CLEAN_ENV, encoding: 'utf8' });
      assert.doesNotMatch(dyn, /TEXTREL/);
      const caller = path.join(dir, 'call.c');
      const exe = path.join(dir, 'call');
      fs.writeFileSync(caller, `#include "math.h"
#include <assert.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stddef.h>
static void *worker(void *arg) {
  (void)arg;
  for (int i = 0; i < 100; ++i) {
    int64_t x = 9;
    assert(rn6_sum(INT64_MAX, 1, &x) == 3 && x == 9);
    assert(rn6_sum(20, 21, &x) == 0 && x == 42);
  }
  return NULL;
}
int main(void) {
  assert(dlsym(RTLD_DEFAULT, "rn6_sum") != NULL);
  assert(dlsym(RTLD_DEFAULT, "r6i_sum") == NULL);
  int64_t x = 0;
  int32_t y = 8;
  uint64_t z = 4;
  double d = 0;
  float f = 0;
  assert(rn6_answer(NULL) == 2);
  assert(rn6_answer(&x) == 0 && x == 42);
  assert(rn6_guard(0) == 2 && rn6_guard(1) == 0);
  assert(rn6_sum(9007199254740993LL, -9007199254740992LL, &x) == 0 && x == 2);
  assert(rn6_quot(INT32_MIN, -1, &y) == 3 && y == 8);
  assert(rn6_quot(3, 0, &y) == 3 && y == 8);
  assert(rn6_quot(-7, 2, &y) == 0 && y == -3);
  assert(rn6_plus(UINT64_MAX, &z) == 0 && z == 0);
  assert(rn6_mixed(-2, 0.5f, 3, 0.25, &d) == 0 && d == 1.75);
  assert(rn6_half(1.25f, &f) == 0 && f == 0.625f);
  pthread_t t;
  assert(!pthread_create(&t, NULL, worker, NULL));
  worker(NULL);
  assert(!pthread_join(t, NULL));
  return 0;
}
`);
      execFileSync('cc', ['-std=c11','-Wall','-Wextra','-Werror',caller,so,'-ldl','-pthread','-o',exe], { env: CLEAN_ENV });
      execFileSync(exe, [], { env: CLEAN_ENV, timeout: 10000 });

      const original = fs.readFileSync(so);
      for (const extra of [['-o', so], ['--target','win64-coff'], ['--lib','--emit-exe',so],
        ['--link-obj',cliObj], ['--runtime',rt6Obj], ['--emit-cdylib',so], ['--emit-header',hdr]]) {
        assert.notEqual(runCli([...args, ...extra]).status, 0, String(extra));
      }
      assert.notEqual(runCli(['build', src, '--emit-header', hdr]).status, 0);
      assert.notEqual(runCli(['build', src, '--emit-cdylib']).status, 0);
      assert.notEqual(runCli(args, { ...cliEnv, RUNELLE_CC: '/bin/false' }).status, 0);
      for (const body of [
        'fn private_fn() -> i64 { return 1i64 }',
        'import other export fn ok() -> i64 { return 1i64 }',
        'export struct Item { x: i64 } export fn ok() -> i64 { return 1i64 }',
        'export fn one() -> i64 { return 1i64 } fn one() -> i64 { return 2i64 }',
        'export fn large(' + Array.from({length:33}, (_, i) => 'x'+i+': i64').join(',') + ') -> i64 { return x0 }',
        'export fn identity(a: Handle) -> Handle { return a }',
        'struct Pair { x: i64, y: i64 } export fn flat(a: Pair) -> i64 { return a.x }',
        'extern fn host() -> i64 export fn call() -> i64 { return host() }',
        'export fn unsupported(x: Bool) -> Bool { return x }',
        'fn r6_abort(x: i64) -> i64 { return x } export fn api() -> i64 { return 1i64 }',
        'fn read(p: u64) -> i64 { return ptr_get8(p, 0u64, 1u64) } export fn api() -> i64 { return 1i64 }',
      ]) {
        fs.writeFileSync(src, 'module invalid\n' + body + '\n');
        const bad = runCli(args);
        assert.notEqual(bad.status, 0, body);
        assert.match(bad.stderr, /cdylib/);
      }
      assert.deepEqual(fs.readFileSync(so), original);
      assert.equal(fs.readFileSync(hdr, 'utf8'), header);
      assert.equal(fs.readdirSync(dir).some(s => s.startsWith('.rn6-')), false);
      fs.writeFileSync(src, 'module maths\ngrant art answer() -> i64 { return 42i64 }\n');
      // A failure to publish the second file cannot strand a fresh header
      // for the wrong .so or overwrite a previously published pair.
      assert.notEqual(runCli(['build', src, '--emit-cdylib', so]).status, 0);
      assert.equal(fs.existsSync(path.join(dir,'libmath.h')), false);
      assert.deepEqual(fs.readFileSync(so), original);
      const alt = path.join(dir,'new.so');
      assert.notEqual(runCli(['build',src,'--emit-cdylib',alt,'--emit-header',hdr]).status, 0);
      assert.equal(fs.existsSync(alt), false);
      assert.equal(fs.readFileSync(hdr,'utf8'), header);
      const spell = runCli(['build', src, '--emit-cdylib', alt]);
      assert.equal(spell.status, 0, spell.stderr);
      assert.match(fs.readFileSync(path.join(dir,'new.h'),'utf8'), /rn6_answer/);
      const stage = (target, out) => ['build',src,'--target',target,'--emit-cdylib',out,'--stage-link'];
      const dll = path.join(dir,'stage.dll');
      const win = stage('win64-coff',dll);
      const noLink = {...cliEnv,RUNELLE_CC:'/bin/false'};
      for (const invalid of [['build',src,'--stage-link'], [...win,'--stage-link'],
        win.slice(0,-1), stage('arm64-macho',dll), stage('arm64-elf',dll)]) {
        assert.notEqual(runCli(invalid).status,0);
      }
      // A collision on the third name must roll back both new files.
      fs.writeFileSync(dll+'.c','old shim');
      assert.notEqual(runCli(win,noLink).status,0);
      assert.equal(fs.readFileSync(dll+'.c','utf8'),'old shim');
      assert.equal(fs.existsSync(dll+'.obj'),false);
      assert.equal(fs.existsSync(path.join(dir,'stage.h')),false);
      fs.unlinkSync(dll+'.c');
      for (const [target,suffix] of [['win64-coff','dll'],['arm64-macho','dylib'],['arm64-elf','so']]) {
        const base = path.join(dir,target);
        const name = base+'.'+suffix;
        const built = runCli(stage(target,name),noLink);
        assert.equal(built.status,0,built.stderr);
        assert.equal(fs.existsSync(name),false);
        assert.match(fs.readFileSync(base+'.h','utf8'),/rn6_answer/);
        assert.match(fs.readFileSync(name+'.c','utf8'),/r6i_answer/);
        assert.ok(fs.readFileSync(name+(suffix==='dll'?'.obj':'.o')).includes('r6i_answer'));
        assert.notEqual(runCli(stage(target,name),noLink).status,0);
      }
      const params = Array.from({length:9},(_,i)=>'a'+i+': i64').join(', ');
      fs.writeFileSync(src,'module maths\nexport fn many('+params+') -> i64 { return a8 }\n');
      for (const [target,ext] of [['arm64-elf','so'],['arm64-macho','dylib']]) {
        assert.notEqual(runCli(stage(target,path.join(dir,'many.'+ext)),noLink).status,0);
        assert.equal(fs.existsSync(path.join(dir,'many.h')),false);
      }
      assert.equal(runCli(win,noLink).status,0);
      fs.writeFileSync(src,libSource);
      for (const sub of ['@file', '-o']) {
        fs.mkdirSync(path.join(dir, sub));
        const built = spawnSync(cliBin, ['build','math.runelle','--emit-cdylib',sub+'/lib.so'],
          { env:cliEnv, cwd:dir, encoding:'utf8', timeout:10000 });
        assert.equal(built.status, 0, built.stderr);
        assert.ok(fs.existsSync(path.join(dir,sub,'lib.so')));
      }
    });

    await t.test('3. build-graph.js 3-module DAG (base -> mid -> app): no-op skip (0/3), body-only skip downstream (1/3 + relink), ABI change cascade (3/3)', () => {
      const projDir = path.join(tmp, 'dag_proj');
      const srcDir = path.join(projDir, 'src');
      fs.mkdirSync(srcDir, { recursive: true });

      const basePath = path.join(srcDir, 'base.runelle');
      const midPath = path.join(srcDir, 'mid.runelle');
      const appPath = path.join(srcDir, 'app.runelle');
      const outExe = path.join(projDir, 'build', 'app');

      fs.writeFileSync(basePath, `module base
export struct Pair { a: i64, b: i64 }

export fn base_val(x: i64) -> i64 {
  return x * 2i64 + 5i64
}

export fn base_pair(x: i64) -> Pair {
  return Pair { a: x, b: base_val(x) }
}
`);

      fs.writeFileSync(midPath, `module mid
import base

export fn mid_calc(x: i64) -> i64 {
  let p: Pair = base_pair(x)
  return p.a + p.b + 10i64
}
`);

      fs.writeFileSync(appPath, `program
import mid
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  r6_print_i64(mid_calc(5i64))
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`);

      const manifestPath = path.join(projDir, 'runelle2.json');
      fs.writeFileSync(manifestPath, JSON.stringify({
        name: 'dag-demo',
        target: 'x64-elf',
        out: 'build/app',
        modules: [
          { name: 'app', src: 'src/app.runelle', deps: ['mid'], entry: true },
          { name: 'mid', src: 'src/mid.runelle', deps: ['base'] },
          { name: 'base', src: 'src/base.runelle', deps: [] },
        ],
      }, null, 2));

      const runGraphCli = (extraArgs = []) => {
        const r = spawnSync(process.execPath, [
          BUILD_GRAPH_JS,
          '--manifest', manifestPath,
          '--rc6', rc6,
          '--rt6', rt6Obj,
          '--json',
          ...extraArgs,
        ], { encoding: 'utf8', timeout: 60000 });
        assert.equal(r.status, 0, `build-graph.js failed (${r.status}): ${r.stderr}`);
        return JSON.parse(r.stdout);
      };

      // Initial cold build: topo order base -> mid -> app, compiles 3/3
      const b1 = runGraphCli();
      assert.deepEqual(b1.order, ['base', 'mid', 'app']);
      assert.deepEqual(b1.compiled, ['base', 'mid', 'app']);
      assert.deepEqual(b1.skipped, []);
      assert.equal(b1.relinked, true);
      assertCleanElfExe(outExe);

      const r1 = spawnSync(outExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(r1.status, 0, r1.stderr);
      // base_val(5) = 15, mid_calc(5) = 5 + 15 + 10 = 30
      assert.deepEqual(r1.stdout.trim().split('\n'), ['30', '0']);

      // Verify .runelle-cache/graph.json fields & parity with native `runelle2 rmi-hash`
      const graphJsonPath = path.join(projDir, '.runelle-cache', 'graph.json');
      assert.ok(fs.existsSync(graphJsonPath), 'expected .runelle-cache/graph.json');
      const cache1 = JSON.parse(fs.readFileSync(graphJsonPath, 'utf8'));
      const baseHash1 = cache1.modules.base.emitted_rmi_hash;
      assert.match(baseHash1, /^[0-9a-f]{16}$/);
      assert.match(cache1.modules.base.source_sha256, /^[0-9a-f]{64}$/);
      assert.deepEqual(cache1.modules.mid.dep_rmi_hashes, { base: baseHash1 });

      const nativeHash = runCli(['rmi-hash', cache1.modules.base.rmi_path]);
      assert.equal(nativeHash.status, 0, nativeHash.stderr);
      assert.equal(nativeHash.stdout.trim(), baseHash1, 'build-graph RMI hash must match native runelle2 rmi-hash');

      // (a) Clean no-op rebuild: 0/3 compiled, no relink
      const b2 = runGraphCli();
      assert.deepEqual(b2.compiled, []);
      assert.deepEqual(b2.skipped, ['base', 'mid', 'app']);
      assert.equal(b2.relinked, false);

      // (b) Body-only edit in `base`: RMI1 HASH unchanged -> ONLY `base` recompiled (1/3),
      //     `mid` & `app` skipped, relinked directly with updated behavior!
      fs.writeFileSync(basePath, `module base
export struct Pair { a: i64, b: i64 }

export fn base_val(x: i64) -> i64 {
  return x * 2i64 + 50i64
}

export fn base_pair(x: i64) -> Pair {
  return Pair { a: x, b: base_val(x) }
}
`);

      const b3 = runGraphCli();
      assert.deepEqual(b3.compiled, ['base'], 'body-only edit must compile ONLY base (1/3)');
      assert.deepEqual(b3.skipped, ['mid', 'app'], 'downstream mid & app must be skipped when base RMI HASH is unchanged');
      assert.equal(b3.modules.base.emitted_rmi_hash, baseHash1, 'base RMI1 HASH must remain unchanged on body-only edit');
      assert.equal(b3.modules.base.rmi_changed, false);
      assert.equal(b3.relinked, true, 'must relink directly after base.o changed');

      const r3 = spawnSync(outExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(r3.status, 0, r3.stderr);
      // base_val(5) = 60, mid_calc(5) = 5 + 60 + 10 = 75
      assert.deepEqual(r3.stdout.trim().split('\n'), ['75', '0']);

      // (c) ABI/signature change in `base` (without touching mid.runelle or app.runelle!):
      //     base RMI1 HASH changes -> invalidates & rebuilds mid + app downstream!
      fs.writeFileSync(basePath, `module base
export struct Pair { a: i64, b: i64 }

export fn base_val(x: i64) -> i64 {
  return x * 3i64 + 100i64
}

export fn base_pair(x: i64) -> Pair {
  return Pair { a: x, b: base_val(x) }
}

export fn base_bonus(k: i64) -> i64 {
  return k + 7i64
}
`);

      const b4 = runGraphCli();
      assert.notEqual(b4.modules.base.emitted_rmi_hash, baseHash1, 'ABI change in base must change RMI1 HASH');
      assert.equal(b4.modules.base.rmi_changed, true);
      assert.deepEqual(b4.compiled, ['base', 'mid', 'app'], 'ABI change in base must rebuild base, mid, and app (3/3)');
      assert.deepEqual(b4.skipped, []);
      assert.equal(b4.relinked, true);

      const r4 = spawnSync(outExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(r4.status, 0, r4.stderr);
      // base_val(5) = 115, mid_calc(5) = 5 + 115 + 10 = 130
      assert.deepEqual(r4.stdout.trim().split('\n'), ['130', '0']);
    });

    await t.test('4. build-graph.js CLI --module list, cross-targets, cycle detection & --stage4-compat fallback', () => {
      // Cycle detection & unknown dep validation
      assert.throws(() => topoSortModules([
        { name: 'a', src: 'a.runelle', deps: ['b'] },
        { name: 'b', src: 'b.runelle', deps: ['a'] },
      ]), /cycle/i);
      assert.throws(() => topoSortModules([
        { name: 'a', src: 'a.runelle', deps: ['missing'] },
      ]), /unknown module/i);

      // parseRmi validation
      const parsed = parseRmi('RMI1\nHASH 0123456789abcdef\nMODULE demo\nABI sysv-x64\nFN f 0 -> i64\nEND\n');
      assert.equal(parsed.hash, '0123456789abcdef');
      assert.equal(parsed.moduleName, 'demo');
      assert.throws(() => parseRmi('BAD\nHASH 0123456789abcdef\n'), /Invalid RMI1/);

      // CLI --module list + cross-targets (win64-coff, arm64-elf, arm64-macho)
      const xDir = path.join(tmp, 'xtarget_dag');
      fs.mkdirSync(xDir, { recursive: true });
      const mA = path.join(xDir, 'a.runelle');
      const mB = path.join(xDir, 'b.runelle');
      fs.writeFileSync(mA, `module a\nexport fn inc(x: i64) -> i64 { return x + 1i64 }\n`);
      fs.writeFileSync(mB, `module b\nimport a\nexport fn inc2(x: i64) -> i64 { return inc(inc(x)) }\n`);

      for (const tgt of ['win64-coff', 'arm64-elf', 'arm64-macho']) {
        const res = buildGraph({
          modules: [
            { name: 'a', src: mA, deps: [] },
            { name: 'b', src: mB, deps: ['a'] },
          ],
          target: tgt,
          cacheDir: path.join(xDir, `cache-${tgt}`),
          rc6,
          rt6: rt6Obj,
        });
        assert.deepEqual(res.compiled, ['a', 'b']);
        assert.equal(res.relinked, false);
        const buf = fs.readFileSync(res.objects.b);
        if (tgt === 'win64-coff') assert.equal(buf.readUInt16LE(0), 0x8664);
        if (tgt === 'arm64-elf') assert.equal(buf.readUInt16LE(18), 183);
        if (tgt === 'arm64-macho') assert.equal(buf.readUInt32LE(0), 0xfeedfacf);

        // Second cross-target run skips 2/2
        const res2 = buildGraph({
          modules: [
            { name: 'a', src: mA, deps: [] },
            { name: 'b', src: mB, deps: ['a'] },
          ],
          target: tgt,
          cacheDir: path.join(xDir, `cache-${tgt}`),
          rc6,
          rt6: rt6Obj,
        });
        assert.deepEqual(res2.compiled, []);
        assert.deepEqual(res2.skipped, ['a', 'b']);
      }

      // --stage4-compat fallback test (zero-arg Stage-4 program via CLI --module)
      const s4Dir = path.join(tmp, 's4_compat_dag');
      fs.mkdirSync(s4Dir, { recursive: true });
      const s4Lib = path.join(s4Dir, 's4lib.runelle');
      const s4Main = path.join(s4Dir, 's4main.runelle');
      const s4Out = path.join(s4Dir, 's4app');
      fs.writeFileSync(s4Lib, `fn helper(x: Int) -> Int {\n  return x * 6\n}\n`);
      fs.writeFileSync(s4Main, `fn main() -> Int {\n  let v: Int = helper(7)\n  write(48 + (v / 10))\n  write(48 + (v % 10))\n  write(10)\n  return 0\n}\n`);

      const s4Cache = path.join(s4Dir, '.runelle-cache');
      const s4Cmd1 = spawnSync(process.execPath, [
        BUILD_GRAPH_JS,
        '--stage4-compat',
        '--module', `s4lib=${s4Lib}`,
        '--module', `s4main=${s4Main}:s4lib`,
        '--entry', 's4main',
        '--cache-dir', s4Cache,
        '-o', s4Out,
        '--json',
      ], { encoding: 'utf8', timeout: 120000 });
      assert.equal(s4Cmd1.status, 0, `stage4-compat build failed: ${s4Cmd1.stderr}`);
      const s4Res1 = JSON.parse(s4Cmd1.stdout);
      assert.equal(s4Res1.mode, 'stage4-compat');
      assert.deepEqual(s4Res1.compiled, ['s4lib', 's4main']);
      assert.equal(s4Res1.relinked, true);

      const s4Run = spawnSync(s4Out, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 15000 });
      assert.equal(s4Run.status, 0, s4Run.stderr);
      assert.equal(s4Run.stdout.trim(), '42');

      // Second stage4-compat build skips compilation & relink
      const s4Cmd2 = spawnSync(process.execPath, [
        BUILD_GRAPH_JS,
        '--stage4-compat',
        '--module', `s4lib=${s4Lib}`,
        '--module', `s4main=${s4Main}:s4lib`,
        '--entry', 's4main',
        '--cache-dir', s4Cache,
        '-o', s4Out,
        '--json',
      ], { encoding: 'utf8', timeout: 120000 });
      assert.equal(s4Cmd2.status, 0, s4Cmd2.stderr);
      const s4Res2 = JSON.parse(s4Cmd2.stdout);
      assert.deepEqual(s4Res2.compiled, []);
      assert.deepEqual(s4Res2.skipped, ['s4lib', 's4main']);
      assert.equal(s4Res2.relinked, false);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
