'use strict';

// Live documentation verification suite for:
//   - skills/runelle/SKILL.md
//   - docs/AGENT_GUIDE.md
//
// Parses every fenced `runelle` snippet in both documents, compiles and executes
// every Mode B snippet via tools/runelle-native.js (--opt base and --opt v3),
// compiles and executes every Stage-4 snippet via both rc4_3 and rc4opt_3 (plus
// rc4_dwarf where annotated), verifies all referenced CLI paths and stdlib
// modules/exports exist on disk, validates SKILL.md YAML frontmatter, checks for
// zero hardcoded workspace/home paths, and verifies tools/macos/SHA256SUMS (73/73).

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SKILL_PATH = path.join(REPO_ROOT, 'skills', 'runelle', 'SKILL.md');
const GUIDE_PATH = path.join(REPO_ROOT, 'docs', 'AGENT_GUIDE.md');
const SELF_PATH = __filename;
const NATIVE_CLI = path.join(REPO_ROOT, 'tools', 'runelle-native.js');
const SHA256SUMS_PATH = path.join(REPO_ROOT, 'tools', 'macos', 'SHA256SUMS');

const BOOT_DIR = path.join(REPO_ROOT, 'bootstrap');
const X64_DIR = path.join(BOOT_DIR, 'linux', 'x64');
const STAGE4_DIR = path.join(X64_DIR, 'stage4');
const RC3_SRC_PATH = path.join(X64_DIR, 'runellec.runelle');
const RC4_OPT_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RC4_DWARF_SRC_PATH = path.join(STAGE4_DIR, 'runellec4-dwarf.runelle');
const RT4_SRC_PATH = path.join(STAGE4_DIR, 'runtime-stage4.c');
const STAGE4_BUILD_SH = path.join(STAGE4_DIR, 'stage4-build.sh');
const STAGE4_CLI_SH = path.join(STAGE4_DIR, 'runelle-stage4.sh');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const IS_LINUX_X64 = process.platform === 'linux' && process.arch === 'x64';
const HAS_GDB = IS_LINUX_X64 && spawnSync('gdb', ['--version'], { encoding: 'utf8', env: CLEAN_ENV }).status === 0;
const VALID_TAGS = new Set(['modeb', 'modeb-spell', 'stage4', 'stage4-spell']);
const EXPECTED_SHA_PINS = 73;

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env = CLEAN_ENV } = opts;
  const r = spawnSync('/usr/bin/setpriv', [
    '--no-new-privs', '/usr/bin/prlimit', '--cpu=10', '--', exe, ...args,
  ], {
    cwd,
    env,
    input,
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

function assertCleanStackElf(exePath, env) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env, timeout: 20000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} must have non-executable GNU_STACK RW`);
}

function parseYamlFrontmatter(markdown) {
  markdown = markdown.replace(/\r\n/g, '\n');
  assert(markdown.startsWith('---\n'), 'SKILL.md must start with YAML frontmatter delimiter "---"');
  const endIdx = markdown.indexOf('\n---\n', 4);
  assert(endIdx !== -1, 'SKILL.md must close YAML frontmatter with "---"');
  const raw = markdown.slice(4, endIdx);
  const fields = {};
  for (const line of raw.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = /^([A-Za-z0-9_-]+):\s*(.+)$/.exec(line);
    assert(m, `Invalid YAML frontmatter line: ${line}`);
    const key = m[1];
    assert(!(key in fields), `Duplicate YAML frontmatter key: ${key}`);
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    fields[key] = val;
  }
  return fields;
}

function parseDirectiveProps(raw) {
  const props = {};
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && /\s/.test(raw[i])) i++;
    if (i >= n) break;
    const keyStart = i;
    while (i < n && /[A-Za-z0-9_-]/.test(raw[i])) i++;
    const key = raw.slice(keyStart, i);
    assert(key.length > 0, `Malformed runelle-test directive near: ${raw.slice(i)}`);
    assert(raw[i] === '=', `Expected '=' after key "${key}" in directive: ${raw}`);
    i++;
    let val = '';
    if (raw[i] === '"') {
      i++;
      while (i < n && raw[i] !== '"') {
        if (raw[i] === '\\' && i + 1 < n) {
          const esc = raw[++i];
          if (esc === 'n') val += '\n';
          else if (esc === 't') val += '\t';
          else if (esc === 'r') val += '\r';
          else val += esc;
          i++;
        } else {
          val += raw[i++];
        }
      }
      assert(raw[i] === '"', `Unterminated string for key "${key}" in directive: ${raw}`);
      i++;
    } else {
      const valStart = i;
      while (i < n && !/\s/.test(raw[i])) i++;
      val = raw.slice(valStart, i);
    }
    props[key] = val;
  }
  return props;
}

function extractRunelleSnippets(filePath) {
  const relFile = path.relative(REPO_ROOT, filePath).replace(/\\/g, '/');
  const lines = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const snippets = [];
  let pendingMeta = null;
  let pendingMetaLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const metaMatch = /^<!--\s*runelle-test:\s*(.*?)\s*-->$/.exec(line.trim());
    if (metaMatch) {
      pendingMeta = parseDirectiveProps(metaMatch[1]);
      pendingMetaLine = i + 1;
      continue;
    }

    const fenceMatch = /^```runelle(?:\s+(\S+))?\s*$/.exec(line);
    if (fenceMatch) {
      const startLine = i + 1;
      const tag = fenceMatch[1] || '';
      const bodyLines = [];
      i++;
      while (i < lines.length && lines[i].trim() !== '```') {
        bodyLines.push(lines[i]);
        i++;
      }
      assert(i < lines.length, `${relFile}:${startLine}: unclosed runelle code fence`);
      const meta = (pendingMeta && pendingMetaLine === startLine - 1) ? pendingMeta : null;
      snippets.push({
        file: relFile,
        line: startLine,
        tag,
        meta,
        code: bodyLines.join('\n') + '\n',
      });
      pendingMeta = null;
      pendingMetaLine = -1;
      continue;
    }

    if (line.trim() !== '') {
      pendingMeta = null;
      pendingMetaLine = -1;
    }
  }
  return snippets;
}

