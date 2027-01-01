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

const EXAMPLES_DIR = path.join(REPO_ROOT, 'examples', 'stage6');
const BENCH_SCRIPT = path.join(REPO_ROOT, 'tools', 'bench', 'stage6-bench.mjs');
const GUIDE_DOC = path.join(REPO_ROOT, 'docs', 'RUNELLE_2.0_GUIDE.md');

const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const FORBIDDEN_COMPETITOR_RE = new RegExp('b' + 'lood', 'i');
const FORBIDDEN_HOME_RE = new RegExp('/home/' + 'antigravity', 'i');

const EXPECTED_EXAMPLES = [
  '01_hello_dual_syntax.runelle',
  '02_regions_and_services.runelle',
  '03_generics_traits_closures.runelle',
  '04_simd_nbody.runelle',
  '05_enum_match_result.runelle',
  '06_json_wordcount_cli.runelle',
];

function mustRun(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    env: CLEAN_ENV,
    encoding: 'utf8',
    timeout: 60000,
    ...opts,
  });
  assert.equal(
    res.status,
    0,
    `${path.basename(cmd)} ${args.join(' ')} failed (status=${res.status}):\nstdout: ${res.stdout || ''}\nstderr: ${res.stderr || ''}`
  );
  return res;
}

function assertCleanElfExe(exePath) {
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn
    .split('\n')
    .filter((l) => l.includes('(NEEDED)'))
    .map((l) => {
      const m = /\[([^\]]+)\]/.exec(l);
      return m ? m[1] : l.trim();
    });
  assert.deepEqual(needed, ['libc.so.6'], `${path.basename(exePath)} NEEDED must be [libc.so.6], got ${JSON.stringify(needed)}`);

  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const stackLine = ph.split('\n').find((l) => l.includes('GNU_STACK'));
  assert.ok(stackLine, `${path.basename(exePath)} missing GNU_STACK header`);
  assert.ok(/\sRW\s/.test(stackLine) && !/\sRWE\s/.test(stackLine), `${path.basename(exePath)} GNU_STACK must be RW: ${stackLine}`);

  const nm = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nm, /\br4_/, `${path.basename(exePath)} must not reference Stage-4 r4_* symbols`);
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

function resolveOrBuildRt6Obj(tmp) {
  const candidates = [process.env.RUNELLE_RT6_OBJ, '/tmp/rc6_shared/runtime-stage6-vheap.o'].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync(
    'gcc',
    ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj],
    { env: CLEAN_ENV, timeout: 30000 }
  );
  return rt6Obj;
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
    mustRun(prev, [RC6_SELFHOST_SRC, '-o', obj]);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-Wl,-z,noexecstack', '-o', bin], { env: CLEAN_ENV, timeout: 30000 });
  }
  return path.join(tmp, 'rc6_3');
}

function f64ToBits(val) {
  const ab = new ArrayBuffer(8);
  new DataView(ab).setFloat64(0, val, true);
  return new DataView(ab).getBigUint64(0, true).toString();
}

