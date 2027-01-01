'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const INDEX_DOC = path.join(REPO_ROOT, 'docs', 'STDLIB_STAGE6_INDEX.md');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT4_C = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_C = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SH_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const TARGETS = ['x64-elf', 'win64-coff', 'arm64-elf', 'arm64-macho'];

function resolveRc6(tmpDir) {
  if (process.env.RUNELLE_RC6 && fs.existsSync(process.env.RUNELLE_RC6)) {
    return process.env.RUNELLE_RC6;
  }
  if (fs.existsSync('/tmp/rc6_shared/rc6_3')) {
    return '/tmp/rc6_shared/rc6_3';
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Obj = path.join(tmpDir, 'runtime-stage4.o');
  const rt6Obj = path.join(tmpDir, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_C, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_C, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });
  const boot = bootstrapStage4Compilers(path.join(tmpDir, 'boot'), ['linux-x64']);
  const c4 = (compiler, srcBuf, outObj) => {
    const r = spawnSync(compiler, [], { input: srcBuf, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
    assert.equal(r.status, 0);
    fs.writeFileSync(outObj, r.stdout);
  };
  const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
  let prev4 = boot['linux-x64'];
  for (let i = 1; i <= 3; i++) {
    const o = path.join(tmpDir, `rc4opt_${i}.o`);
    const b = path.join(tmpDir, `rc4opt_${i}`);
    c4(prev4, rc4optSrc, o);
    execFileSync('gcc', ['-no-pie', o, rt4Obj, '-o', b], { env: CLEAN_ENV, timeout: 30000 });
    prev4 = b;
  }
  const s0Obj = path.join(tmpDir, 's0.o');
  const s0 = path.join(tmpDir, 's0');
  c4(prev4, fs.readFileSync(RC6_SSA_SRC), s0Obj);
  execFileSync('gcc', ['-no-pie', s0Obj, rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });
  let prev6 = s0;
  for (let i = 1; i <= 3; i++) {
    const o = path.join(tmpDir, `rc6_${i}.o`);
    const b = path.join(tmpDir, `rc6_${i}`);
    const r = spawnSync(prev6, [RC6_SH_SRC, '-o', o], { env: CLEAN_ENV, timeout: 60000 });
    assert.equal(r.status, 0);
    execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', b], { env: CLEAN_ENV, timeout: 30000 });
    prev6 = b;
  }
  return prev6;
}

function parseModuleMeta(srcText, fileName) {
  const modMatch = srcText.match(/^\s*(?:module|domain)\s+([A-Za-z_][A-Za-z0-9_]*)\b/m);
  const imports = [];
  for (const m of srcText.matchAll(/^\s*(?:import|access)\s+([A-Za-z_][A-Za-z0-9_]*)\b/gm)) {
    imports.push(m[1]);
  }
  return {
    fileName,
    baseName: fileName.replace(/\.runelle$/, ''),
    moduleName: modMatch ? modMatch[1] : null,
    imports,
    lines: srcText.split('\n').length,
  };
}

function topoSortModules(mods) {
  const byMod = new Map();
  for (const m of mods) {
    if (m.moduleName) byMod.set(m.moduleName, m);
  }
  const visited = new Set();
  const visiting = new Set();
  const ordered = [];

  function visit(m) {
    if (visited.has(m.fileName)) return;
    assert.ok(!visiting.has(m.fileName), `cyclic stdlib import involving ${m.fileName}`);
    visiting.add(m.fileName);
    for (const dep of m.imports) {
      const dm = byMod.get(dep);
      if (dm) visit(dm);
    }
    visiting.delete(m.fileName);
    visited.add(m.fileName);
    ordered.push(m);
  }

  for (const m of mods) visit(m);
  return ordered;
}

function extractArm64Text(target, buf) {
  if (target === 'arm64-elf') {
    assert.equal(buf.readUInt32LE(0), 0x464C457F);
    assert.equal(buf.readUInt16LE(18), 183);
    const shoff = Number(buf.readBigUInt64LE(40));
    const off = Number(buf.readBigUInt64LE(shoff + 64 + 24));
    const sz = Number(buf.readBigUInt64LE(shoff + 64 + 32));
    return buf.subarray(off, off + sz);
  }
  if (target === 'arm64-macho') {
    assert.equal(buf.readUInt32LE(0), 0xFEEDFACF);
    assert.equal(buf.readUInt32LE(4), 0x0100000C);
    const sz = Number(buf.readBigUInt64LE(32 + 72 + 40));
    const off = buf.readUInt32LE(32 + 72 + 48);
    return buf.subarray(off, off + sz);
  }
  throw new Error(`unexpected target ${target}`);
}

function validateTargetHeader(target, buf, label) {
  assert.ok(buf.length >= 64, `${label} (${target}) object too small: ${buf.length}B`);
  if (target === 'x64-elf') {
    assert.equal(buf.readUInt32LE(0), 0x464C457F, `${label}: invalid x64-elf magic`);
    assert.equal(buf.readUInt16LE(18), 62, `${label}: expected EM_X86_64`);
  } else if (target === 'win64-coff') {
    assert.equal(buf.readUInt16LE(0), 0x8664, `${label}: expected IMAGE_FILE_MACHINE_AMD64`);
  } else if (target === 'arm64-elf') {
    assert.equal(buf.readUInt32LE(0), 0x464C457F, `${label}: invalid arm64-elf magic`);
    assert.equal(buf.readUInt16LE(18), 183, `${label}: expected EM_AARCH64`);
  } else if (target === 'arm64-macho') {
    assert.equal(buf.readUInt32LE(0), 0xFEEDFACF, `${label}: invalid MH_MAGIC_64`);
    assert.equal(buf.readUInt32LE(4), 0x0100000C, `${label}: expected CPU_TYPE_ARM64`);
  }
}

test('Runelle 2.0 Stage-6 Stdlib Catalog: dynamic auto-discovery, RMI1 verification, 4-target identity, hygiene & index coverage', { skip: SKIP, timeout: 120000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-catalog-'));
  try {
    const rc6 = resolveRc6(tmp);
    const files = fs.readdirSync(STDLIB_DIR).filter(f => f.endsWith('.runelle')).sort();
    assert.ok(files.length >= 14, `expected >=14 stdlib/stage6 modules, found ${files.length}`);

    const rawMetas = files.map(fileName => {
      const fullPath = path.join(STDLIB_DIR, fileName);
      const srcText = fs.readFileSync(fullPath, 'utf8');
      return { ...parseModuleMeta(srcText, fileName), fullPath, srcText };
    });
    const ordered = topoSortModules(rawMetas);
    const rmiByModule = new Map();

    const forbiddenRe = new RegExp('bl' + 'ood', 'i');
    const homeRe = new RegExp('/home/' + 'antigravity');
    const legacyRtRe = new RegExp('\\b' + 'r4' + '_[a-zA-Z0-9_]+');

    let totalLines = 0;
    let totalFns = 0;
    let totalStructs = 0;
    let totalEnums = 0;
    let totalServices = 0;
    const seenModules = new Set();

    await t.test(`1. Hygiene audit across all ${ordered.length} stdlib/stage6/*.runelle modules & STDLIB_STAGE6_INDEX.md`, () => {
      assert.ok(fs.existsSync(INDEX_DOC), 'missing docs/STDLIB_STAGE6_INDEX.md');
      const indexText = fs.readFileSync(INDEX_DOC, 'utf8');
      assert.ok(indexText.length > 1000, 'STDLIB_STAGE6_INDEX.md unexpectedly short');
      assert.doesNotMatch(indexText, forbiddenRe, 'forbidden string found in STDLIB_STAGE6_INDEX.md');
      assert.doesNotMatch(indexText, homeRe, 'hardcoded home path found in STDLIB_STAGE6_INDEX.md');
      assert.doesNotMatch(indexText, legacyRtRe, 'legacy Stage-4 runtime call found in STDLIB_STAGE6_INDEX.md');

      for (const m of ordered) {
        totalLines += m.lines;
        assert.ok(m.moduleName, `${m.fileName} missing top-level module/domain declaration`);
        assert.ok(!seenModules.has(m.moduleName), `duplicate module name ${m.moduleName} in ${m.fileName}`);
        seenModules.add(m.moduleName);
        assert.doesNotMatch(m.srcText, legacyRtRe, `legacy Stage-4 symbol found in ${m.fileName}`);
        assert.doesNotMatch(m.srcText, forbiddenRe, `forbidden string found in ${m.fileName}`);
        assert.doesNotMatch(m.srcText, homeRe, `hardcoded home path found in ${m.fileName}`);
      }
    });

    await t.test(`2. Separate compilation (--lib --emit-rmi) & RMI1 contract audit for all ${ordered.length} modules`, () => {
      for (const m of ordered) {
        const outO = path.join(tmp, `${m.baseName}.o`);
        const outRmi = path.join(tmp, `${m.baseName}.rmi`);
        const impFlags = [];
        for (const dep of m.imports) {
          const depRmi = rmiByModule.get(dep);
          assert.ok(depRmi, `${m.fileName} imports unknown stdlib module ${dep}`);
          impFlags.push('--import-rmi', depRmi);
        }

        const res = spawnSync(rc6, [m.fullPath, '--lib', ...impFlags, '--emit-rmi', outRmi, '-o', outO], {
          env: CLEAN_ENV,
          encoding: 'utf8',
          timeout: 20000,
        });
        assert.equal(res.signal, null, `${m.fileName} compiler crashed with signal ${res.signal}`);
        assert.equal(res.status, 0, `${m.fileName} compile failed (${res.status}): ${res.stderr}`);

        const objBuf = fs.readFileSync(outO);
        validateTargetHeader('x64-elf', objBuf, m.fileName);

        const rmiText = fs.readFileSync(outRmi, 'utf8');
        assert.ok(rmiText.startsWith('RMI1\n'), `${m.fileName}: missing RMI1 header`);
        assert.ok(rmiText.trimEnd().endsWith('\nEND'), `${m.fileName}: missing END trailer`);
        assert.match(rmiText, /^HASH [0-9a-f]{16}$/m, `${m.fileName}: missing 16-hex RMI1 HASH`);
        assert.match(rmiText, new RegExp(`^MODULE ${m.moduleName}$`, 'm'), `${m.fileName}: MODULE line mismatch`);
        assert.match(rmiText, /^ABI sysv-x64$/m, `${m.fileName}: missing ABI line`);

        const fnCnt = (rmiText.match(/^FN /gm) || []).length;
        const stCnt = (rmiText.match(/^STRUCT /gm) || []).length;
        const enCnt = (rmiText.match(/^ENUM /gm) || []).length;
        const svCnt = (rmiText.match(/^SERVICE /gm) || []).length;
        assert.ok(fnCnt + stCnt + enCnt + svCnt > 0, `${m.fileName}: exports zero symbols in RMI1`);

        totalFns += fnCnt;
        totalStructs += stCnt;
        totalEnums += enCnt;
        totalServices += svCnt;
        rmiByModule.set(m.moduleName, outRmi);
      }
    });

    await t.test(`3. 4-target cross-OS compilation & bit-identical AArch64 .text across all ${ordered.length} modules`, () => {
      for (const m of ordered) {
        const impFlags = [];
        for (const dep of m.imports) {
          impFlags.push('--import-rmi', rmiByModule.get(dep));
        }
        const bufs = {};
        for (const tgt of TARGETS) {
          const ext = tgt === 'win64-coff' ? 'obj' : 'o';
          const outPath = path.join(tmp, `${m.baseName}_${tgt}.${ext}`);
          const res = spawnSync(rc6, [m.fullPath, '--lib', '--target', tgt, ...impFlags, '-o', outPath], {
            env: CLEAN_ENV,
            encoding: 'utf8',
            timeout: 20000,
          });
          assert.equal(res.signal, null, `${m.fileName} (${tgt}) crashed with ${res.signal}`);
          assert.equal(res.status, 0, `${m.fileName} (${tgt}) failed (${res.status}): ${res.stderr}`);
          const buf = fs.readFileSync(outPath);
          validateTargetHeader(tgt, buf, m.fileName);
          bufs[tgt] = buf;
        }
        const eText = extractArm64Text('arm64-elf', bufs['arm64-elf']);
        const mText = extractArm64Text('arm64-macho', bufs['arm64-macho']);
        assert.ok(
          eText.equals(mText),
          `${m.fileName}: arm64-elf (${eText.length}B) vs arm64-macho (${mText.length}B) .text mismatch`
        );
      }
    });

    await t.test(`4. Documentation index completeness (docs/STDLIB_STAGE6_INDEX.md covers all ${ordered.length} modules)`, () => {
      const indexText = fs.readFileSync(INDEX_DOC, 'utf8');
      const missingFiles = [];
      const missingMods = [];
      for (const m of ordered) {
        if (!indexText.includes(`\`${m.fileName}\``)) missingFiles.push(m.fileName);
        if (!indexText.includes(`\`${m.moduleName}\``)) missingMods.push(`${m.fileName} (${m.moduleName})`);
      }
      assert.deepEqual(missingFiles, [], `STDLIB_STAGE6_INDEX.md missing file entries: ${missingFiles.join(', ')}`);
      assert.deepEqual(missingMods, [], `STDLIB_STAGE6_INDEX.md missing module entries: ${missingMods.join(', ')}`);
    });

    t.diagnostic(
      `stdlib/stage6 catalog PASS: ${ordered.length} modules (${totalLines} lines), ` +
      `${totalFns} FNs, ${totalStructs} STRUCTs, ${totalEnums} ENUMs, ${totalServices} SERVICEs, ` +
      `4/4 targets & bit-identical ARM64 .text verified`
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