function extractRepoPaths(markdown) {
  const found = new Set();
  const prefixes = '(?:stdlib|tools|bootstrap|docs|compiler|editors|tests|skills)';
  const pathRe = new RegExp(`(?<![A-Za-z0-9_./-])((?:${prefixes}/[A-Za-z0-9_./-]+)|cli\\.js)(?![A-Za-z0-9_./-])`, 'g');
  // Strip ```text blocks (illustrative package manifests whose package-local paths like
  // tests/main_test.runelle live inside a scaffolded user project), while still checking
  // any stdlib/ references inside them separately below.
  const normalized = markdown.replace(/\r\n/g, '\n');
  const withoutTextBlocks = normalized.replace(/```text\n[\s\S]*?```/g, '');
  let m;
  while ((m = pathRe.exec(withoutTextBlocks)) !== null) {
    let candidate = m[1].replace(/[.,;:)]+$/, '');
    if (candidate.endsWith('/')) candidate = candidate.slice(0, -1);
    if (!candidate) continue;
    if (/[*{}<>]/.test(candidate)) continue;
    found.add(candidate);
  }
  const stdlibInTextRe = /(?<![A-Za-z0-9_./-])(stdlib\/[A-Za-z0-9_./-]+)(?![A-Za-z0-9_./-])/g;
  while ((m = stdlibInTextRe.exec(markdown)) !== null) {
    let candidate = m[1].replace(/[.,;:)]+$/, '');
    if (!/[*{}<>]/.test(candidate)) found.add(candidate);
  }
  return [...found].sort();
}

