'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

// Construct forbidden path needles via concatenation so this test file itself
// never contains literal local workspace or cross-worktree strings.
const FORBIDDEN_HOME = '/home/' + 'antigravity';
const FORBIDDEN_WORKTREE = 'runelle-' + 'worktrees/';

const MATRIX_WORKFLOW = path.join(REPO_ROOT, '.github/workflows/runelle-standalone-matrix.yml');
const RTX_WORKFLOW = path.join(REPO_ROOT, '.github/workflows/rtx5080-gpu-qualify.yml');
const COLAB_NOTEBOOK = path.join(REPO_ROOT, 'compiler/cuda-kit/runelle-colab-gpu.ipynb');
const CROSS_VERIFY = path.join(REPO_ROOT, 'tools/ci/native-cross-verify.js');
const STAGE4_CROSS_VERIFY = path.join(REPO_ROOT, 'tools/ci/stage4-cross-verify.js');
const SHA256SUMS = path.join(REPO_ROOT, 'tools/macos/SHA256SUMS');

// Strict zero-dependency YAML parser supporting the full GitHub Actions subset:
// block mappings, block sequences, flow lists/maps, single/double-quoted scalars,
// block scalars (|, >, |-, >-), comments, and duplicate-key / tab rejection.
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
      const k = part.slice(0, idx).trim();
      const v = parseScalar(part.slice(idx + 1));
      obj[k] = v;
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
    while (i < lines.length) {
      const raw = lines[i];
      if (/^\s*$/.test(raw) || /^\s*#/.test(raw)) {
        i++;
      } else {
        break;
      }
    }
  }

  function indentOf(line) {
    let n = 0;
    while (n < line.length && line[n] === ' ') n++;
    if (line[n] === '\t') throw new Error(`YAML tab indentation forbidden at line ${i + 1}`);
    return n;
  }

  function readBlockScalar(parentIndent, chomp) {
    const blockLines = [];
    let baseIndent = null;
    while (i < lines.length) {
      const raw = lines[i];
      if (/^\s*$/.test(raw)) {
        blockLines.push('');
        i++;
        continue;
      }
      const ind = indentOf(raw);
      if (ind <= parentIndent) break;
      if (baseIndent === null) baseIndent = ind;
      if (ind < baseIndent) throw new Error(`Bad block scalar indentation at line ${i + 1}`);
      blockLines.push(raw.slice(baseIndent));
      i++;
    }
    while (blockLines.length > 0 && blockLines[blockLines.length - 1] === '' && chomp === '-') {
      blockLines.pop();
    }
    return blockLines.join('\n') + (chomp === '-' ? '' : '\n');
  }

  function parseNode(minIndent) {
    skipEmpty();
    if (i >= lines.length) return null;
    const ind = indentOf(lines[i]);
    if (ind < minIndent) return null;
    const clean = stripInlineComment(lines[i].slice(ind));
    if (clean === '-' || clean.startsWith('- ')) {
      return parseSeq(ind);
    }
    return parseMap(ind);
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
        // Read remaining sibling keys in this sequence item map
        while (true) {
          skipEmpty();
          if (i >= lines.length) break;
          const nextInd = indentOf(lines[i]);
          if (nextInd < itemIndent) break;
          if (nextInd !== itemIndent) throw new Error(`Unexpected indentation at line ${i + 1}`);
          const nextClean = stripInlineComment(lines[i].slice(nextInd));
          const nextKv = splitKeyValue(nextClean);
          if (!nextKv) throw new Error(`Expected mapping key at line ${i + 1}: ${nextClean}`);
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
      const clean = stripInlineComment(lines[i].slice(ind));
      const kv = splitKeyValue(clean);
      if (!kv) throw new Error(`Expected mapping key at line ${i + 1}: ${clean}`);
      if (Object.prototype.hasOwnProperty.call(obj, kv.key)) {
        throw new Error(`Duplicate YAML key '${kv.key}' at line ${i + 1}`);
      }
      i++;
      if (kv.val === '|' || kv.val === '|-' || kv.val === '>' || kv.val === '>-') {
        obj[kv.key] = readBlockScalar(mapIndent, kv.val.endsWith('-') ? '-' : '');
      } else if (kv.val === '') {
        skipEmpty();
        if (i < lines.length && indentOf(lines[i]) > mapIndent) {
          obj[kv.key] = parseNode(mapIndent + 1);
        } else {
          obj[kv.key] = null;
        }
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

function crossValidateYamlWithSystemParser(filePath) {
  // Prefer Python PyYAML if available; otherwise cross-check with Ruby's stdlib Psych YAML.safe_load.
  const py = spawnSync('python3', ['-c', 'import json, sys, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))', filePath], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (!py.error && py.status === 0) {
    return { parser: 'python3-pyyaml', doc: JSON.parse(py.stdout) };
  }
  const rb = spawnSync('ruby', ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(File.read(ARGV[0])))', filePath], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (!rb.error && rb.status === 0) {
    return { parser: 'ruby-psych', doc: JSON.parse(rb.stdout) };
  }
  return null;
}

function collectRunText(job) {
  return (job.steps || [])
    .map(s => (typeof s.run === 'string' ? s.run : ''))
    .join('\n');
}

function collectUses(job) {
  return (job.steps || [])
    .map(s => s.uses)
    .filter(Boolean);
}

test('runelle-standalone-matrix.yml is valid YAML with required cross-OS jobs, permissions, concurrency, and existing script refs', () => {
  assert.equal(fs.existsSync(MATRIX_WORKFLOW), true, 'Missing .github/workflows/runelle-standalone-matrix.yml');
  const text = fs.readFileSync(MATRIX_WORKFLOW, 'utf8');
  assert.equal(text.includes(FORBIDDEN_HOME), false, 'Hardcoded local home path found in matrix workflow');
  assert.equal(text.includes(FORBIDDEN_WORKTREE), false, 'Hardcoded worktree path found in matrix workflow');

  const doc = parseStrictYaml(text);
  const sysCheck = crossValidateYamlWithSystemParser(MATRIX_WORKFLOW);
  if (sysCheck) {
    assert.deepEqual(Object.keys(sysCheck.doc.jobs), Object.keys(doc.jobs), `${sysCheck.parser} job keys mismatch`);
  }

  // Triggers: push, pull_request, workflow_dispatch
  assert.equal(typeof doc.on, 'object');
  assert.equal(Object.prototype.hasOwnProperty.call(doc.on, 'push'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(doc.on, 'pull_request'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(doc.on, 'workflow_dispatch'), true);

  // Least-privilege permissions & concurrency cancellation
  assert.deepEqual(doc.permissions, { contents: 'read' });
  assert.equal(typeof doc.concurrency?.group, 'string');
  assert.equal(doc.concurrency['cancel-in-progress'], true);

  // All 5 required jobs and runners
  const jobs = doc.jobs;
  assert.deepEqual(Object.keys(jobs), [
    'linux-x64-unified',
    'windows-x64-native',
    'macos-arm64-native',
    'linux-arm64-native',
    'cross-platform-offline-check',
  ]);
  assert.equal(jobs['linux-x64-unified']['runs-on'], 'ubuntu-24.04');
  assert.equal(jobs['windows-x64-native']['runs-on'], 'windows-latest');
  assert.equal(jobs['macos-arm64-native']['runs-on'], 'macos-15');
  assert.equal(jobs['linux-arm64-native']['runs-on'], 'ubuntu-24.04-arm');
  assert.equal(jobs['cross-platform-offline-check']['runs-on'], 'ubuntu-24.04');

  // linux-x64-unified checks
  const linRun = collectRunText(jobs['linux-x64-unified']);
  assert.match(linRun, /\bgdb\b/);
  assert.match(linRun, /sha256sum --quiet -c tools\/macos\/SHA256SUMS/);
  assert.match(linRun, /node tools\/runelle-unified-check\.js/);
  assert.match(linRun, /node tools\/ci\/native-cross-verify\.js --target linux-x64/);
  assert.match(linRun, /node tools\/ci\/stage4-cross-verify\.js --emit-bundle stage4-cross-bundle/);
  assert.match(linRun, /node tools\/ci\/stage4-cross-verify\.js --target linux-x64 --verify-bundle stage4-cross-bundle/);
  assert.match(linRun, /node tools\/runelle-native\.js build/);
  assert.match(linRun, /node tools\/runelle-native\.js simd-build/);
  assert.match(linRun, /tests\/ci-and-colab\.test\.js/);
  assert.equal(collectUses(jobs['linux-x64-unified']).includes('dtolnay/rust-toolchain@stable'), true);
  const s4Upload = (jobs['linux-x64-unified'].steps || []).find(
    s => typeof s.uses === 'string' && s.uses === 'actions/upload-artifact@v4' && s.with?.name === 'stage4-cross-bundle'
  );
  assert(s4Upload, 'Missing actions/upload-artifact@v4 step for stage4-cross-bundle');
  assert.equal(s4Upload.with['retention-days'], 1);

  // windows-x64-native checks
  assert.deepEqual(jobs['windows-x64-native'].needs, ['linux-x64-unified']);
  const winRun = collectRunText(jobs['windows-x64-native']);
  assert.equal(collectUses(jobs['windows-x64-native']).some(u => u.startsWith('ilammy/msvc-dev-cmd@')), true);
  assert(
    (jobs['windows-x64-native'].steps || []).some(
      s => s.uses === 'actions/download-artifact@v4' && s.with?.name === 'stage4-cross-bundle'
    ),
    'Missing actions/download-artifact@v4 step in windows-x64-native'
  );
  assert.match(winRun, /node tools\/ci\/native-cross-verify\.js --target win64-coff/);
  assert.match(winRun, /node tools\/ci\/stage4-cross-verify\.js --target win64-coff --verify-bundle stage4-cross-bundle/);
  assert.match(winRun, /tools\/runelle-native\.test\.js/);

  // macos-arm64-native checks
  assert.deepEqual(jobs['macos-arm64-native'].needs, ['linux-x64-unified']);
  const macRun = collectRunText(jobs['macos-arm64-native']);
  assert.match(macRun, /shasum -a 256 -c tools\/macos\/SHA256SUMS/);
  assert(
    (jobs['macos-arm64-native'].steps || []).some(
      s => s.uses === 'actions/download-artifact@v4' && s.with?.name === 'stage4-cross-bundle'
    ),
    'Missing actions/download-artifact@v4 step in macos-arm64-native'
  );
  assert.match(macRun, /node tools\/ci\/native-cross-verify\.js --target arm64-macho/);
  assert.match(macRun, /node tools\/ci\/stage4-cross-verify\.js --target arm64-macho --verify-bundle stage4-cross-bundle/);

  // linux-arm64-native checks
  assert.deepEqual(jobs['linux-arm64-native'].needs, ['linux-x64-unified']);
  const armRun = collectRunText(jobs['linux-arm64-native']);
  assert.match(armRun, /sha256sum --quiet -c tools\/macos\/SHA256SUMS/);
  assert(
    (jobs['linux-arm64-native'].steps || []).some(
      s => s.uses === 'actions/download-artifact@v4' && s.with?.name === 'stage4-cross-bundle'
    ),
    'Missing actions/download-artifact@v4 step in linux-arm64-native'
  );
  assert.match(armRun, /node tools\/ci\/native-cross-verify\.js --target arm64-elf/);
  assert.match(armRun, /node tools\/ci\/stage4-cross-verify\.js --target arm64-elf --verify-bundle stage4-cross-bundle/);

  // cross-platform-offline-check checks
  const offRun = collectRunText(jobs['cross-platform-offline-check']);
  assert.match(offRun, /bootstrap\/linux\/x64\/runellec-arm64\.test\.js/);
  assert.match(offRun, /bootstrap\/linux\/x64\/runellec-win64\.test\.js/);
  assert.match(offRun, /compiler\/experimental\/module-bytes\/arm64-target\.test\.js/);
  assert.match(offRun, /compiler\/experimental\/module-bytes\/win64-x64\.test\.js/);
  assert.match(offRun, /native-cross-verify\.js --target win64-coff --compile-only/);
  assert.match(offRun, /native-cross-verify\.js --target arm64-macho --compile-only/);
  assert.match(offRun, /native-cross-verify\.js --target arm64-elf --compile-only/);

  // Verify every repo script/file referenced in the workflow exists on disk.
  const referencedPaths = [
    'tools/macos/SHA256SUMS',
    'tools/runelle-unified-check.js',
    'tools/runelle-native.js',
    'tools/runelle-native.test.js',
    'tools/ci/native-cross-verify.js',
    'tools/ci/stage4-cross-verify.js',
    'stdlib/json.runelle',
    'tests/ci-and-colab.test.js',
    'bootstrap/linux/x64/runellec-arm64.test.js',
    'bootstrap/linux/x64/runellec-win64.test.js',
    'compiler/experimental/module-bytes/arm64-target.test.js',
    'compiler/experimental/module-bytes/win64-x64.test.js',
  ];
  for (const rel of referencedPaths) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), true, `Referenced repo file missing: ${rel}`);
  }
});

test('rtx5080-gpu-qualify.yml is valid YAML with workflow_dispatch inputs, self-hosted RTX 5080 runner, gpuVerified assertion, and artifact upload', () => {
  assert.equal(fs.existsSync(RTX_WORKFLOW), true, 'Missing .github/workflows/rtx5080-gpu-qualify.yml');
  const text = fs.readFileSync(RTX_WORKFLOW, 'utf8');
  assert.equal(text.includes(FORBIDDEN_HOME), false, 'Hardcoded local home path found in RTX 5080 workflow');
  assert.equal(text.includes(FORBIDDEN_WORKTREE), false, 'Hardcoded worktree path found in RTX 5080 workflow');

  const doc = parseStrictYaml(text);
  const sysCheck = crossValidateYamlWithSystemParser(RTX_WORKFLOW);
  if (sysCheck) {
    assert.deepEqual(Object.keys(sysCheck.doc.jobs), Object.keys(doc.jobs), `${sysCheck.parser} job keys mismatch`);
  }

  assert.deepEqual(doc.permissions, { contents: 'read' });
  assert.equal(typeof doc.concurrency?.group, 'string');

  const wd = doc.on.workflow_dispatch;
  assert.equal(typeof wd, 'object');
  assert.deepEqual(wd.inputs.mode.options, ['quick', 'confirm']);
  assert.equal(wd.inputs.mode.default, 'quick');
  assert.equal(wd.inputs.cuda_arch.default, 'sm_120');

  const job = doc.jobs['rtx5080-gpu-qualify'];
  assert.deepEqual(job['runs-on'], ['self-hosted', 'linux', 'gpu', 'rtx5080']);

  const runText = collectRunText(job);
  assert.match(runText, /compiler\/cuda-kit\/home-rtx5080-all\.sh --check/);
  assert.match(runText, /compiler\/cuda-kit\/home-rtx5080-all\.sh/);
  assert.match(runText, /--out rtx5080-results\.json/);
  assert.match(runText, /--report rtx5080-report\.md/);
  assert.match(runText, /report\.gpuVerified,\s*true/);

  const uploadStep = job.steps.find(s => typeof s.uses === 'string' && s.uses.startsWith('actions/upload-artifact@'));
  assert(uploadStep, 'Missing actions/upload-artifact step');
  assert.match(uploadStep.with.path, /rtx5080-results\.json/);
  assert.match(uploadStep.with.path, /rtx5080-report\.md/);

  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'compiler/cuda-kit/home-rtx5080-all.sh')), true);
});

