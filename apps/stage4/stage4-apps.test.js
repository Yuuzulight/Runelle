'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const APPS_DIR = __dirname;
const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');

const RC4OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const DRIVER_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const RUNELLEC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');

const RGREP_SRC = path.join(APPS_DIR, 'rgrep.runelle');
const RJQ_SRC = path.join(APPS_DIR, 'rjq.runelle');
const RKV_SRC = path.join(APPS_DIR, 'rkv.runelle');
const BENCH_JS = path.join(APPS_DIR, 'bench-apps.js');
const BENCH_JSON = path.join(APPS_DIR, 'results-apps-bench.json');
const README_MD = path.join(APPS_DIR, 'README.md');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV, encoding } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], {
    cwd,
    env,
    input,
    encoding,
    maxBuffer: 32 << 20,
    timeout: 20000,
  });
  if (r.error) throw r.error;
  return r;
}

function mustBounded(exe, input, cwd, env) {
  const r = runBounded(exe, [], { input, cwd, env });
  assert.equal(r.status, 0, `${exe} exited ${r.status}: ${r.stderr.toString()}`);
  return r.stdout;
}

function readTextBytes(objPath, env) {
  const out = execFileSync('readelf', ['-SW', objPath], { encoding: 'utf8', env, timeout: 15000 });
  const m = out.match(/\.text\s+PROGBITS\s+[0-9a-f]+\s+[0-9a-f]+\s+([0-9a-f]+)/);
  assert(m, `missing .text section in ${objPath}`);
  return parseInt(m[1], 16);
}

function assertCleanElfExe(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env, timeout: 15000 });
  const needed = dyn.split('\n').filter(l => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected only libc.so.6 NEEDED in ${exePath}, got:\n${needed.join('\n')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function bootstrapCompilers(tmpDir, cleanEnv, poisonEnv) {
  const dir = path.join(tmpDir, 'rc3-seed');
  fs.mkdirSync(dir);
  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(dir, 'runtime-stage4.o');
  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env: cleanEnv, timeout: 15000 });
  execFileSync('cc', [
    '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj,
  ], { cwd: dir, env: cleanEnv, timeout: 15000 });

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const rc3Src = fs.readFileSync(RUNELLEC3_SRC_PATH);
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 15000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env: cleanEnv,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 15000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env: cleanEnv, timeout: 15000,
    });
    return path.join(dir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, dir, cleanEnv));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, dir, cleanEnv));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, dir, cleanEnv));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, dir, cleanEnv));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustBounded(rc1, rc3Src, dir, cleanEnv));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env: cleanEnv, timeout: 15000 });
  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustBounded(path.join(dir, 'rc2'), rc3Src, dir, cleanEnv));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env: cleanEnv, timeout: 15000 });

  // Bootstrap Stage-4 baseline rc4_3 under poisonEnv
  const s4Dir = path.join(tmpDir, 's4');
  execFileSync('/bin/sh', [
    DRIVER_SH, 'bootstrap',
    '--runellec3', path.join(dir, 'rc3'),
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', s4Dir,
  ], { cwd: tmpDir, env: poisonEnv, timeout: 20000 });
  const rc4Exe = path.join(s4Dir, 'rc4_3');

  // Self-host rc4opt_1 -> rc4opt_2 === rc4opt_3 under poisonEnv
  const optSrc = fs.readFileSync(RC4OPT_SRC_PATH);
  let prev = rc4Exe;
  const objs = {};
  const exes = {};
  for (const stage of [1, 2, 3]) {
    const oBuf = mustBounded(prev, optSrc, s4Dir, poisonEnv);
    const oPath = path.join(s4Dir, `rc4opt_${stage}.o`);
    const ePath = path.join(s4Dir, `rc4opt_${stage}`);
    fs.writeFileSync(oPath, oBuf);
    execFileSync('cc', [rt4Obj, oPath, '-Wl,-z,noexecstack', '-o', ePath], { cwd: s4Dir, env: poisonEnv, timeout: 15000 });
    objs[stage] = oBuf;
    exes[stage] = ePath;
    prev = ePath;
  }
  assert(objs[2].equals(objs[3]), 'rc4opt_2.o !== rc4opt_3.o');
  assert(fs.readFileSync(exes[2]).equals(fs.readFileSync(exes[3])), 'rc4opt_2 !== rc4opt_3');

  return {
    rc4Exe,
    rc4optExe: exes[3],
    rt4Obj,
    rc4optObjSha: sha256(objs[3]),
  };
}