function bootstrapStage4Toolchain(rootDir, env) {
  const dir = path.join(rootDir, 'boot');
  fs.mkdirSync(dir, { recursive: true });

  const entrySrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'entry.S'), 'utf8')
    .replace(/^\.endmacro$/gm, '.endm');
  const runtimeSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'runtime.c'));
  fs.writeFileSync(path.join(dir, 'entry.S'), entrySrc);
  fs.writeFileSync(path.join(dir, 'runtime.c'), runtimeSrc);

  const entryObj = path.join(dir, 'entry.o');
  const runtimeObj = path.join(dir, 'runtime.o');
  const rt4Obj = path.join(dir, 'runtime-stage4.o');
  const rt4DbgObj = path.join(dir, 'runtime-stage4-dbg.o');

  execFileSync('cc', [
    '-c', 'entry.S', '-D__exit=_exit',
    ...['start', 'read', 'write', 'get', 'put', 'abort'].map(s => `-D_runelle_${s}=runelle_${s}`),
    '-o', entryObj,
  ], { cwd: dir, env, timeout: 20000 });
  execFileSync('cc', ['-O2', '-c', 'runtime.c', '-o', runtimeObj], { cwd: dir, env, timeout: 20000 });
  execFileSync('cc', ['-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4Obj], {
    cwd: dir, env, timeout: 20000,
  });
  execFileSync('cc', ['-g', '-O2', '-Wall', '-Wextra', '-Werror', '-c', RT4_SRC_PATH, '-o', rt4DbgObj], {
    cwd: dir, env, timeout: 20000,
  });

  const snapSrc = fs.readFileSync(path.join(BOOT_DIR, 'compiler.runelle'));
  const histSrc = fs.readFileSync(path.join(BOOT_DIR, 'darwin', 'compiler-f8228236.runelle'));
  const seedJs = fs.readFileSync(path.join(BOOT_DIR, 'seed.js'));
  const rc3Src = fs.readFileSync(RC3_SRC_PATH);
  fs.writeFileSync(path.join(dir, 'seed.js'), seedJs);
  fs.writeFileSync(path.join(dir, 'hist.runelle'), histSrc);
  execFileSync(process.execPath, ['seed.js', 'hist.runelle', 'seed.bin'], { cwd: dir, timeout: 20000 });

  const wrapLink = (name, raw) => {
    fs.writeFileSync(path.join(dir, `${name}.raw`), raw);
    execFileSync('as', ['--64', '-o', `${name}.o`], {
      cwd: dir, env,
      input: `.section .runelle,"ax",@progbits\n.globl _blobcode\n_blobcode:\n.incbin "${name}.raw"\n`,
      timeout: 20000,
    });
    execFileSync('cc', [runtimeObj, entryObj, `${name}.o`, '-Wl,-z,noexecstack', '-o', name], {
      cwd: dir, env, timeout: 20000,
    });
    return path.join(dir, name);
  };

  const s0 = wrapLink('s0', fs.readFileSync(path.join(dir, 'seed.bin')));
  const hist = wrapLink('hist', mustBounded(s0, histSrc, dir, env));
  const s1 = wrapLink('s1', mustBounded(hist, snapSrc, dir, env));
  const s3 = wrapLink('s3', mustBounded(s1, snapSrc, dir, env));
  const rc1 = wrapLink('rc1', mustBounded(s3, rc3Src, dir, env));

  const rc2Obj = path.join(dir, 'rc2.o');
  fs.writeFileSync(rc2Obj, mustBounded(rc1, rc3Src, dir, env));
  execFileSync('cc', [runtimeObj, entryObj, rc2Obj, '-Wl,-z,noexecstack', '-o', 'rc2'], { cwd: dir, env, timeout: 20000 });

  const rc3Obj = path.join(dir, 'rc3.o');
  fs.writeFileSync(rc3Obj, mustBounded(path.join(dir, 'rc2'), rc3Src, dir, env));
  execFileSync('cc', [runtimeObj, entryObj, rc3Obj, '-Wl,-z,noexecstack', '-o', 'rc3'], { cwd: dir, env, timeout: 20000 });
  const rc3Exe = path.join(dir, 'rc3');

  // Bootstrap Stage-4 baseline rc4_3 via stage4-build.sh
  const s4Dir = path.join(rootDir, 'rc4');
  execFileSync('/bin/sh', [
    STAGE4_BUILD_SH, 'bootstrap',
    '--runellec3', rc3Exe,
    '--entry-obj', entryObj,
    '--runtime-obj', rt4Obj,
    '--out-dir', s4Dir,
  ], { cwd: rootDir, env, timeout: 20000 });
  const rc4Exe = path.join(s4Dir, 'rc4_3');

  // Bootstrap Stage-4 optimizing compiler rc4opt_3 (verifying rc4opt_2.o === rc4opt_3.o)
  const optDir = path.join(rootDir, 'rc4opt');
  fs.mkdirSync(optDir, { recursive: true });
  const optSrc = fs.readFileSync(RC4_OPT_SRC_PATH);

  const o1 = mustBounded(rc4Exe, optSrc, optDir, env);
  fs.writeFileSync(path.join(optDir, 'rc4opt_1.o'), o1);
  execFileSync('cc', [rt4Obj, path.join(optDir, 'rc4opt_1.o'), '-Wl,-z,noexecstack', '-o', path.join(optDir, 'rc4opt_1')], {
    cwd: optDir, env, timeout: 20000,
  });

  const o2 = mustBounded(path.join(optDir, 'rc4opt_1'), optSrc, optDir, env);
  fs.writeFileSync(path.join(optDir, 'rc4opt_2.o'), o2);
  execFileSync('cc', [rt4Obj, path.join(optDir, 'rc4opt_2.o'), '-Wl,-z,noexecstack', '-o', path.join(optDir, 'rc4opt_2')], {
    cwd: optDir, env, timeout: 20000,
  });

  const o3 = mustBounded(path.join(optDir, 'rc4opt_2'), optSrc, optDir, env);
  fs.writeFileSync(path.join(optDir, 'rc4opt_3.o'), o3);
  assert(o2.equals(o3), 'Stage-4 optimizer fixed-point mismatch: rc4opt_2.o !== rc4opt_3.o');
  execFileSync('cc', [rt4Obj, path.join(optDir, 'rc4opt_3.o'), '-Wl,-z,noexecstack', '-o', path.join(optDir, 'rc4opt_3')], {
    cwd: optDir, env, timeout: 20000,
  });
  const rc4OptExe = path.join(optDir, 'rc4opt_3');

  // Build Stage-4 DWARF v4 compiler rc4_dwarf from rc4_3
  const dwarfDir = path.join(rootDir, 'rc4dwarf');
  fs.mkdirSync(dwarfDir, { recursive: true });
  const dwarfSrc = fs.readFileSync(RC4_DWARF_SRC_PATH);
  const dwarfObj = mustBounded(rc4Exe, dwarfSrc, dwarfDir, env);
  const dwarfObjPath = path.join(dwarfDir, 'rc4_dwarf.o');
  const rc4DwarfExe = path.join(dwarfDir, 'rc4_dwarf');
  fs.writeFileSync(dwarfObjPath, dwarfObj);
  execFileSync('cc', ['-g', rt4DbgObj, dwarfObjPath, '-Wl,-z,noexecstack', '-o', rc4DwarfExe], {
    cwd: dwarfDir, env, timeout: 20000,
  });

  return { rt4Obj, rt4DbgObj, rc4Exe, rc4OptExe, rc4DwarfExe };
}

