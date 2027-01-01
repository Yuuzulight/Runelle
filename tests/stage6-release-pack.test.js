'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const PACKAGER = path.join(REPO_ROOT, 'tools', 'ci', 'package-stage6-release.js');
const RELEASE_WORKFLOW = path.join(REPO_ROOT, '.github', 'workflows', 'release-publish.yml');
const STDLIB_S6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const TOOLS_S6_DIR = path.join(REPO_ROOT, 'tools', 'stage6');

const SKIP_LINUX_X64 = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

// Construct hygiene needles dynamically so the test itself never embeds literal strings.
const FORBIDDEN_HOME = '/home/' + 'antigravity';
const FORBIDDEN_COMPETITOR = ['b', 'l', 'o', 'o', 'd'].join('');

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function runPackager(args) {
  return spawnSync(process.execPath, [PACKAGER, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 << 20,
    timeout: 180000,
  });
}

function mustRunPackager(args) {
  const res = runPackager(args);
  assert.equal(
    res.status,
    0,
    `package-stage6-release.js ${args.join(' ')} failed (${res.status}):\nstdout: ${res.stdout}\nstderr: ${res.stderr}`
  );
  return res;
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const item of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, item.name);
    const d = path.join(dst, item.name);
    if (item.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (item.isFile()) {
      fs.copyFileSync(s, d);
      fs.chmodSync(d, fs.statSync(s).mode & 0o777);
    }
  }
}

// Strict zero-dependency YAML parser covering the GitHub Actions workflow subset:
// block mappings, block sequences, flow sequences/maps, quoted scalars, block scalars,
// comment stripping, tab rejection, and duplicate-key rejection.
function parseScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?(?:0|[1-9][0-9]*)$/.test(s)) return Number(s);
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return JSON.parse(s);
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let cur = '';
    let quote = null;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quote) {
        cur += ch;
        if (ch === quote && inner[i - 1] !== '\\') quote = null;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
        cur += ch;
      } else if (ch === ',') {
        items.push(parseScalar(cur));
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) items.push(parseScalar(cur));
    return items;
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return {};
    const obj = {};
    for (const part of inner.split(',')) {
      const idx = part.indexOf(':');
      if (idx < 0) throw new Error(`Invalid flow map entry: ${part}`);
      obj[part.slice(0, idx).trim()] = parseScalar(part.slice(idx + 1));
    }
    return obj;
  }
  return s;
}

function stripInlineComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && (quote === "'" || line[i - 1] !== '\\')) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function splitKeyValue(trimmed) {
  let quote = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote && (quote === "'" || trimmed[i - 1] !== '\\')) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === ':' && (i + 1 === trimmed.length || trimmed[i + 1] === ' ')) {
      const key = trimmed.slice(0, i).trim().replace(/^['"]|['"]$/g, '');
      const val = trimmed.slice(i + 1).trim();
      return { key, val };
    }
  }
  return null;
}