test.describe('Runelle Stage-4 First-Party Native CLI Apps (rgrep, rjq, rkv) & 15-Trial Benchmarks', { skip: SKIP }, () => {
  let tmp;
  let cleanEnv;
  let poisonEnv;
  let rc4optObjSha;
  let bins;

  test.before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-stage4-apps-test-'));
    const poisonDir = path.join(tmp, 'poison');
    fs.mkdirSync(poisonDir);
    for (const tool of ['node', 'rustc', 'as']) {
      fs.writeFileSync(
        path.join(poisonDir, tool),
        `#!/bin/sh\necho "FORBIDDEN_TOOL_INVOKED:${tool}" >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }
    cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
    poisonEnv = { PATH: `${poisonDir}:/usr/bin:/bin`, LC_ALL: 'C', TMPDIR: tmp };

    const { rc4Exe, rc4optExe, rt4Obj, rc4optObjSha: sha } = bootstrapCompilers(tmp, cleanEnv, poisonEnv);
    rc4optObjSha = sha;

    const specs = [
      { name: 'rgrep', src: RGREP_SRC, libs: ['mem', 'str', 'buf', 'io'] },
      { name: 'rjq', src: RJQ_SRC, libs: ['mem', 'vec', 'str', 'hashmap', 'buf', 'io', 'json_dom'] },
      { name: 'rkv', src: RKV_SRC, libs: ['mem', 'vec', 'str', 'hashmap', 'buf', 'hash', 'io'] },
    ];
    bins = {};
    for (const sp of specs) {
      bins[sp.name] = {};
      for (const [tag, comp] of [['rc4_3', rc4Exe], ['rc4opt_3', rc4optExe]]) {
        const exePath = path.join(tmp, `${sp.name}_${tag}`);
        const objPath = path.join(tmp, `${sp.name}_${tag}.o`);
        execFileSync('/bin/sh', [
          DRIVER_SH, 'build',
          '--rc4', comp,
          '--runtime-obj', rt4Obj,
          ...sp.libs.flatMap(l => ['--lib', path.join(STDLIB_S4_DIR, `${l}.runelle`)]),
          sp.src,
          '-o', exePath,
          '--emit-obj', objPath,
        ], { cwd: tmp, env: poisonEnv, timeout: 20000 });
        bins[sp.name][tag] = {
          exePath,
          objPath,
          exeBytes: fs.statSync(exePath).size,
          textBytes: readTextBytes(objPath, cleanEnv),
        };
      }
    }
  });

  test.after(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('1. Native ELF64 hygiene (NEEDED: [libc.so.6] only, GNU_STACK RW) and >50% .text reduction under rc4opt_3', () => {
    for (const name of ['rgrep', 'rjq', 'rkv']) {
      assertCleanElfExe(bins[name].rc4_3.exePath, cleanEnv);
      assertCleanElfExe(bins[name].rc4opt_3.exePath, cleanEnv);
      const baseText = bins[name].rc4_3.textBytes;
      const optText = bins[name].rc4opt_3.textBytes;
      const redPct = (1 - optText / baseText) * 100;
      assert(redPct > 50, `${name}: expected >50% .text reduction, got ${redPct.toFixed(2)}% (${baseText} -> ${optText})`);
      assert(bins[name].rc4opt_3.exeBytes < 65536, `${name}: expected < 64 KiB standalone binary, got ${bins[name].rc4opt_3.exeBytes}B`);
    }
  });

  test('2. rgrep: complete CLI flag & edge-case bit-exact parity vs /usr/bin/grep -F', () => {
    const dir = path.join(tmp, 'rgrep-tests');
    fs.mkdirSync(dir);
    const f1 = path.join(dir, 'f1.txt');
    const f2 = path.join(dir, 'f2.txt');
    const fEmpty = path.join(dir, 'empty.txt');
    const fMissing = path.join(dir, 'does-not-exist.txt');

    fs.writeFileSync(f1, [
      'alpha beta gamma',
      '',
      'Foo BAR foo baz',
      '-ERR dash prefixed line',
      'repeat aaa bbb aaaa',
      'no trailing newline foo',
    ].join('\n'));
    fs.writeFileSync(f2, 'nothing matches here\nFOO upper match\nbar-end\n');
    fs.writeFileSync(fEmpty, '');

    const rgrep = bins.rgrep.rc4opt_3.exePath;
    const cases = [
      ['foo', f1],
      ['-c', 'foo', f1],
      ['-n', 'foo', f1],
      ['-i', 'foo', f1],
      ['-in', 'foo', f1],
      ['-ni', 'foo', f1],
      ['-ci', 'foo', f1],
      ['-cn', 'foo', f1],
      ['-cni', 'foo', f1],
      ['--', '-ERR', f1],
      ['-n', '--', '-ERR', f1],
      ['-', f1],
      ['foo', f1, f2],
      ['-c', 'foo', f1, f2],
      ['-n', 'foo', f1, f2],
      ['-i', '-n', 'foo', f1, f2],
      ['-i', '-c', 'foo', f1, f2],
      ['nomatch_xyz', f1],
      ['-c', 'nomatch_xyz', f1],
      ['-c', 'nomatch_xyz', f1, f2],
      ['', f1],
      ['-c', '', f1],
      ['-n', '', f1],
      ['', fEmpty],
      ['-c', '', fEmpty],
      ['a', f1],
      ['-c', 'a', f1],
      ['-i', '-n', 'b', f1, f2],
      ['aa', f1],
      ['-n', 'aaa', f1],
      ['foo\nbar', f2],
      ['-c', 'foo\nbar', f1, f2],
    ];

    for (const args of cases) {
      const rRun = runBounded(rgrep, args, { cwd: dir, env: cleanEnv, encoding: 'utf8' });
      const rGrep = runBounded('/usr/bin/grep', ['-F', ...args], { cwd: dir, env: cleanEnv, encoding: 'utf8' });
      assert.equal(rRun.status, rGrep.status, `rgrep exit mismatch for ${JSON.stringify(args)}: ${rRun.status} vs ${rGrep.status}`);
      assert.equal(rRun.stdout, rGrep.stdout, `rgrep stdout mismatch for ${JSON.stringify(args)}`);
    }

    // Large word-boundary stress file (2,000 lines, ~200 KiB) across -c, -n, -i, -ni
    const bigLines = [];
    for (let i = 0; i < 2000; i++) {
      const tok = (i % 19 === 0) ? 'NEEDLE_TOKEN_99' : ((i % 23 === 0) ? 'needle_token_99' : 'ordinary_payload_text');
      bigLines.push(`L${String(i + 1).padStart(4, '0')}: ${'x'.repeat(i % 13)} ${tok} tail=${i * 7}`);
    }
    const bigFile = path.join(dir, 'big.log');
    fs.writeFileSync(bigFile, bigLines.join('\n') + '\n');
    for (const args of [
      ['-c', 'NEEDLE_TOKEN_99', bigFile],
      ['-n', 'NEEDLE_TOKEN_99', bigFile],
      ['-i', '-c', 'needle_token_99', bigFile],
      ['-i', '-n', 'NEEDLE_TOKEN_99', bigFile],
    ]) {
      const rRun = runBounded(rgrep, args, { cwd: dir, env: cleanEnv, encoding: 'utf8' });
      const rGrep = runBounded('/usr/bin/grep', ['-F', ...args], { cwd: dir, env: cleanEnv, encoding: 'utf8' });
      assert.equal(rRun.status, rGrep.status);
      assert.equal(rRun.stdout, rGrep.stdout);
    }

    // Error handling: missing file, mixed valid + missing file, unknown flag, bad usage -> exit 2
    const rMiss = runBounded(rgrep, ['foo', fMissing], { cwd: dir, env: cleanEnv, encoding: 'utf8' });
    assert.equal(rMiss.status, 2);
    assert(rMiss.stderr.length > 0);

    const rMix = runBounded(rgrep, ['foo', f1, fMissing], { cwd: dir, env: cleanEnv, encoding: 'utf8' });
    const rMixGrep = runBounded('/usr/bin/grep', ['-F', 'foo', f1, fMissing], { cwd: dir, env: cleanEnv, encoding: 'utf8' });
    assert.equal(rMix.status, 2);
    assert.equal(rMix.stdout, rMixGrep.stdout);

    assert.equal(runBounded(rgrep, ['-z', 'foo', f1], { cwd: dir, env: cleanEnv, encoding: 'utf8' }).status, 2);
    assert.equal(runBounded(rgrep, ['only_one_arg'], { cwd: dir, env: cleanEnv, encoding: 'utf8' }).status, 2);
    assert.equal(runBounded(rgrep, [], { cwd: dir, env: cleanEnv, encoding: 'utf8' }).status, 2);
  });

  test('3. rjq: complete query paths, canonical JSON, --keys, --len & error parity vs /usr/bin/jq', () => {
    const dir = path.join(tmp, 'rjq-tests');
    fs.mkdirSync(dir);
    const fObj = path.join(dir, 'obj.json');
    const fArr = path.join(dir, 'arr.json');
    const fEmptyObj = path.join(dir, 'empty_obj.json');
    const fEmptyArr = path.join(dir, 'empty_arr.json');
    const fBad = path.join(dir, 'bad.json');
    const fTrail = path.join(dir, 'trail.json');
    const fOvf = path.join(dir, 'ovf.json');

    const objDoc = JSON.stringify({
      zebra: -2147483648,
      max_i32: 2147483647,
      a: { b: { c: 42, flag: false, nothing: null } },
      'dotted.key': 'escaped\nline\t"quote"\\slash',
      items: [
        { name: 'zero', tags: ['t0', 't1'] },
        { name: 'one', tags: [] },
        { name: 'two', count: 99 },
      ],
      matrix: [[1, 2], [3, 4]],
      empty_str: '',
    });
    fs.writeFileSync(fObj, objDoc);
    fs.writeFileSync(fArr, '[10, 20, 30, {"k": true}]');
    fs.writeFileSync(fEmptyObj, '{}');
    fs.writeFileSync(fEmptyArr, '[]');
    fs.writeFileSync(fBad, '{"a": [1, 2, }');
    fs.writeFileSync(fTrail, '{"a": 1} extra');
    fs.writeFileSync(fOvf, '{"n": 999999999999}');

    const rjq = bins.rjq.rc4opt_3.exePath;
    const parityCases = [
      [['.', fObj], '.'],
      [['.zebra', fObj], '.zebra'],
      [['.max_i32', fObj], '.max_i32'],
      [['.a.b.c', fObj], '.a.b.c'],
      [['.a.b.flag', fObj], '.a.b.flag'],
      [['.a.b.nothing', fObj], '.a.b.nothing'],
      [['.items[2].name', fObj], '.items[2].name'],
      [['.items[0].tags[1]', fObj], '.items[0].tags[1]'],
      [['.items[-1].count', fObj], '.items[-1].count'],
      [['.matrix[1][0]', fObj], '.matrix[1][0]'],
      [['.["dotted.key"]', fObj], '.["dotted.key"]'],
      [['."dotted.key"', fObj], '."dotted.key"'],
      [['.[0]', fArr], '.[0]'],
      [['.[3].k', fArr], '.[3].k'],
      [['.[-1].k', fArr], '.[-1].k'],
      [['--keys', fObj], 'keys'],
      [['--keys', '.a.b', fObj], '.a.b | keys'],
      [['.a.b', '--keys', fObj], '.a.b | keys'],
      [['--keys', fEmptyObj], 'keys'],
      [['--keys', fArr], 'keys'],
      [['--len', fObj], 'length'],
      [['--len', '.items', fObj], '.items | length'],
      [['.items', '--len', fObj], '.items | length'],
      [['--len', '.items[2].name', fObj], '.items[2].name | length'],
      [['--len', '.a.b.nothing', fObj], '.a.b.nothing | length'],
      [['--len', fEmptyArr], 'length'],
      [['--len', '.empty_str', fObj], '.empty_str | length'],
    ];

    for (const [rjqArgs, jqExpr] of parityCases) {
      const r1 = runBounded(rjq, rjqArgs, { cwd: dir, env: cleanEnv, encoding: 'utf8' });
      const r2 = runBounded('/usr/bin/jq', ['-c', '-S', jqExpr, rjqArgs[rjqArgs.length - 1]], { cwd: dir, env: cleanEnv, encoding: 'utf8' });
      assert.equal(r1.status, 0, `rjq ${JSON.stringify(rjqArgs)} failed (${r1.status}): ${r1.stderr}`);
      assert.equal(r1.stdout, r2.stdout, `rjq parity mismatch for ${JSON.stringify(rjqArgs)}`);
    }

    // Error cases MUST exit 2 with stderr diagnostic
    const errorCases = [
      ['.', fBad],
      ['.', fTrail],
      ['.', fOvf],
      ['.', path.join(dir, 'missing.json')],
      ['.nonexistent', fObj],
      ['.a.b.missing', fObj],
      ['.items[99]', fObj],
      ['.items[-99]', fObj],
      ['.items.name', fObj],
      ['.a[0]', fObj],
      ['no_leading_dot', fObj],
      ['..', fObj],
      ['.a.', fObj],
      ['.[abc]', fArr],
      ['.[0', fArr],
      ['--keys', '.a.b.c', fObj],
      ['--len', '.a.b.c', fObj],
      ['--len', '.a.b.flag', fObj],
      ['--keys', '--len', fObj],
      ['--unknown', '.', fObj],
      [fObj],
      [],
    ];
    for (const args of errorCases) {
      const r = runBounded(rjq, args, { cwd: dir, env: cleanEnv, encoding: 'utf8' });
      assert.equal(r.status, 2, `rjq expected exit 2 for ${JSON.stringify(args)}, got ${r.status} (out=${r.stdout})`);
      assert(r.stderr.length > 0, `rjq expected stderr diagnostic for ${JSON.stringify(args)}`);
    }
  });

  test('4. rkv: put/get/update/del/list/compact/verify/batch + exhaustive 1-byte WAL corruption detection', () => {
    const dir = path.join(tmp, 'rkv-tests');
    fs.mkdirSync(dir);
    const db = path.join(dir, 'store.rkv');
    const rkv = bins.rkv.rc4opt_3.exePath;

    const run = args => runBounded(rkv, args, { cwd: dir, env: cleanEnv, encoding: 'utf8' });

    // Empty/nonexistent DB behavior
    assert.equal(run(['get', db, 'k']).status, 1);
    assert.equal(run(['list', db]).status, 0);
    assert.equal(run(['list', db]).stdout, '');
    assert.equal(run(['verify', db]).status, 2);
    assert.equal(run(['compact', db]).status, 2);

    // Put, update, empty value, special chars, delete
    const pairs = [
      ['zeta', 'v_zeta'],
      ['alpha', 'first'],
      ['middle', 'to_delete'],
      ['empty_val', ''],
      ['alpha', 'second_overwrite'],
      ['beta', 'hello world: 1=2;3'],
      ['gamma', 'g1'],
      ['gamma', 'g2'],
    ];
    for (const [k, v] of pairs) {
      const r = run(['put', db, k, v]);
      assert.equal(r.status, 0, r.stderr);
    }
    assert.equal(run(['del', db, 'middle']).status, 0);
    assert.equal(run(['del', db, 'never_existed']).status, 0);

    // Verify reads & sorted list
    assert.equal(run(['get', db, 'alpha']).stdout, 'second_overwrite\n');
    assert.equal(run(['get', db, 'beta']).stdout, 'hello world: 1=2;3\n');
    assert.equal(run(['get', db, 'empty_val']).stdout, '\n');
    assert.equal(run(['get', db, 'gamma']).stdout, 'g2\n');
    assert.equal(run(['get', db, 'zeta']).stdout, 'v_zeta\n');
    assert.equal(run(['get', db, 'middle']).status, 1);
    assert.equal(run(['list', db]).stdout, 'alpha\nbeta\nempty_val\ngamma\nzeta\n');

    const vPre = run(['verify', db]);
    assert.equal(vPre.status, 0);
    assert.equal(vPre.stdout, 'OK records=10 keys=5\n');

    // Compact: shrinks WAL to 5 deterministic live frames, preserves every key/value
    const szBefore = fs.statSync(db).size;
    assert.equal(run(['compact', db]).status, 0);
    const szAfter = fs.statSync(db).size;
    assert(szAfter < szBefore, `expected compact shrink: ${szBefore} -> ${szAfter}`);
    const walAfter1 = fs.readFileSync(db);
    assert.equal(run(['verify', db]).stdout, 'OK records=5 keys=5\n');
    assert.equal(run(['list', db]).stdout, 'alpha\nbeta\nempty_val\ngamma\nzeta\n');
    assert.equal(run(['get', db, 'alpha']).stdout, 'second_overwrite\n');
    assert.equal(run(['get', db, 'empty_val']).stdout, '\n');
    assert.equal(run(['get', db, 'middle']).status, 1);

    // Re-compacting is bit-for-bit idempotent
    assert.equal(run(['compact', db]).status, 0);
    assert(fs.readFileSync(db).equals(walAfter1), 'compaction must be deterministic/idempotent');

    // Exhaustive 1-byte corruption detection across EVERY SINGLE BYTE of the WAL!
    const badDb = path.join(dir, 'corrupt.rkv');
    for (let pos = 0; pos < walAfter1.length; pos++) {
      const mut = Buffer.from(walAfter1);
      mut[pos] ^= 0x01;
      fs.writeFileSync(badDb, mut);
      const rv = run(['verify', badDb]);
      assert.equal(rv.status, 2, `rkv verify MUST fail (exit 2) on 1-byte flip at offset ${pos}/${walAfter1.length}`);
    }
    // Also confirm get/put/compact/list refuse corrupt WAL (exit 2)
    {
      const mut = Buffer.from(walAfter1);
      mut[Math.floor(walAfter1.length / 2)] ^= 0x80;
      fs.writeFileSync(badDb, mut);
      assert.equal(run(['get', badDb, 'alpha']).status, 2);
      assert.equal(run(['put', badDb, 'newk', 'newv']).status, 2);
      assert.equal(run(['list', badDb]).status, 2);
      assert.equal(run(['compact', badDb]).status, 2);
    }
    // Truncated frames and stray trailing byte -> exit 2
    for (const cut of [1, 16, 32, walAfter1.length - 1]) {
      fs.writeFileSync(badDb, walAfter1.subarray(0, walAfter1.length - cut));
      assert.equal(run(['verify', badDb]).status, 2, `truncation by ${cut}B must fail with exit 2`);
    }
    fs.writeFileSync(badDb, Buffer.concat([walAfter1, Buffer.from([0x00])]));
    assert.equal(run(['verify', badDb]).status, 2, 'trailing stray byte must fail with exit 2');

    // Delete all keys + compact -> valid empty 0-byte WAL
    for (const k of ['alpha', 'beta', 'empty_val', 'gamma', 'zeta']) {
      assert.equal(run(['del', db, k]).status, 0);
    }
    assert.equal(run(['compact', db]).status, 0);
    assert.equal(fs.statSync(db).size, 0);
    assert.equal(run(['verify', db]).stdout, 'OK records=0 keys=0\n');
    assert.equal(run(['list', db]).stdout, '');

    // Batch mode: 200 mixed PUT/GET/DEL ops + comments/CRLF + independent SHA-256 verification
    const batchDb = path.join(dir, 'batch.rkv');
    const opsFile = path.join(dir, 'ops.txt');
    const opsLines = ['# header comment', ''];
    const refMap = new Map();
    const expectedGetLines = [];
    let puts = 0, gets = 0, hits = 0, dels = 0;
    for (let i = 0; i < 200; i++) {
      const k = `k_${String((i * 19) % 41).padStart(2, '0')}`;
      if (i < 30 || i % 3 === 0) {
        const v = `val_${i}_${i * 7}`;
        opsLines.push(`PUT ${k} ${v}`);
        refMap.set(k, v);
        puts++;
      } else if (i % 3 === 1) {
        opsLines.push(`GET ${k}`);
        gets++;
        if (refMap.has(k)) { expectedGetLines.push(refMap.get(k) + '\n'); hits++; }
        else { expectedGetLines.push('<MISSING>\n'); }
      } else {
        opsLines.push(`DEL ${k}`);
        refMap.delete(k);
        dels++;
      }
    }
    fs.writeFileSync(opsFile, opsLines.join('\r\n') + '\r\n');
    const rb = run(['batch', batchDb, opsFile]);
    assert.equal(rb.status, 0, rb.stderr);
    const expectedGetSha = sha256(expectedGetLines.join(''));
    const walBytes = fs.statSync(batchDb).size;
    assert.equal(
      rb.stdout,
      `BATCH ops=200 puts=${puts} gets=${gets} hits=${hits} dels=${dels} live=${refMap.size} wal_bytes=${walBytes} get_sha256=${expectedGetSha}\n`
    );
    assert.equal(run(['verify', batchDb]).stdout, `OK records=${puts + dels} keys=${refMap.size}\n`);
    const sortedRefKeys = [...refMap.keys()].sort();
    assert.equal(run(['list', batchDb]).stdout, sortedRefKeys.join('\n') + '\n');

    // Error CLI cases -> exit 2
    assert.equal(run(['unknown_cmd', db]).status, 2);
    assert.equal(run(['put', db, 'only_key']).status, 2);
    assert.equal(run(['batch', batchDb, path.join(dir, 'no_ops.txt')]).status, 2);
    const badOps = path.join(dir, 'bad_ops.txt');
    fs.writeFileSync(badOps, 'BOGUS x y\n');
    assert.equal(run(['batch', batchDb, badOps]).status, 2);
  });

  test('5. results-apps-bench.json validation (15 trials, 100% bit-exact parity, provenance match)', () => {
    assert(fs.existsSync(BENCH_JSON), 'missing apps/stage4/results-apps-bench.json');
    const data = JSON.parse(fs.readFileSync(BENCH_JSON, 'utf8'));
    assert.equal(data.schema_version, 1);
    assert.equal(data.methodology.confirmation_trials, 15);
    assert.equal(data.methodology.runtime_loaded_corpora, true);
    assert.equal(data.compiler_provenance.rc4opt_3_obj_sha256, rc4optObjSha, 'bench JSON rc4opt_3.o SHA-256 matches live self-host');
    assert.deepEqual(data.compiler_provenance.elf_needed, ['libc.so.6']);
    assert.equal(data.compiler_provenance.elf_stack, 'GNU_STACK RW');

    const byId = Object.fromEntries(data.workloads.map(w => [w.id, w]));
    assert.deepEqual(Object.keys(byId).sort(), ['rgrep_log_search', 'rjq_json_query', 'rkv_wal_batch_verify']);

    const expectedEngines = {
      rgrep_log_search: ['rgrep_rc4_3', 'rgrep_rc4opt_3', 'host_grep', 'node_script'],
      rjq_json_query: ['rjq_rc4_3', 'rjq_rc4opt_3', 'host_jq', 'node_script'],
      rkv_wal_batch_verify: ['rkv_rc4_3', 'rkv_rc4opt_3', 'node_script'],
    };

    for (const [id, engs] of Object.entries(expectedEngines)) {
      const w = byId[id];
      assert.equal(w.parity_100_pct, true, `${id} parity_100_pct must be true`);
      assert(w.parity_checks_passed >= engs.length * 15, `${id} parity_checks_passed too low`);
      assert(w.code_size.text_reduction_pct > 50, `${id} expected >50% .text reduction`);
      assert(w.paired_ratios.rc4_3_over_rc4opt_3_median > 1.0, `${id} rc4opt_3 must improve over rc4_3`);
      for (const eng of engs) {
        const e = w.engines[eng];
        assert(e, `${id} missing engine ${eng}`);
        assert.equal(e.warm_samples_ms.length, 15, `${id}/${eng} must have 15 confirmation trials`);
        assert(e.warm_median_ms > 0 && e.warm_p95_ms >= e.warm_median_ms);
        assert(e.cold_median_ms > 0 && e.rss_median_kb > 0 && e.binary_bytes > 0);
      }
    }

    // Dedicated cold startup summary check
    for (const k of ['rgrep_rc4opt_3', 'rjq_rc4opt_3', 'rkv_rc4opt_3', 'host_grep', 'host_jq', 'node_rgrep', 'node_rjq', 'node_rkv']) {
      const s = data.cold_startup[k];
      assert(s, `missing cold_startup entry ${k}`);
      assert.equal(s.samples_ms.length, 15);
      assert(s.median_ms > 0 && s.rss_median_kb > 0 && s.binary_bytes > 0);
    }
  });

  test('6. Guardrails: tools/macos/SHA256SUMS 73/73 PASS, zero cross-worktree/home refs, main untouched @ fc568f7', () => {
    execFileSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      timeout: 15000,
    });
    const pinLines = fs.readFileSync(path.join(REPO_ROOT, 'tools/macos/SHA256SUMS'), 'utf8')
      .split('\n').filter(Boolean);
    assert.equal(pinLines.length, 73);

    const forbiddenHomeRe = /\/home\/[A-Za-z0-9._-]+\//;
    const forbiddenWtRe = new RegExp('runelle-' + 'worktrees/');
    const deliverables = [RGREP_SRC, RJQ_SRC, RKV_SRC, BENCH_JS, BENCH_JSON, README_MD, __filename];
    for (const p of deliverables) {
      assert(fs.existsSync(p), `missing deliverable ${path.basename(p)}`);
      const txt = fs.readFileSync(p, 'utf8');
      assert(!forbiddenHomeRe.test(txt), `${path.basename(p)} must not contain hardcoded home path`);
      assert(!forbiddenWtRe.test(txt), `${path.basename(p)} must not contain hardcoded worktree path`);
    }

    // Verify local main ref is untouched @ fc568f7 when present on a draft checkout
    // (shallow single-branch CI checkouts do not fetch local refs/heads/main).
    const mainRefCheck = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/main'], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      encoding: 'utf8',
      timeout: 5000,
    });
    const headBranchCheck = spawnSync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      encoding: 'utf8',
      timeout: 5000,
    });
    const currentBranch = headBranchCheck.status === 0 ? headBranchCheck.stdout.trim() : '';
    if (mainRefCheck.status === 0 && currentBranch !== 'main') {
      const mainHead = execFileSync('git', ['rev-parse', '--short', 'refs/heads/main'], {
        cwd: REPO_ROOT,
        env: cleanEnv,
        encoding: 'utf8',
        timeout: 5000,
      }).trim();
      assert.equal(mainHead, 'fc568f7', `main must remain untouched at fc568f7, found ${mainHead}`);
    }
  });
});