test('1. skills/runelle/SKILL.md has valid YAML frontmatter and required metadata', () => {
  const md = fs.readFileSync(SKILL_PATH, 'utf8');
  const fm = parseYamlFrontmatter(md);
  assert.equal(fm.name, 'runelle', 'SKILL.md frontmatter name must be "runelle"');
  assert(typeof fm.description === 'string' && fm.description.length >= 40, 'SKILL.md description must be informative');
});

test('2. Zero hardcoded workspace/home paths and tools/macos/SHA256SUMS (73/73 PASS)', () => {
  const forbidden = [
    '/home/' + 'antigravity',
    'runelle-' + 'worktrees',
  ];
  for (const filePath of [SKILL_PATH, GUIDE_PATH, SELF_PATH]) {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const needle of forbidden) {
      assert(!content.includes(needle), `${path.relative(REPO_ROOT, filePath)} must not contain "${needle}"`);
    }
  }

  const shaLines = fs.readFileSync(SHA256SUMS_PATH, 'utf8').trimEnd().split('\n').filter(Boolean);
  assert.equal(shaLines.length, EXPECTED_SHA_PINS, `Expected ${EXPECTED_SHA_PINS} pins in tools/macos/SHA256SUMS`);
  if (process.platform === 'linux') {
    const res = spawnSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.equal(res.status, 0, `sha256sum failed: ${res.stderr}`);
  } else {
    const crypto = require('node:crypto');
    for (const line of shaLines) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
      assert(m, `Malformed SHA256SUMS line: ${line}`);
      const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO_ROOT, m[2]))).digest('hex');
      assert.equal(digest, m[1], `SHA-256 mismatch for ${m[2]}`);
    }
  }
});