test('Runelle 2.0 Stage-6 showcase examples, native benchmark suite & developer guide', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-showcase-test-'));
  try {
    const rt6Obj = resolveOrBuildRt6Obj(tmp);
    const rc6 = resolveOrBootstrapRc6(tmp, rt6Obj);
    const builtExes = new Map();

    await t.test('1. All 6 examples/stage6/*.runelle compile, link cleanly (libc.so.6 only, GNU_STACK RW), run deterministically with 0 leaks', () => {
      const actualFiles = fs.readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith('.runelle')).sort();
      // The loopback client needs ws/crypto RMIs and its own TLS fixture.
      assert.deepEqual(actualFiles, [...EXPECTED_EXAMPLES, 'loopback.runelle'].sort(),
        'expected the six standalone showcases and the loopback client');

      const outputs = new Map();
      for (const file of EXPECTED_EXAMPLES) {
        const base = file.replace(/\.runelle$/, '');
        const srcPath = path.join(EXAMPLES_DIR, file);
        const objPath = path.join(tmp, `${base}.o`);
        const exePath = path.join(tmp, base);

        mustRun(rc6, [srcPath, '-o', objPath]);
        execFileSync('gcc', ['-no-pie', objPath, rt6Obj, '-Wl,-z,noexecstack', '-o', exePath], {
          env: CLEAN_ENV,
          timeout: 30000,
        });
        assertCleanElfExe(exePath);

        const r1 = mustRun(exePath, []);
        const r2 = mustRun(exePath, []);
        assert.equal(r1.stdout, r2.stdout, `${file} stdout must be 100% deterministic across runs`);
        builtExes.set(base, exePath);
        outputs.set(base, r1.stdout.trim().split(/\r?\n/));
      }

      // 01: Dual Syntax (Spell -> Bare Metal)
      assert.deepEqual(outputs.get('01_hello_dual_syntax'), [
        'Runelle 2.0 Stage-6: Dual Syntax (Spell -> Bare Metal)',
        '27',
        '61',
        '27',
        '76',
        '0',
      ]);

      // 02: Escape-to-Region (0 vheap allocs) & Lexical Services (LIFO restore + 0 allocs)
      assert.deepEqual(outputs.get('02_regions_and_services'), [
        'Runelle 2.0 Stage-6: Escape-to-Region & Lexical Services',
        '165888',
        '2856',
        '0',
        '35',
        '45',
        '35',
        '0',
        '0',
      ]);

      // 03: Generics, Traits, Spell grant & Closures
      assert.deepEqual(outputs.get('03_generics_traits_closures'), [
        'Runelle 2.0 Stage-6: Generics, Traits & Closures',
        '42',
        f64ToBits(3.5),
        '34',
        '60',
        '42',
        '99',
        '123',
        '43',
        '27',
        f64ToBits(11.25),
        '0',
      ]);

      // 04: SIMD (v4f32 & v2f64) N-Body & Tether
      const out04 = outputs.get('04_simd_nbody');
      assert.equal(out04.length, 6);
      assert.equal(out04[0], 'Runelle 2.0 Stage-6: SIMD (v4f32/v2f64) N-Body & Tether');
      assert.equal(out04[1], '1844259');
      assert.equal(out04[2], '4610984625571889152');
      assert.equal(out04[3], '11827797');
      assert.equal(out04[4], '4622848076111894838');
      assert.equal(out04[5], '0');

      // 05: Exhaustive Enum/Match, ? Unwind & 4-Field sret ABI
      assert.deepEqual(outputs.get('05_enum_match_result'), [
        'Runelle 2.0 Stage-6: Enum/Match, ? Unwind & 4-Field sret ABI',
        '30',
        '-400',
        '2',
        '30',
        '4',
        f64ToBits(24.0),
        f64ToBits(10.0),
        '0',
      ]);

      // 06: Standalone JSON & UTF-8 Word-Count CLI (default, --text, filepath, missing file)
      const out06 = outputs.get('06_json_wordcount_cli');
      assert.equal(out06.length, 1);
      assert.deepEqual(JSON.parse(out06[0]), {
        bytes: 68,
        codepoints: 67,
        lines: 2,
        words: 5,
        json_tokens: 20,
        live_handles: 0,
      });

      const cliExe = builtExes.get('06_json_wordcount_cli');
      const textRes = mustRun(cliExe, ['--text', '{"a":1,"b":"café"}']);
      assert.deepEqual(JSON.parse(textRes.stdout.trim()), {
        bytes: 19,
        codepoints: 18,
        lines: 0,
        words: 1,
        json_tokens: 8,
        live_handles: 0,
      });

      const sampleFile = path.join(tmp, 'sample.json');
      fs.writeFileSync(sampleFile, '{"file":"ok","count":2}\n');
      const fileRes = mustRun(cliExe, [sampleFile]);
      assert.deepEqual(JSON.parse(fileRes.stdout.trim()), {
        bytes: 24,
        codepoints: 24,
        lines: 1,
        words: 1,
        json_tokens: 8,
        live_handles: 0,
      });

      const missingRes = spawnSync(cliExe, [path.join(tmp, 'does_not_exist.json')], {
        env: CLEAN_ENV,
        encoding: 'utf8',
        timeout: 15000,
      });
      assert.equal(missingRes.status, 1, 'missing file should return clean exit 1 (not trap exit 2)');
      assert.match(missingRes.stdout, /error: unable to read input/);
    });

    await t.test('2. All 6 showcase examples cross-compile to 4 OS targets with bit-identical AArch64 .text', () => {
      for (const file of EXPECTED_EXAMPLES) {
        const base = file.replace(/\.runelle$/, '');
        const srcPath = path.join(EXAMPLES_DIR, file);
        const x64Elf = path.join(tmp, `${base}.x64.o`);
        const winCoff = path.join(tmp, `${base}.win64.obj`);
        const armElf = path.join(tmp, `${base}.arm64.o`);
        const armMacho = path.join(tmp, `${base}.arm64.macho.o`);

        mustRun(rc6, [srcPath, '--target', 'x64-elf', '-o', x64Elf]);
        mustRun(rc6, [srcPath, '--target', 'win64-coff', '-o', winCoff]);
        mustRun(rc6, [srcPath, '--target', 'arm64-elf', '-o', armElf]);
        mustRun(rc6, [srcPath, '--target', 'arm64-macho', '-o', armMacho]);

        const x64Buf = fs.readFileSync(x64Elf);
        const winBuf = fs.readFileSync(winCoff);
        const armElfBuf = fs.readFileSync(armElf);
        const armMachoBuf = fs.readFileSync(armMacho);

        assert.equal(x64Buf.readUInt32BE(0), 0x7f454c46, `${file} x64-elf ELF magic`);
        assert.equal(x64Buf.readUInt16LE(18), 62, `${file} x64-elf EM_X86_64`);
        assert.equal(winBuf.readUInt16LE(0), 0x8664, `${file} win64-coff AMD64 magic`);
        assert.equal(armElfBuf.readUInt16LE(18), 183, `${file} arm64-elf EM_AARCH64`);
        assert.equal(armMachoBuf.readUInt32LE(0), 0xfeedfacf, `${file} arm64-macho MH_MAGIC_64`);

        const textElf = extractTextSection('arm64-elf', armElfBuf);
        const textMacho = extractTextSection('arm64-macho', armMachoBuf);
        assert.ok(textElf.length > 0, `${file} non-empty ARM64 .text`);
        assert.equal(
          Buffer.compare(textElf, textMacho),
          0,
          `${file} arm64-elf and arm64-macho .text sections must be bit-identical`
        );
      }
    });

    await t.test('3. tools/bench/stage6-bench.mjs --quick runs cleanly across 5 kernels vs C -O2 & Node.js', () => {
      const jsonOut = path.join(tmp, 'bench.json');
      const t0 = Date.now();
      const res = mustRun(process.execPath, [
        BENCH_SCRIPT,
        '--quick',
        '--rc6', rc6,
        '--rt6-obj', rt6Obj,
        '--json', jsonOut,
      ], { timeout: 60000 });
      const elapsedMs = Date.now() - t0;

      assert.ok(elapsedMs < 15000, `stage6-bench.mjs --quick should finish quickly, took ${elapsedMs}ms`);
      assert.match(res.stdout, /Runelle 2\.0 Stage-6 Native Benchmark Suite \(quick/);
      assert.match(res.stdout, /\| Workload \| Runelle 2\.0 \(ms\) \| C `gcc -O2` \(ms\) \| Node\.js \(ms\) \|/);
      assert.doesNotMatch(res.stdout, FORBIDDEN_COMPETITOR_RE, 'benchmark stdout must not mention forbidden competitor name');
      assert.doesNotMatch(res.stdout, FORBIDDEN_HOME_RE, 'benchmark stdout must not leak home directory path');

      const rawJson = fs.readFileSync(jsonOut, 'utf8');
      assert.doesNotMatch(rawJson, FORBIDDEN_COMPETITOR_RE, 'bench.json must not mention forbidden competitor name');
      assert.doesNotMatch(rawJson, FORBIDDEN_HOME_RE, 'bench.json must not leak home directory path');

      const report = JSON.parse(rawJson);
      assert.equal(report.schema, 'runelle.stage6-bench.v1');
      assert.equal(report.mode, 'quick');
      assert.equal(report.workloads.length, 5);
      assert.deepEqual(
        report.workloads.map((w) => w.name),
        [
          'simd_f32_dot',
          'simd_f64_axpy',
          'sret_vec3_transform',
          'region_scratch_loop',
          'tether_byte_scan',
        ]
      );

      for (const w of report.workloads) {
        assert.equal(w.correctness.ok, true, `${w.name} correctness check must pass`);
        assert.equal(w.hygiene.libcOnly, true, `${w.name} must depend only on libc.so.6`);
        assert.equal(w.hygiene.gnuStackRw, true, `${w.name} must have GNU_STACK RW`);
        assert.ok(w.compileMs > 0 && Number.isFinite(w.compileMs), `${w.name} compileMs must be positive`);
        assert.ok(w.hygiene.strippedBytes > 0 && w.hygiene.strippedBytes < 65536, `${w.name} strippedBytes out of range: ${w.hygiene.strippedBytes}`);
        assert.ok(w.runelle.medianMs > 0 && w.c.medianMs > 0 && w.node.medianMs > 0, `${w.name} timings must be positive`);
        assert.ok(w.ratios.nodeOverRunelle > 0 && w.ratios.runelleOverC > 0, `${w.name} ratios must be positive`);
      }
    });

    await t.test('4. docs/RUNELLE_2.0_GUIDE.md covers all Runelle 2.0 pillars & all owned files pass strict hygiene', () => {
      assert.ok(fs.existsSync(GUIDE_DOC), 'docs/RUNELLE_2.0_GUIDE.md must exist');
      const guide = fs.readFileSync(GUIDE_DOC, 'utf8');
      assert.ok(guide.length >= 8000, 'docs/RUNELLE_2.0_GUIDE.md should be comprehensive');

      const requiredTopics = [
        /Standard.*Spell/i,
        /\bform\b.*\belement\b/s,
        /\bfoundation\b.*\bchannel\b/s,
        /\banchor\b.*\btether\b|\btether\b.*\banchor\b/s,
        /64-bit generational/i,
        /opt_escape_to_region/,
        /r6_region_enter/,
        /exhaustive `match`/i,
        /postfix `\?`/i,
        /\bsret\b/,
        /monomorphiz/i,
        /\bgrant\b.*for/i,
        /Fn\(/,
        /v2f64/,
        /v4f32/,
        /64-shard/i,
        /r6_thread_spawn/,
        /r6_chan_new/,
        /RMI1/,
        /--emit-rmi/,
        /--import-rmi/,
        /x64-elf/,
        /win64-coff/,
        /arm64-elf/,
        /arm64-macho/,
        /--emit-exe/,
        /gcc -O2/,
        /Node\.js/,
        /MIGRATION_2\.0\.md/,
      ];
      for (const re of requiredTopics) {
        assert.match(guide, re, `docs/RUNELLE_2.0_GUIDE.md missing expected topic matching ${re}`);
      }

      const ownedFiles = [
        ...EXPECTED_EXAMPLES.map((f) => path.join(EXAMPLES_DIR, f)),
        BENCH_SCRIPT,
        GUIDE_DOC,
        __filename,
      ];
      for (const filePath of ownedFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        assert.doesNotMatch(
          content,
          FORBIDDEN_COMPETITOR_RE,
          `${path.relative(REPO_ROOT, filePath)} must have zero occurrences of forbidden competitor name`
        );
        assert.doesNotMatch(
          content,
          FORBIDDEN_HOME_RE,
          `${path.relative(REPO_ROOT, filePath)} must have zero occurrences of local user home path`
        );
      }

      // Stage-6 examples and benchmark script must have zero Stage-4 r4_* calls
      for (const filePath of [...EXPECTED_EXAMPLES.map((f) => path.join(EXAMPLES_DIR, f)), BENCH_SCRIPT]) {
        const content = fs.readFileSync(filePath, 'utf8');
        assert.doesNotMatch(content, /\br4_/, `${path.relative(REPO_ROOT, filePath)} must have zero r4_* Stage-4 references`);
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