function parseStrictYaml(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  function skipEmpty() {
    while (i < lines.length && (/^\s*$/.test(lines[i]) || /^\s*#/.test(lines[i]))) i++;
  }

  function indentOf(line) {
    let n = 0;
    while (n < line.length && line[n] === ' ') n++;
    if (line[n] === '\t') throw new Error(`YAML tab indentation forbidden at line ${i + 1}`);
    return n;
  }

  function readBlockScalar(parentIndent, chomp) {
    const out = [];
    let baseIndent = null;
    while (i < lines.length) {
      const raw = lines[i];
      if (/^\s*$/.test(raw)) {
        out.push('');
        i++;
        continue;
      }
      const ind = indentOf(raw);
      if (ind <= parentIndent) break;
      if (baseIndent === null) baseIndent = ind;
      if (ind < baseIndent) throw new Error(`Bad block scalar indentation at line ${i + 1}`);
      out.push(raw.slice(baseIndent));
      i++;
    }
    while (out.length > 0 && out[out.length - 1] === '' && chomp === '-') out.pop();
    return out.join('\n') + (chomp === '-' ? '' : '\n');
  }

  function parseNode(minIndent) {
    skipEmpty();
    if (i >= lines.length) return null;
    const ind = indentOf(lines[i]);
    if (ind < minIndent) return null;
    const clean = stripInlineComment(lines[i].slice(ind));
    return clean === '-' || clean.startsWith('- ') ? parseSeq(ind) : parseMap(ind);
  }

  function parseSeq(seqIndent) {
    const arr = [];
    while (true) {
      skipEmpty();
      if (i >= lines.length) break;
      const ind = indentOf(lines[i]);
      if (ind !== seqIndent) break;
      const clean = stripInlineComment(lines[i].slice(ind));
      if (clean !== '-' && !clean.startsWith('- ')) break;
      const afterDash = clean.slice(1).trim();
      i++;
      if (!afterDash) {
        arr.push(parseNode(seqIndent + 1));
        continue;
      }
      const kv = splitKeyValue(afterDash);
      if (kv) {
        const obj = {};
        const itemIndent = seqIndent + 2;
        if (kv.val === '|' || kv.val === '|-' || kv.val === '>' || kv.val === '>-') {
          obj[kv.key] = readBlockScalar(itemIndent, kv.val.endsWith('-') ? '-' : '');
        } else if (kv.val === '') {
          obj[kv.key] = parseNode(itemIndent + 1);
        } else {
          obj[kv.key] = parseScalar(kv.val);
        }
        while (true) {
          skipEmpty();
          if (i >= lines.length) break;
          const nextInd = indentOf(lines[i]);
          if (nextInd < itemIndent) break;
          if (nextInd !== itemIndent) throw new Error(`Unexpected indentation at line ${i + 1}`);
          const nextKv = splitKeyValue(stripInlineComment(lines[i].slice(nextInd)));
          if (!nextKv) throw new Error(`Expected mapping key at line ${i + 1}`);
          if (Object.prototype.hasOwnProperty.call(obj, nextKv.key)) {
            throw new Error(`Duplicate YAML key '${nextKv.key}' at line ${i + 1}`);
          }
          i++;
          if (nextKv.val === '|' || nextKv.val === '|-' || nextKv.val === '>' || nextKv.val === '>-') {
            obj[nextKv.key] = readBlockScalar(itemIndent, nextKv.val.endsWith('-') ? '-' : '');
          } else if (nextKv.val === '') {
            obj[nextKv.key] = parseNode(itemIndent + 1);
          } else {
            obj[nextKv.key] = parseScalar(nextKv.val);
          }
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(afterDash));
      }
    }
    return arr;
  }

  function parseMap(mapIndent) {
    const obj = {};
    while (true) {
      skipEmpty();
      if (i >= lines.length) break;
      const ind = indentOf(lines[i]);
      if (ind < mapIndent) break;
      if (ind !== mapIndent) throw new Error(`Unexpected indentation at line ${i + 1}`);
      const kv = splitKeyValue(stripInlineComment(lines[i].slice(ind)));
      if (!kv) throw new Error(`Expected mapping key at line ${i + 1}`);
      if (Object.prototype.hasOwnProperty.call(obj, kv.key)) {
        throw new Error(`Duplicate YAML key '${kv.key}' at line ${i + 1}`);
      }
      i++;
      if (kv.val === '|' || kv.val === '|-' || kv.val === '>' || kv.val === '>-') {
        obj[kv.key] = readBlockScalar(mapIndent, kv.val.endsWith('-') ? '-' : '');
      } else if (kv.val === '') {
        skipEmpty();
        obj[kv.key] = i < lines.length && indentOf(lines[i]) > mapIndent ? parseNode(mapIndent + 1) : null;
      } else {
        obj[kv.key] = parseScalar(kv.val);
      }
    }
    return obj;
  }

  const root = parseNode(0);
  skipEmpty();
  assert.equal(i, lines.length, `Unparsed trailing YAML near line ${i + 1}`);
  return root;
}

test('Stage-6 release packaging: reproducible double-build, 4-OS targets, --verify tampering rejection', { skip: SKIP_LINUX_X64, timeout: 540000 }, async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-pack-test-'));
  try {
    const dirA = path.join(workDir, 'linux-x64-a');
    const dirB = path.join(workDir, 'linux-x64-b');
    const tarA = path.join(workDir, 'runelle-2.0.0-stage6-linux-x64-a.tar.gz');
    const tarB = path.join(workDir, 'runelle-2.0.0-stage6-linux-x64-b.tar.gz');

    await t.test('1. linux-x64 double-build determinism, stdlib/stage6 inclusion, tarball & native rc6 smoke', () => {
      const resA = JSON.parse(mustRunPackager([
        '--target', 'linux-x64',
        '--version', '2.0.0',
        '--source-date-epoch', '1704067200',
        '--out', dirA,
        '--tarball', tarA,
        '--json',
      ]).stdout);
      const resB = JSON.parse(mustRunPackager([
        '--target', 'linux-x64',
        '--version', '2.0.0',
        '--source-date-epoch', '1704067200',
        '--out', dirB,
        '--tarball', tarB,
        '--json',
      ]).stdout);

      assert.equal(resA.ok, true);
      assert.equal(resB.ok, true);

      // Exact byte-for-byte determinism for MANIFEST.json, SHA256SUMS, and .tar.gz
      const manifestBufA = fs.readFileSync(path.join(dirA, 'MANIFEST.json'));
      const manifestBufB = fs.readFileSync(path.join(dirB, 'MANIFEST.json'));
      assert.ok(manifestBufA.equals(manifestBufB), 'MANIFEST.json must be byte-identical across double runs');
      assert.equal(resA.manifestSha256, resB.manifestSha256, 'manifestSha256 must match across double runs');

      const sumsBufA = fs.readFileSync(path.join(dirA, 'SHA256SUMS'));
      const sumsBufB = fs.readFileSync(path.join(dirB, 'SHA256SUMS'));
      assert.ok(sumsBufA.equals(sumsBufB), 'SHA256SUMS must be byte-identical across double runs');

      const tarBufA = fs.readFileSync(tarA);
      const tarBufB = fs.readFileSync(tarB);
      assert.ok(tarBufA.equals(tarBufB), 'Deterministic .tar.gz archives must be byte-identical');
      assert.equal(resA.tarball.sha256, resB.tarball.sha256);

      // Inspect MANIFEST.json metadata & file list
      const m = resA.manifest;
      assert.equal(m.schema, 'runelle.stage6.release-bundle.v1');
      assert.equal(m.version, '2.0.0');
      assert.equal(m.target, 'linux-x64');
      assert.equal(m.platform, 'linux-x64');
      assert.match(m.gitSha, /^[0-9a-f]{40}$/);
      assert.equal(m.compiler.path, 'bin/rc6');
      assert.equal(m.compiler.kind, 'executable');
      assert.equal(m.compiler.format, 'elf64-x64');

      const filePaths = new Set(m.files.map(f => f.path));
      assert.ok(filePaths.has('bin/rc6'), 'bundle must contain bin/rc6');
      assert.ok(filePaths.has('runtime/runtime-stage6-vheap.c'), 'bundle must contain runtime/runtime-stage6-vheap.c');
      assert.ok(filePaths.has('docs/STAGE6_ARCHITECTURE.md'), 'bundle must contain docs/STAGE6_ARCHITECTURE.md');

      // Verify stdlib/stage6/*.runelle discovery matches files on disk
      assert.ok(fs.existsSync(STDLIB_S6_DIR), 'stdlib/stage6/ directory should exist');
      const diskStdlib = fs.readdirSync(STDLIB_S6_DIR).filter(f => f.endsWith('.runelle')).sort();
      assert.ok(diskStdlib.length > 0, 'stdlib/stage6/ should contain .runelle modules');
      assert.equal(m.stdlibCount, diskStdlib.length, 'MANIFEST stdlibCount must match stdlib/stage6/*.runelle');
      for (const name of diskStdlib) {
        assert.ok(filePaths.has(`stdlib/stage6/${name}`), `bundle missing stdlib/stage6/${name}`);
      }

      // If tools/stage6/ is present, confirm its non-test files are staged
      if (fs.existsSync(TOOLS_S6_DIR)) {
        const diskTools = fs.readdirSync(TOOLS_S6_DIR)
          .filter(f => (
            !f.endsWith('.test.js') &&
            !f.endsWith('.o') &&
            !f.endsWith('.obj') &&
            !f.endsWith('.rmi') &&
            !f.startsWith('.') &&
            fs.statSync(path.join(TOOLS_S6_DIR, f)).isFile()
          ));
        for (const name of diskTools) {
          assert.ok(filePaths.has(`tools/stage6/${name}`), `bundle missing tools/stage6/${name}`);
        }
      }

      // Verify GNU sha256sum -c compatibility and --verify CLI
      execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: dirA, env: CLEAN_ENV });
      const verRes = JSON.parse(mustRunPackager(['--verify', dirA, '--json']).stdout);
      assert.equal(verRes.ok, true);
      assert.equal(verRes.fileCount, m.fileCount);
      assert.equal(verRes.stdlibCount, diskStdlib.length);

      // Extract tarball and verify extracted tree passes --verify and sha256sum -c
      const extDir = path.join(workDir, 'tar-extracted');
      fs.mkdirSync(extDir, { recursive: true });
      execFileSync('tar', ['-xzf', tarA, '-C', extDir], { env: CLEAN_ENV });
      const extractedRoot = path.join(extDir, resA.tarball.archiveRoot);
      mustRunPackager(['--verify', extractedRoot]);
      execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: extractedRoot, env: CLEAN_ENV });

      // Smoke-test staged bin/rc6 ELF hygiene + actual native compilation
      const stagedRc6 = path.join(dirA, 'bin', 'rc6');
      const ph = execFileSync('readelf', ['-W', '-l', stagedRc6], { encoding: 'utf8', env: CLEAN_ENV });
      assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/);
      const dyn = execFileSync('readelf', ['-d', stagedRc6], { encoding: 'utf8', env: CLEAN_ENV });
      const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(x => x[1]);
      assert.deepEqual(needed, ['libc.so.6']);
      assert.equal(fs.readFileSync(stagedRc6).includes(Buffer.from(FORBIDDEN_HOME)), false);

      const smokeSrc = path.join(workDir, 'smoke.runelle');
      const smokeObj = path.join(workDir, 'smoke.o');
      const smokeRt = path.join(workDir, 'smoke-rt.o');
      const smokeExe = path.join(workDir, 'smoke');
      fs.writeFileSync(
        smokeSrc,
        'program\nextern fn r6_print_i64(v: i64) -> i64\nfn main() -> i64 {\n  r6_print_i64(2027i64)\n  return 0i64\n}\n'
      );
      const cRes = spawnSync(stagedRc6, [smokeSrc, '--target', 'x64-elf', '-o', smokeObj], { env: CLEAN_ENV });
      assert.equal(cRes.status, 0, cRes.stderr ? cRes.stderr.toString() : '');
      execFileSync('cc', [
        '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic',
        '-c', path.join(dirA, 'runtime', 'runtime-stage6-vheap.c'), '-o', smokeRt,
      ], { env: CLEAN_ENV });
      execFileSync('cc', [smokeRt, smokeObj, '-Wl,-z,noexecstack', '-o', smokeExe], { env: CLEAN_ENV });
      const runOut = execFileSync(smokeExe, [], { encoding: 'utf8', env: CLEAN_ENV }).trim();
      assert.equal(runOut, '2027');
    });

    await t.test('Linux x64 installed developer tools on a Node-free PATH', () => {
      // Reuse the already verified distribution. The installer and all child tools
      // receive an explicit PATH containing only the native toolchain and utilities.
      execFileSync('python3', ['-I', path.join(__dirname, 'native-install.py'), dirA], {
        cwd: workDir, env: CLEAN_ENV, timeout: 300000, stdio: 'inherit',
      });
    });

    await t.test('2. Cross-OS targets (win64-coff, arm64-elf, arm64-macho) double-build determinism & --verify', () => {
      const hostRc6 = path.join(dirA, 'bin', 'rc6');
      const cases = [
        { targetArg: 'win64-coff', wantTarget: 'win64-coff', wantPlat: 'win64-x64', wantPath: 'bin/rc6.obj', wantFmt: 'coff-x64' },
        { targetArg: 'arm64-elf', wantTarget: 'arm64-elf', wantPlat: 'linux-arm64', wantPath: 'bin/rc6.o', wantFmt: 'elf64-arm64' },
        { targetArg: 'macos-arm64', wantTarget: 'arm64-macho', wantPlat: 'macos-arm64', wantPath: 'bin/rc6.o', wantFmt: 'macho64-arm64' },
      ];
      for (const tc of cases) {
        const out1 = path.join(workDir, `${tc.wantTarget}-1`);
        const out2 = path.join(workDir, `${tc.wantTarget}-2`);
        const t1 = path.join(workDir, `${tc.wantTarget}-1.tar.gz`);
        const t2 = path.join(workDir, `${tc.wantTarget}-2.tar.gz`);

        const r1 = JSON.parse(mustRunPackager([
          '--target', tc.targetArg, '--version', '2.0.0', '--source-date-epoch', '1704067200',
          '--rc6', hostRc6, '--out', out1, '--tarball', t1, '--json',
        ]).stdout);
        const r2 = JSON.parse(mustRunPackager([
          '--target', tc.targetArg, '--version', '2.0.0', '--source-date-epoch', '1704067200',
          '--rc6', hostRc6, '--out', out2, '--tarball', t2, '--json',
        ]).stdout);

        assert.equal(r1.manifest.target, tc.wantTarget);
        assert.equal(r1.manifest.platform, tc.wantPlat);
        assert.equal(r1.manifest.compiler.path, tc.wantPath);
        assert.equal(r1.manifest.compiler.kind, 'object');
        assert.equal(r1.manifest.compiler.format, tc.wantFmt);
        assert.equal(r1.manifestSha256, r2.manifestSha256, `${tc.wantTarget} MANIFEST.json must be deterministic`);
        assert.ok(fs.readFileSync(t1).equals(fs.readFileSync(t2)), `${tc.wantTarget} tarball must be deterministic`);

        mustRunPackager(['--verify', out1]);
        execFileSync('sha256sum', ['-c', 'SHA256SUMS'], { cwd: out1, env: CLEAN_ENV });
      }
    });

    await t.test('3. --verify rejects tampered payload, truncated file, missing file, injected file, bad checksum & bad binary', () => {
      // 3a. Same-length 1-byte tamper in docs/STAGE6_ARCHITECTURE.md
      const tByte = path.join(workDir, 'tamper-byte');
      copyDirRecursive(dirA, tByte);
      const docPath = path.join(tByte, 'docs', 'STAGE6_ARCHITECTURE.md');
      const docBuf = Buffer.from(fs.readFileSync(docPath));
      docBuf[0] = docBuf[0] ^ 0x01;
      fs.writeFileSync(docPath, docBuf);
      const rByte = runPackager(['--verify', tByte]);
      assert.notEqual(rByte.status, 0, '--verify must fail on 1-byte payload tamper');
      assert.match(rByte.stderr, /SHA-256 mismatch/);

      // 3b. Appended byte in runtime/runtime-stage6-vheap.c
      const tSize = path.join(workDir, 'tamper-size');
      copyDirRecursive(dirA, tSize);
      fs.appendFileSync(path.join(tSize, 'runtime', 'runtime-stage6-vheap.c'), '\n');
      const rSize = runPackager(['--verify', tSize]);
      assert.notEqual(rSize.status, 0, '--verify must fail on file size modification');
      assert.match(rSize.stderr, /Byte size mismatch/);

      // 3c. Missing file
      const tMiss = path.join(workDir, 'tamper-missing');
      copyDirRecursive(dirA, tMiss);
      fs.unlinkSync(path.join(tMiss, 'docs', 'STAGE6_ARCHITECTURE.md'));
      const rMiss = runPackager(['--verify', tMiss]);
      assert.notEqual(rMiss.status, 0, '--verify must fail on missing file');
      assert.match(rMiss.stderr, /Missing bundle file/);

      // 3d. Unexpected injected extra file
      const tExtra = path.join(workDir, 'tamper-extra');
      copyDirRecursive(dirA, tExtra);
      fs.writeFileSync(path.join(tExtra, 'injected.txt'), 'unlisted\n');
      const rExtra = runPackager(['--verify', tExtra]);
      assert.notEqual(rExtra.status, 0, '--verify must fail on unexpected injected file');
      assert.match(rExtra.stderr, /Unexpected extra file/);

      // 3e. Tampered SHA256SUMS line
      const tSums = path.join(workDir, 'tamper-sums');
      copyDirRecursive(dirA, tSums);
      const sumsFile = path.join(tSums, 'SHA256SUMS');
      const origSums = fs.readFileSync(sumsFile, 'utf8');
      const flippedChar = origSums[0] === '0' ? '1' : '0';
      fs.writeFileSync(sumsFile, flippedChar + origSums.slice(1));
      const rSums = runPackager(['--verify', tSums]);
      assert.notEqual(rSums.status, 0, '--verify must fail on tampered SHA256SUMS');
      assert.match(rSums.stderr, /SHA256SUMS digest mismatch/);

      // 3f. Tampered MANIFEST.json digest
      const tMan = path.join(workDir, 'tamper-manifest');
      copyDirRecursive(dirA, tMan);
      const manFile = path.join(tMan, 'MANIFEST.json');
      const manObj = JSON.parse(fs.readFileSync(manFile, 'utf8'));
      manObj.files[0].sha256 = '0'.repeat(64);
      fs.writeFileSync(manFile, JSON.stringify(manObj, null, 2) + '\n');
      const rMan = runPackager(['--verify', tMan]);
      assert.notEqual(rMan.status, 0, '--verify must fail on tampered MANIFEST.json');

      // 3g. Invalid binary format even if MANIFEST.json and SHA256SUMS are recomputed
      const tBin = path.join(workDir, 'tamper-bin-format');
      copyDirRecursive(dirA, tBin);
      const fakeBin = Buffer.from('not-an-elf-binary-at-all-0123456789012345678901234567890123456789');
      const fakeSha = sha256Hex(fakeBin);
      fs.writeFileSync(path.join(tBin, 'bin', 'rc6'), fakeBin);
      const mBin = JSON.parse(fs.readFileSync(path.join(tBin, 'MANIFEST.json'), 'utf8'));
      const entry = mBin.files.find(f => f.path === 'bin/rc6');
      mBin.totalBytes = mBin.totalBytes - entry.bytes + fakeBin.length;
      entry.bytes = fakeBin.length;
      entry.sha256 = fakeSha;
      mBin.compiler.bytes = fakeBin.length;
      mBin.compiler.sha256 = fakeSha;
      fs.writeFileSync(path.join(tBin, 'MANIFEST.json'), JSON.stringify(mBin, null, 2) + '\n');
      fs.writeFileSync(
        path.join(tBin, 'SHA256SUMS'),
        mBin.files.map(f => `${f.sha256}  ${f.path}`).join('\n') + '\n'
      );
      const rBin = runPackager(['--verify', tBin]);
      assert.notEqual(rBin.status, 0, '--verify must reject non-ELF bin/rc6 even with recomputed digests');
      assert.match(rBin.stderr, /bad ELF magic/);
    });

    await t.test('4. --prebuilt-rc6 parity, --object-only staging, and cross-arch binary rejection', () => {
      const preOut = path.join(workDir, 'prebuilt-linux-x64');
      const preTar = path.join(workDir, 'prebuilt-linux-x64.tar.gz');
      const preRes = JSON.parse(mustRunPackager([
        '--target', 'linux-x64',
        '--version', '2.0.0',
        '--source-date-epoch', '1704067200',
        '--prebuilt-rc6', path.join(dirA, 'bin', 'rc6'),
        '--out', preOut,
        '--tarball', preTar,
        '--json',
      ]).stdout);
      assert.equal(preRes.compilerSource, 'prebuilt');
      assert.ok(
        fs.readFileSync(path.join(preOut, 'MANIFEST.json')).equals(fs.readFileSync(path.join(dirA, 'MANIFEST.json'))),
        '--prebuilt-rc6 bundle MANIFEST.json must be byte-identical to native staged bundle'
      );
      assert.ok(
        fs.readFileSync(preTar).equals(fs.readFileSync(tarA)),
        '--prebuilt-rc6 tarball must be byte-identical to native staged tarball'
      );
      mustRunPackager(['--verify', preOut]);

      // Reject passing an ELF64 x64 binary as a Win64 PE64 executable
      const badPre = runPackager([
        '--target', 'win64-coff',
        '--version', '2.0.0',
        '--prebuilt-rc6', path.join(dirA, 'bin', 'rc6'),
        '--out', path.join(workDir, 'bad-prebuilt'),
      ]);
      assert.notEqual(badPre.status, 0, '--prebuilt-rc6 must reject wrong target binary format');
      assert.match(badPre.stderr, /MZ header/);

      // --object-only stages ELF64 ET_REL object on linux-x64 and verifies cleanly
      const objOut = path.join(workDir, 'linux-x64-obj-only');
      const objRes = JSON.parse(mustRunPackager([
        '--target', 'linux-x64',
        '--version', '2.0.0',
        '--source-date-epoch', '1704067200',
        '--rc6', path.join(dirA, 'bin', 'rc6'),
        '--object-only',
        '--out', objOut,
        '--json',
      ]).stdout);
      assert.equal(objRes.manifest.compiler.path, 'bin/rc6.o');
      assert.equal(objRes.manifest.compiler.kind, 'object');
      assert.equal(objRes.manifest.compiler.format, 'elf64-x64');
      mustRunPackager(['--verify', objOut]);
    });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('YAML validation & structure of .github/workflows/release-publish.yml + release hygiene', () => {
  const rawYaml = fs.readFileSync(RELEASE_WORKFLOW, 'utf8');
  const parsed = parseStrictYaml(rawYaml);

  assert.equal(parsed.name, 'Publish Runelle Release Assets');
  assert.ok(parsed.on, 'workflow must define triggers');
  assert.ok(parsed.on.push && Array.isArray(parsed.on.push.tags), 'workflow must trigger on push tags');
  assert.ok(parsed.on.push.tags.includes('v2.*'), 'workflow must trigger on v2.* tags');
  assert.ok(parsed.on.workflow_dispatch && parsed.on.workflow_dispatch.inputs, 'workflow must retain workflow_dispatch');
  assert.ok(parsed.on.workflow_dispatch.inputs.tag, 'workflow_dispatch must retain tag input');
  assert.ok(parsed.on.workflow_dispatch.inputs.version, 'workflow_dispatch must retain version input');
  assert.ok(parsed.on.workflow_dispatch.inputs.source_date_epoch, 'workflow_dispatch must retain source_date_epoch input');
  assert.ok(parsed.on.workflow_dispatch.inputs.include_stage6, 'workflow_dispatch must expose include_stage6 input');
  assert.equal(parsed.permissions && parsed.permissions.contents, 'write');

  // Verify all 5 existing v1.x jobs remain intact
  const jobs = parsed.jobs;
  for (const j of ['build-linux-x64', 'link-linux-arm64', 'link-darwin-arm64', 'link-win64', 'package-and-upload']) {
    assert.ok(jobs[j], `existing v1.x release job missing: ${j}`);
  }

  // Verify all 5 additive Runelle 2.0 / Stage-6 4-OS jobs exist and wire cleanly
  assert.ok(jobs['stage6-build-linux-x64'], 'missing stage6-build-linux-x64 job');
  assert.equal(jobs['stage6-build-linux-x64']['runs-on'], 'ubuntu-24.04');

  assert.ok(jobs['stage6-link-linux-arm64'], 'missing stage6-link-linux-arm64 job');
  assert.equal(jobs['stage6-link-linux-arm64']['runs-on'], 'ubuntu-24.04-arm');
  assert.deepEqual(jobs['stage6-link-linux-arm64'].needs, ['stage6-build-linux-x64']);

  assert.ok(jobs['stage6-link-macos-arm64'], 'missing stage6-link-macos-arm64 job');
  assert.equal(jobs['stage6-link-macos-arm64']['runs-on'], 'macos-14');
  assert.deepEqual(jobs['stage6-link-macos-arm64'].needs, ['stage6-build-linux-x64']);

  assert.ok(jobs['stage6-link-win64-x64'], 'missing stage6-link-win64-x64 job');
  assert.equal(jobs['stage6-link-win64-x64']['runs-on'], 'windows-latest');
  assert.deepEqual(jobs['stage6-link-win64-x64'].needs, ['stage6-build-linux-x64']);

  const pkgJob = jobs['stage6-package-and-upload'];
  assert.ok(pkgJob, 'missing stage6-package-and-upload job');
  assert.equal(pkgJob['runs-on'], 'ubuntu-24.04');
  assert.deepEqual(pkgJob.needs, [
    'stage6-build-linux-x64',
    'stage6-link-linux-arm64',
    'stage6-link-macos-arm64',
    'stage6-link-win64-x64',
  ]);

  const uploadRun = pkgJob.steps.map(s => s.run || '').join('\n');
  for (const plat of ['linux-x64', 'win64-x64', 'macos-arm64', 'linux-arm64']) {
    assert.ok(uploadRun.includes(`stage6-${plat}.tar.gz`), `stage6-package-and-upload missing ${plat} archive`);
  }
  assert.ok(uploadRun.includes('SHA256SUMS-stage6'), 'stage6-package-and-upload missing SHA256SUMS-stage6');

  // Cross-validate with system python3 PyYAML when installed
  const pyCheck = spawnSync('/usr/bin/python3', [
    '-c',
    'import sys, yaml; d = yaml.safe_load(open(sys.argv[1], encoding="utf-8")); assert isinstance(d, dict) and "jobs" in d',
    RELEASE_WORKFLOW,
  ], { encoding: 'utf8' });
  if (!pyCheck.error && pyCheck.status !== 0 && !/No module named 'yaml'/.test(pyCheck.stderr || '')) {
    assert.fail(`PyYAML validation failed for release-publish.yml: ${pyCheck.stderr}`);
  }

  // Hygiene check across all 3 owned files: zero local home paths, zero forbidden competitor names
  for (const filePath of [PACKAGER, RELEASE_WORKFLOW, __filename]) {
    const txt = fs.readFileSync(filePath, 'utf8');
    assert.equal(txt.includes(FORBIDDEN_HOME), false, `Forbidden home path leaked in ${path.basename(filePath)}`);
    assert.equal(
      txt.toLowerCase().includes(FORBIDDEN_COMPETITOR),
      false,
      `Forbidden competitor string leaked in ${path.basename(filePath)}`
    );
  }
});