test('3. Every referenced CLI path and stdlib file exists on disk, and AGENT_GUIDE catalogs 100% of stdlib exports', () => {
  const skillMd = fs.readFileSync(SKILL_PATH, 'utf8');
  const guideMd = fs.readFileSync(GUIDE_PATH, 'utf8');

  for (const [label, md] of [['skills/runelle/SKILL.md', skillMd], ['docs/AGENT_GUIDE.md', guideMd]]) {
    const refs = extractRepoPaths(md);
    assert(refs.length >= 10, `Expected >= 10 repo path references in ${label}, found ${refs.length}`);
    for (const rel of refs) {
      const full = path.join(REPO_ROOT, rel);
      assert(fs.existsSync(full), `${label} references missing path: ${rel}`);
    }
  }

  // Verify all 9 Mode B stdlib/*.runelle and all 18 Stage-4 stdlib/stage4/*.runelle files and exports are cataloged
  const modeBFiles = fs.readdirSync(path.join(REPO_ROOT, 'stdlib'))
    .filter(f => f.endsWith('.runelle'))
    .sort();
  const stage4Files = fs.readdirSync(path.join(REPO_ROOT, 'stdlib', 'stage4'))
    .filter(f => f.endsWith('.runelle'))
    .sort();
  assert.equal(modeBFiles.length, 9, `Expected 9 Mode B stdlib modules, got ${modeBFiles.length}`);
  assert.equal(stage4Files.length, 18, `Expected 18 Stage-4 stdlib modules, got ${stage4Files.length}`);

  const checkCatalog = (dirRel, files) => {
    for (const fname of files) {
      const rel = `${dirRel}/${fname}`;
      assert(guideMd.includes(rel), `docs/AGENT_GUIDE.md must document ${rel}`);
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
      for (const line of src.split('\n')) {
        const m = /^export\s+(?:fn|const)\s+([A-Za-z0-9_]+)/.exec(line);
        if (m) {
          const sym = m[1];
          assert(
            new RegExp(`\\b${sym}\\b`).test(guideMd),
            `docs/AGENT_GUIDE.md is missing exported symbol "${sym}" from ${rel}`
          );
        }
      }
    }
  };

  checkCatalog('stdlib', modeBFiles);
  checkCatalog('stdlib/stage4', stage4Files);
});