test('runelle-colab-gpu.ipynb is valid nbformat 4.5 JSON with GPU auto-detect, 5 executable Python cells, and zero local paths', () => {
  assert.equal(fs.existsSync(COLAB_NOTEBOOK), true, 'Missing compiler/cuda-kit/runelle-colab-gpu.ipynb');
  const raw = fs.readFileSync(COLAB_NOTEBOOK, 'utf8');
  assert.equal(raw.includes(FORBIDDEN_HOME), false, 'Hardcoded local home path found in Colab notebook');
  assert.equal(raw.includes(FORBIDDEN_WORKTREE), false, 'Hardcoded worktree path found in Colab notebook');

  const nb = JSON.parse(raw);
  assert.equal(nb.nbformat, 4);
  assert.equal(nb.nbformat_minor, 5);
  assert.equal(nb.metadata?.accelerator, 'GPU');
  assert.equal(nb.metadata?.kernelspec?.language, 'python');
  assert(Array.isArray(nb.cells), 'cells must be an array');

  const mdCells = nb.cells.filter(c => c.cell_type === 'markdown');
  const codeCells = nb.cells.filter(c => c.cell_type === 'code');
  assert.equal(mdCells.length, 1, 'Expected 1 Markdown intro cell');
  assert.equal(codeCells.length, 5, 'Expected 5 executable code cells');

  const ids = new Set();
  for (const c of nb.cells) {
    assert.equal(typeof c.id, 'string');
    assert(c.id.length > 0 && !ids.has(c.id), `Duplicate or empty cell id: ${c.id}`);
    ids.add(c.id);
    assert(Array.isArray(c.source) && c.source.length > 0, `Cell ${c.id} must have non-empty source`);
    if (c.cell_type === 'code') {
      assert.equal(c.execution_count, null);
      assert.deepEqual(c.outputs, []);
    }
  }

  const c1 = codeCells[0].source.join('');
  const c2 = codeCells[1].source.join('');
  const c3 = codeCells[2].source.join('');
  const c4 = codeCells[3].source.join('');
  const c5 = codeCells[4].source.join('');

  const md = mdCells[0].source.join('');
  assert.match(
    md,
    /https:\/\/colab\.research\.google\.com\/github\/Yuuzulight\/Runelle\/blob\/draft\/runelle-unified-candidate\/compiler\/cuda-kit\/runelle-colab-gpu\.ipynb/
  );

  // Cell 1: GPU probe + auto-detect sm_XX
  assert.match(c1, /nvidia-smi/);
  assert.match(c1, /nvcc/);
  assert.match(c1, /compute_cap/);
  assert.match(c1, /sm_\{/);
  assert.match(c1, /CUDA_ARCH/);

  // Cell 2: Node 22 + rustc + configurable BRANCH + #@param + local zip upload instructions
  assert.match(c2, /node_major\(\)\s*<\s*22/);
  assert.match(c2, /rustc/);
  assert.match(c2, /BRANCH\s*=\s*"draft\/runelle-unified-candidate"/);
  assert.match(c2, /#@param/);
  assert.match(c2, /zip/i);

  // Cell 3: home-rtx5080-all.sh --check and --mode (quick / confirm) + #@param
  assert.match(c3, /home-rtx5080-all\.sh/);
  assert.match(c3, /--check/);
  assert.match(c3, /MODE\s*=\s*"quick"/);
  assert.match(c3, /#@param/);
  assert.match(c3, /confirm/);
  assert.match(c3, /colab-gpu-report\.json/);
  assert.match(c3, /colab-gpu-report\.md/);

  // Cell 4: Pretty-print gpuVerified, 7 kernels, PTXAS registers, speedups, overhead
  assert.match(c4, /gpuVerified/);
  assert.match(c4, /speedupVsCppKernel/);
  assert.match(c4, /speedupVsRustKernel/);
  assert.match(c4, /overheadKernelPct/);
  assert.match(c4, /ptxas/);

  // Cell 5: Guarded google.colab.files.download for both reports
  assert.match(c5, /google\.colab/);
  assert.match(c5, /colab-gpu-report\.json/);
  assert.match(c5, /colab-gpu-report\.md/);
  assert.match(c5, /except ImportError/);

  // Syntax-check all 5 Python cells + dry-run Cell 4 & Cell 5 when python3 is installed.
  const pyCheck = spawnSync(
    'python3',
    [
      '-c',
      `
import ast, json, os, sys, tempfile
nb = json.load(open(sys.argv[1], encoding="utf-8"))
code_cells = [c for c in nb["cells"] if c["cell_type"] == "code"]
for c in code_cells:
    ast.parse("".join(c["source"]), filename=c["id"])

mock = {
    "gpuVerified": True,
    "replayDeterministic": True,
    "device": "Mock T4",
    "arch": "sm_75",
    "cudaRuntime": "12.4",
    "cudaDriver": "550.0",
    "mode": "quick",
    "trials": 6,
    "benchmarks": [
        {
            "kernel": k,
            "shape": "1024",
            "replayHash": "abcd",
            "throughputUnit": "GIOP/s",
            "gpuWarmKernel": {"medianMs": 0.1},
            "unchecked": {"gpuWarmKernel": {"medianMs": 0.09}, "overheadKernelPct": 11.11},
            "speedupVsCppKernel": 12.0,
            "speedupVsRustKernel": 13.0,
            "checkedAlgoBandwidthGBs": 100.0,
            "checkedThroughputGops": 5.0,
        }
        for k in ["add_i32","add_i32_vec4","row_sum_i32","dot_f32_batch","matmul_i32","matmul_i32_tiled","matmul_f32"]
    ],
    "ptxas": [{"entry": "k_add_i32", "registers": 24, "smemBytes": 0, "stackFrameBytes": 0, "spillStoresBytes": 0, "spillLoadsBytes": 0}],
}
with tempfile.TemporaryDirectory() as td:
    old = os.getcwd()
    try:
        os.chdir(td)
        with open("colab-gpu-report.json", "w", encoding="utf-8") as f:
            json.dump(mock, f)
        with open("colab-gpu-report.md", "w", encoding="utf-8") as f:
            f.write("# mock\\n")
        exec(compile("".join(code_cells[3]["source"]), "cell4", "exec"), {})
        exec(compile("".join(code_cells[4]["source"]), "cell5", "exec"), {})
    finally:
        os.chdir(old)
`,
      COLAB_NOTEBOOK,
    ],
    { encoding: 'utf8', windowsHide: true }
  );
  if (!pyCheck.error) {
    assert.equal(pyCheck.status, 0, pyCheck.stderr || pyCheck.stdout);
    assert.match(pyCheck.stdout, /gpuVerified\s*:\s*True/);
    assert.match(pyCheck.stdout, /k_add_i32/);
    assert.match(pyCheck.stdout, /Non-Colab Jupyter/);
  }
});

test('tools/ci/native-cross-verify.js passes natively on Linux x64 and --compile-only across win64-coff, arm64-macho, arm64-elf', { timeout: 120000 }, () => {
  const srcText = fs.readFileSync(CROSS_VERIFY, 'utf8');
  assert.equal(srcText.includes(FORBIDDEN_HOME), false, 'Hardcoded local home path found in native-cross-verify.js');
  assert.equal(srcText.includes(FORBIDDEN_WORKTREE), false, 'Hardcoded worktree path found in native-cross-verify.js');

  // 1. Native Linux x64 hardware link & execute verification.
  if (process.platform === 'linux' && process.arch === 'x64') {
    const res = spawnSync(process.execPath, [CROSS_VERIFY, '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const report = JSON.parse(res.stdout);
    assert.equal(report.passed, true);
    assert.equal(report.target, 'linux-x64');
    assert.equal(report.nativeExecuted, true);
    assert.equal(report.contractGeisFailClosed, true);
    assert.equal(report.totalWorkloads, 5);
    assert(report.totalObservations >= 450, `Expected >= 450 observations, got ${report.totalObservations}`);
    assert.deepEqual(
      report.workloads.map(w => w.id),
      ['json', 'parcel', 'math', 'signed', 'spell-geis']
    );
    for (const w of report.workloads) {
      assert.equal(w.executionMode, 'native-hardware');
      assert.equal(w.passed, true);
    }
  }

  // 2. Cross-target --compile-only verification for win64-coff, arm64-macho, arm64-elf.
  for (const target of ['win64-coff', 'arm64-macho', 'arm64-elf']) {
    const res = spawnSync(process.execPath, [CROSS_VERIFY, '--target', target, '--compile-only', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    });
    assert.equal(res.status, 0, `${target}: ${res.stderr || res.stdout}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.passed, true, target);
    assert.equal(report.target, target);
    assert.equal(report.compileOnly, true);
    assert.equal(report.nativeExecuted, false);
    assert.equal(report.contractGeisFailClosed, true);
    assert.equal(report.totalWorkloads, 5);
    assert.deepEqual(
      report.workloads.map(w => w.id),
      ['json', 'parcel', 'math', 'signed', 'spell-geis']
    );
    if (target === 'arm64-macho' || target === 'arm64-elf') {
      for (const w of report.workloads) {
        assert.equal(w.executionMode, 'offline-arm64-emulator');
      }
    }
  }

  // 3. Honest refusal when requesting a non-host target without --compile-only.
  const foreignTarget = process.platform === 'win32' ? 'arm64-macho' : 'win64-coff';
  const bad = spawnSync(process.execPath, [CROSS_VERIFY, '--target', foreignTarget], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.notEqual(bad.status, 0, 'Must refuse native execution of foreign target');
  assert.match(bad.stderr, /--compile-only/);
});

test('tools/ci/stage4-cross-verify.js passes --emit-bundle and --verify-bundle round-trip across all 4 targets', { timeout: 120000 }, () => {
  assert.equal(fs.existsSync(STAGE4_CROSS_VERIFY), true, 'Missing tools/ci/stage4-cross-verify.js');
  const srcText = fs.readFileSync(STAGE4_CROSS_VERIFY, 'utf8');
  assert.equal(srcText.includes(FORBIDDEN_HOME), false, 'Hardcoded local home path found in stage4-cross-verify.js');
  assert.equal(srcText.includes(FORBIDDEN_WORKTREE), false, 'Hardcoded worktree path found in stage4-cross-verify.js');

  if (process.platform === 'linux' && process.arch === 'x64') {
    const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-s4-ci-bundle-'));
    try {
      const emitRes = spawnSync(process.execPath, [STAGE4_CROSS_VERIFY, '--emit-bundle', bundleDir, '--json'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 90000,
        windowsHide: true,
      });
      assert.equal(emitRes.status, 0, emitRes.stderr || emitRes.stdout);
      const emitReport = JSON.parse(emitRes.stdout);
      assert.equal(emitReport.mode, 'emit-bundle');
      assert.deepEqual(emitReport.targets, ['linux-x64', 'win64-coff', 'arm64-macho', 'arm64-elf']);
      assert.equal(emitReport.totalObjects, 48);

      // Native hardware link & execute verification of linux-x64 bundle objects.
      const linRes = spawnSync(
        process.execPath,
        [STAGE4_CROSS_VERIFY, '--target', 'linux-x64', '--verify-bundle', bundleDir, '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true }
      );
      assert.equal(linRes.status, 0, linRes.stderr || linRes.stdout);
      const linReport = JSON.parse(linRes.stdout);
      assert.equal(linReport.passed, true);
      assert.equal(linReport.nativeExecuted, true);
      assert.equal(linReport.totalWorkloads, 12);

      // Structural + ABI/emulator verification of cross-target bundle objects.
      for (const target of ['win64-coff', 'arm64-macho', 'arm64-elf']) {
        const res = spawnSync(
          process.execPath,
          [STAGE4_CROSS_VERIFY, '--target', target, '--verify-bundle', bundleDir, '--compile-only', '--json'],
          { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true }
        );
        assert.equal(res.status, 0, `${target}: ${res.stderr || res.stdout}`);
        const rep = JSON.parse(res.stdout);
        assert.equal(rep.passed, true, target);
        assert.equal(rep.compileOnly, true, target);
        assert.equal(rep.totalWorkloads, 12, target);
      }
    } finally {
      fs.rmSync(bundleDir, { recursive: true, force: true });
    }
  }
});

test('tools/macos/SHA256SUMS passes 73/73 integrity verification', () => {
  const lines = fs.readFileSync(SHA256SUMS, 'utf8').trimEnd().split(/\r?\n/).filter(Boolean);
  assert.equal(lines.length, 73, `Expected 73 pinned files in SHA256SUMS, got ${lines.length}`);

  for (const line of lines) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert(m, `Malformed SHA256SUMS line: ${line}`);
    const [, expectedHash, relPath] = m;
    const fullPath = path.join(REPO_ROOT, relPath);
    assert.equal(fs.existsSync(fullPath), true, `Missing pinned file: ${relPath}`);
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
    assert.equal(actualHash, expectedHash, `SHA-256 mismatch for ${relPath}`);
  }

  if (process.platform === 'linux') {
    const res = spawnSync('sha256sum', ['--quiet', '-c', 'tools/macos/SHA256SUMS'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
  }
});
