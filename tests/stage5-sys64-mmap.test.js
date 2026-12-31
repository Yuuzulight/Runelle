'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_SYS64_C = path.join(STAGE4_DIR, 'runtime-stage4-sys64.c');
const SYS64_STDLIB = path.join(STDLIB_S4_DIR, 'sys64.runelle');
const SYS64_VERIFY_JS = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-sys64-cross-verify.js');

const { EXPECTED_EXPORTS, ALLOWED_R4_IMPORTS } = require(SYS64_VERIFY_JS);

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

test('stdlib/stage4/sys64.runelle: complete 71-extern wrapper surface with zero collisions', () => {
  const src = fs.readFileSync(SYS64_STDLIB, 'utf8');
  assert.match(src, /^module\s+sys64\b/m);

  const externs = [...src.matchAll(/^extern\s+fn\s+(r4_[a-z0-9_]+)\s*\(/gm)].map(m => m[1]).sort();
  assert.equal(externs.length, 71);
  assert.deepEqual(externs, EXPECTED_EXPORTS);

  const sys64Exports = [...src.matchAll(/^export\s+(?:fn|const)\s+([a-zA-Z0-9_]+)\b/gm)].map(m => m[1]);
  assert.equal(sys64Exports.length, 75);
  assert.equal(new Set(sys64Exports).size, 75, 'duplicate export inside sys64.runelle');

  // Verify every r4_* extern has a matching wrapper (u32_rotr_wrap avoids collision with hash.runelle).
  const WRAPPER_ALIASES = {
    r4_u32_rotl: 'u32_rotl_wrap',
    r4_u32_rotr: 'u32_rotr_wrap',
  };
  const sys64ExportSet = new Set(sys64Exports);
  for (const ext of externs) {
    const wrapper = WRAPPER_ALIASES[ext] || ext.slice(3);
    assert.ok(sys64ExportSet.has(wrapper), `missing exported wrapper '${wrapper}' for extern '${ext}'`);
  }

  // Verify zero export collisions against all other stdlib/stage4/*.runelle modules.
  const otherExports = new Set();
  for (const file of fs.readdirSync(STDLIB_S4_DIR)) {
    if (!file.endsWith('.runelle') || file === 'sys64.runelle') continue;
    const text = fs.readFileSync(path.join(STDLIB_S4_DIR, file), 'utf8');
    for (const m of text.matchAll(/^export\s+(?:fn|const|struct|enum)\s+([a-zA-Z0-9_]+)\b/gm)) {
      otherExports.add(m[1]);
    }
  }
  for (const name of sys64Exports) {
    assert.ok(!otherExports.has(name), `export collision between sys64.runelle and another stdlib module: ${name}`);
  }
});

test('Stage-4 sys64 runtime: strict gcc/clang C11, 71 exports, libc-only, FWHT256, mmap/pread/pwrite, 160 MiB arena, traps & 4-target bundles', { skip: SKIP, timeout: 240000 }, (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-sys64-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Strict C11 compile under gcc and clang + exact 71 exports & allowed 5 r4_* imports.
  for (const cc of ['gcc', 'clang']) {
    const obj = path.join(tmpDir, `rt-sys64-${cc}.o`);
    execFileSync(cc, [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
      '-Wshadow', '-Wconversion', '-Wsign-conversion', '-Wstrict-prototypes', '-Wpedantic',
      '-c', RT_SYS64_C, '-o', obj,
    ], { env: CLEAN_ENV, timeout: 20000 });
    const defOut = execFileSync('nm', ['--defined-only', '-g', obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
    const exported = defOut
      .split('\n')
      .map(l => l.trim().split(/\s+/))
      .filter(p => p.length >= 3 && (p[1] === 'T' || p[1] === 'D' || p[1] === 'B' || p[1] === 'R'))
      .map(p => p[2])
      .sort();
    assert.deepEqual(exported, EXPECTED_EXPORTS, `${cc}: exported symbol set mismatch`);

    const undefOut = execFileSync('nm', ['-u', obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
    const r4Imports = undefOut
      .split('\n')
      .map(l => l.trim().split(/\s+/).pop() || '')
      .filter(s => s.startsWith('r4_') || s.startsWith('runelle_'))
      .sort();
    assert.deepEqual(r4Imports, [...ALLOWED_R4_IMPORTS].sort(), `${cc}: unexpected r4_* import set`);
  }

  // 2. Direct linux-x64 verification (functional + 160 MiB arena + 7 exit-3 traps + 14 exit-2 traps).
  const directJson = path.join(tmpDir, 'direct.json');
  execFileSync(process.execPath, [SYS64_VERIFY_JS, '--target', 'linux-x64', '--json', '--out', directJson], {
    stdio: 'pipe', timeout: 120000,
  });
  const direct = JSON.parse(fs.readFileSync(directJson, 'utf8'));
  assert.equal(direct.workloads.length, 22);
  assert.ok(direct.fwhtSummary && Math.abs(direct.fwhtSummary.norm1 - direct.fwhtSummary.norm0) < 1e-4);
  assert.deepEqual(direct.extraCompilersChecked, ['gcc', 'clang']);

  // 3. Emit cross-OS bundle for all 4 targets and verify linux-x64 natively + others compile-only.
  const bundleDir = path.join(tmpDir, 'bundle');
  execFileSync(process.execPath, [SYS64_VERIFY_JS, '--emit-bundle', bundleDir], {
    stdio: 'pipe', timeout: 180000,
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.targets).sort(), ['arm64-elf', 'arm64-macho', 'linux-x64', 'win64-coff']);

  const verifyJson = path.join(tmpDir, 'verify-linux.json');
  execFileSync(process.execPath, [SYS64_VERIFY_JS, '--verify-bundle', bundleDir, '--target', 'linux-x64', '--json', '--out', verifyJson], {
    stdio: 'pipe', timeout: 120000,
  });
  const verified = JSON.parse(fs.readFileSync(verifyJson, 'utf8'));
  assert.equal(verified.workloads.length, 22);
  assert.deepEqual(verified.fwhtSummary, direct.fwhtSummary);

  for (const target of ['win64-coff', 'arm64-macho', 'arm64-elf']) {
    const out = execFileSync(process.execPath, [SYS64_VERIFY_JS, '--verify-bundle', bundleDir, '--target', target, '--compile-only'], {
      encoding: 'utf8', timeout: 30000,
    });
    assert.match(out, /STAGE4-SYS64-CROSS-VERIFY PASS: mode=verify-bundle-compile-only/);
  }
});