test.describe('4. Live snippet compilation & execution conformance across SKILL.md and AGENT_GUIDE.md', () => {
  const allSnippets = [
    ...extractRunelleSnippets(SKILL_PATH),
    ...extractRunelleSnippets(GUIDE_PATH),
  ];

  test('4a. Every fenced runelle snippet is tagged and both docs cover Mode B + Stage-4 in Standard & Spell', () => {
    assert(allSnippets.length >= 10, `Expected >= 10 live runelle snippets across both docs, found ${allSnippets.length}`);
    for (const s of allSnippets) {
      assert(
        VALID_TAGS.has(s.tag),
        `${s.file}:${s.line} has invalid or missing runelle fence tag "${s.tag}" (expected one of ${[...VALID_TAGS].join(', ')})`
      );
      assert(s.meta !== null, `${s.file}:${s.line} is missing preceding <!-- runelle-test: ... --> directive`);
    }

    for (const docRel of ['skills/runelle/SKILL.md', 'docs/AGENT_GUIDE.md']) {
      const tags = new Set(allSnippets.filter(s => s.file === docRel).map(s => s.tag));
      for (const required of VALID_TAGS) {
        assert(tags.has(required), `${docRel} must contain at least one \`\`\`runelle ${required} live snippet`);
      }
    }
  });

  test('4b. Every Mode B snippet compiles and runs identically under tools/runelle-native.js (--opt base and --opt v3)', () => {
    const modeBSnippets = allSnippets.filter(s => s.tag === 'modeb' || s.tag === 'modeb-spell');
    assert(modeBSnippets.length >= 4, `Expected >= 4 Mode B snippets, found ${modeBSnippets.length}`);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-agent-modeb-'));
    try {
      modeBSnippets.forEach((snippet, idx) => {
        const entryPath = path.join(tmp, `modeb_${idx}.runelle`);
        fs.writeFileSync(entryPath, snippet.code);
        const libs = snippet.meta.libs ? snippet.meta.libs.split(',').filter(Boolean) : [];
        const extended = snippet.meta.extended === 'true';
        const wantExit = Number(snippet.meta.exit ?? '0');

        const outputs = {};
        for (const opt of ['base', 'v3']) {
          const args = [NATIVE_CLI, 'run', entryPath, '--opt', opt];
          if (extended) args.push('--extended');
          for (const lib of libs) {
            const libAbs = path.join(REPO_ROOT, lib);
            assert(fs.existsSync(libAbs), `${snippet.file}:${snippet.line} references missing lib: ${lib}`);
            args.push('--lib', libAbs);
          }
          if (snippet.meta.input !== undefined) args.push('--input-text', snippet.meta.input);
          if (snippet.meta.fuel !== undefined) args.push('--fuel', snippet.meta.fuel);

          const res = spawnSync(process.execPath, args, {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 20000,
          });
          if (res.error) throw res.error;
          assert.equal(
            res.status,
            wantExit,
            `${snippet.file}:${snippet.line} (--opt ${opt}) exited ${res.status}, want ${wantExit}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`
          );

          if (snippet.meta.result !== undefined) {
            const gotOut = res.stdout.trim();
            assert.match(
              gotOut,
              new RegExp(`^${snippet.meta.result.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(remaining=\\d+\\)$`),
              `${snippet.file}:${snippet.line} (--opt ${opt}) unexpected stdout: ${gotOut}`
            );
          }
          if (snippet.meta.fault !== undefined) {
            const gotErr = res.stderr.trim();
            assert.match(
              gotErr,
              new RegExp(`^${snippet.meta.fault.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(remaining=\\d+\\)$`),
              `${snippet.file}:${snippet.line} (--opt ${opt}) unexpected stderr: ${gotErr}`
            );
          }
          outputs[opt] = { status: res.status, stdout: res.stdout, stderr: res.stderr };
        }

        assert.deepEqual(
          outputs.base,
          outputs.v3,
          `${snippet.file}:${snippet.line} diverged between --opt base and --opt v3`
        );
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test.describe('4c. Every Stage-4 snippet compiles and runs identically under rc4_3 and rc4opt_3 (plus rc4_dwarf where tagged)', { skip: !IS_LINUX_X64 }, () => {
    let tmp;
    let cleanEnv;
    let tools;

    test.before(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-agent-stage4-'));
      cleanEnv = { ...CLEAN_ENV, TMPDIR: tmp };
      tools = bootstrapStage4Toolchain(tmp, cleanEnv);
    });

    test.after(() => {
      if (tmp && fs.existsSync(tmp)) {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    test('compiles and executes all Stage-4 Standard & Spell snippets with exact rc4_3 === rc4opt_3 parity', () => {
      const s4Snippets = allSnippets.filter(s => s.tag === 'stage4' || s.tag === 'stage4-spell');
      assert(s4Snippets.length >= 6, `Expected >= 6 Stage-4 snippets, found ${s4Snippets.length}`);

      let dwarfChecked = 0;

      s4Snippets.forEach((snippet, idx) => {
        const srcPath = path.join(tmp, `s4_${idx}.runelle`);
        fs.writeFileSync(srcPath, snippet.code);
        const libs = snippet.meta.libs ? snippet.meta.libs.split(',').filter(Boolean) : [];
        const libArgs = [];
        for (const lib of libs) {
          const libAbs = path.join(REPO_ROOT, lib);
          assert(fs.existsSync(libAbs), `${snippet.file}:${snippet.line} references missing lib: ${lib}`);
          libArgs.push('--lib', libAbs);
        }

        const wantExit = Number(snippet.meta.exit ?? '0');
        const wantStdout = snippet.meta.stdout ?? '';

        const runCompiler = (label, compilerExe) => {
          const exePath = path.join(tmp, `s4_${idx}_${label}`);
          const buildRes = spawnSync('/bin/sh', [
            STAGE4_BUILD_SH, 'build',
            '--rc4', compilerExe,
            '--runtime-obj', tools.rt4Obj,
            ...libArgs,
            srcPath,
            '-o', exePath,
          ], { cwd: tmp, env: cleanEnv, encoding: 'utf8', timeout: 20000 });
          if (buildRes.error) throw buildRes.error;
          assert.equal(
            buildRes.status,
            0,
            `${snippet.file}:${snippet.line} (${label}) failed to build: ${buildRes.stderr}`
          );
          assertCleanStackElf(exePath, cleanEnv);

          const runRes = runBounded(exePath, [], { cwd: tmp, env: cleanEnv });
          return {
            status: runRes.status,
            stdout: runRes.stdout.toString('utf8').trim(),
            stderr: runRes.stderr.toString('utf8'),
          };
        };

        const baseOut = runCompiler('rc4_3', tools.rc4Exe);
        const optOut = runCompiler('rc4opt_3', tools.rc4OptExe);

        assert.equal(
          baseOut.status,
          wantExit,
          `${snippet.file}:${snippet.line} (rc4_3) exited ${baseOut.status}, want ${wantExit}\nstdout: ${baseOut.stdout}\nstderr: ${baseOut.stderr}`
        );
        assert.equal(
          optOut.status,
          baseOut.status,
          `${snippet.file}:${snippet.line} exit mismatch: rc4_3=${baseOut.status}, rc4opt_3=${optOut.status}`
        );
        assert.equal(
          baseOut.stdout,
          wantStdout,
          `${snippet.file}:${snippet.line} (rc4_3) stdout mismatch: got "${baseOut.stdout}", want "${wantStdout}"`
        );
        assert.equal(
          optOut.stdout,
          baseOut.stdout,
          `${snippet.file}:${snippet.line} stdout mismatch between rc4_3 ("${baseOut.stdout}") and rc4opt_3 ("${optOut.stdout}")`
        );

        if (snippet.meta.dwarf === 'true') {
          dwarfChecked++;
          const dwarfObjPath = path.join(tmp, `s4_${idx}_dwarf.o`);
          const dwarfBinPath = path.join(tmp, `s4_${idx}_dwarf`);
          const dRes = runBounded(tools.rc4DwarfExe, [...libArgs, '--src', srcPath], { cwd: tmp, env: cleanEnv });
          assert.equal(dRes.status, 0, `${snippet.file}:${snippet.line} (rc4_dwarf) failed: ${dRes.stderr.toString()}`);
          fs.writeFileSync(dwarfObjPath, dRes.stdout);
          execFileSync('cc', ['-g', tools.rt4DbgObj, dwarfObjPath, '-Wl,-z,noexecstack', '-o', dwarfBinPath], {
            cwd: tmp, env: cleanEnv, timeout: 20000,
          });
          assertCleanStackElf(dwarfBinPath, cleanEnv);

          const dRun = runBounded(dwarfBinPath, [], { cwd: tmp, env: cleanEnv });
          assert.equal(dRun.status, wantExit);
          assert.equal(dRun.stdout.toString('utf8').trim(), wantStdout);

          const reDump = spawnSync('readelf', ['--debug-dump=info,abbrev,line', dwarfBinPath], {
            encoding: 'utf8',
            env: cleanEnv,
            timeout: 20000,
            maxBuffer: 16 << 20,
          });
          assert.equal(reDump.status, 0, `readelf DWARF dump failed: ${reDump.stderr}`);
          assert.equal(reDump.stderr.trim(), '', `readelf DWARF warnings: ${reDump.stderr}`);

          if (snippet.meta.dwarfFn) {
            const symOut = execFileSync('readelf', ['-Ws', dwarfBinPath], { encoding: 'utf8', env: cleanEnv, timeout: 20000 });
            const symMatch = new RegExp(`^\\s*\\d+:\\s+([0-9a-f]+)\\s+\\d+\\s+FUNC\\s+\\S+\\s+DEFAULT\\s+\\d+\\s+${snippet.meta.dwarfFn}$`, 'm').exec(symOut);
            assert(symMatch, `Expected ELF FUNC symbol "${snippet.meta.dwarfFn}" in DWARF binary`);
            const a2l = execFileSync('addr2line', ['-e', dwarfBinPath, '-f', '-p', '0x' + symMatch[1]], {
              encoding: 'utf8', env: cleanEnv, timeout: 20000,
            });
            assert(a2l.includes(snippet.meta.dwarfFn), `addr2line output missing function name: ${a2l}`);
            assert(a2l.includes(path.basename(srcPath)), `addr2line output missing source file: ${a2l}`);

            if (HAS_GDB) {
              const gdbOut = execFileSync('gdb', [
                '--batch', '-nx',
                '-ex', 'set pagination off',
                '-ex', `break ${snippet.meta.dwarfFn}`,
                '-ex', 'run',
                '-ex', 'bt',
                '-ex', 'info args',
                dwarfBinPath,
              ], { cwd: tmp, env: cleanEnv, encoding: 'utf8', timeout: 20000 });
              assert(gdbOut.includes(snippet.meta.dwarfFn), `gdb backtrace missing ${snippet.meta.dwarfFn}:\n${gdbOut}`);
              assert(gdbOut.includes('limit = 5'), `gdb info args missing live parameter value:\n${gdbOut}`);
            }
          }
        }
      });

      assert(dwarfChecked >= 1, 'Expected at least 1 Stage-4 snippet verified with rc4_dwarf');
    });

    test('verifies documented runelle-stage4.sh init/lock/verify-lock/build/run/test workflow', () => {
      const projDir = path.join(tmp, 'agent_spell_pkg');
      const runCli = args => {
        const r = spawnSync('/bin/sh', [
          STAGE4_CLI_SH,
          '--rc4', tools.rc4Exe,
          '--runtime-obj', tools.rt4Obj,
          ...args,
        ], { cwd: tmp, env: cleanEnv, encoding: 'utf8', timeout: 20000 });
        if (r.error) throw r.error;
        assert.equal(r.status, 0, `runelle-stage4.sh ${args.join(' ')} exited ${r.status}: ${r.stderr}`);
        return r.stdout;
      };

      runCli(['init', projDir, 'agent_spell_pkg', '--spell']);
      runCli(['lock', projDir]);
      runCli(['verify-lock', projDir]);
      const outBin = path.join(tmp, 'agent_spell_pkg_bin');
      runCli(['build', projDir, '-o', outBin]);
      assertCleanStackElf(outBin, cleanEnv);
      const runOut = runCli(['run', projDir]);
      assert.equal(runOut.trim(), 'hello from agent_spell_pkg');
      const testOut = runCli(['test', projDir]);
      assert.match(testOut, /1\/1 passed/);
    });
  });
});
