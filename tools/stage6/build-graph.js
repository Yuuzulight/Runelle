#!/usr/bin/env node
'use strict';

// ============================================================================
// Runelle 2.0 Stage-6 Incremental DAG Build Engine (`build-graph.js`)
//
// Zero-dependency Node.js module & CLI supporting multi-module Stage-6 projects
// via `runelle2.json` manifests or CLI `--module` flags.
//
// Key properties:
//   - Topological sort with cycle & missing-dependency validation.
//   - Per-module compilation via `rc6_3 [--lib] --emit-rmi --import-rmi`.
//   - Parses `RMI1` `HASH <16-hex>` headers for ABI/interface change tracking.
//   - Caches `(source_sha256, dep_rmi_hashes, emitted_rmi_hash)` in
//     `.runelle-cache/graph.json`.
//   - Clean no-op rebuild skips all modules and linking.
//   - Body-only dependency edit whose `RMI1` `HASH` is unchanged recompiles
//     ONLY that dependency `.o`, skips ALL downstream `.o` compilations, and
//     relinks directly!
//   - ABI/signature change updates `RMI1` `HASH` and invalidates downstream
//     dependents automatically.
//   - Supports `--target x64-elf|win64-coff|arm64-elf|arm64-macho` and
//     `--stage4-compat` fallback mode.
// ============================================================================

const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');
const RT6_C_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RT4_C_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');

const VALID_TARGETS = new Set(['x64-elf', 'win64-coff', 'arm64-elf', 'arm64-macho']);
const STAGE4_TARGET_MAP = {
  'x64-elf': 'linux-x64',
  'win64-coff': 'win64-coff',
  'arm64-elf': 'arm64-elf',
  'arm64-macho': 'arm64-macho',
};

function normalizeTarget(raw) {
  if (!raw || raw === 'linux-x64' || raw === 'x64-elf') return 'x64-elf';
  if (VALID_TARGETS.has(raw)) return raw;
  throw new Error(`Unsupported target "${raw}" (expected x64-elf, win64-coff, arm64-elf, arm64-macho)`);
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function computeFileSha256(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function parseRmi(text) {
  if (typeof text !== 'string') {
    throw new Error('RMI1 content must be a string');
  }
  const lines = text.split(/\r?\n/);
  if (lines[0] !== 'RMI1') {
    throw new Error(`Invalid RMI1 magic header: ${JSON.stringify(lines[0] || '')}`);
  }
  let hash = null;
  let moduleName = null;
  let abi = null;
  const entries = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line === 'END') continue;
    if (line.startsWith('HASH ')) {
      const val = line.slice(5).trim();
      if (!/^[0-9a-fA-F]{16}$/.test(val)) {
        throw new Error(`Invalid RMI1 HASH value: "${val}"`);
      }
      hash = val.toLowerCase();
    } else if (line.startsWith('MODULE ')) {
      moduleName = line.slice(7).trim();
    } else if (line.startsWith('ABI ')) {
      abi = line.slice(4).trim();
    } else {
      entries.push(line);
    }
  }
  if (!hash) {
    throw new Error('Missing HASH line in RMI1 interface');
  }
  return { hash, moduleName, abi, entries };
}

function parseRmiFile(rmiPath) {
  return parseRmi(fs.readFileSync(rmiPath, 'utf8'));
}

function normalizeModulesList(rawModules, entryName) {
  let list;
  if (Array.isArray(rawModules)) {
    list = rawModules.map((m) => ({
      name: String(m.name),
      src: String(m.src),
      deps: Array.isArray(m.deps) ? m.deps.map(String) : [],
      entry: Boolean(m.entry) || (entryName != null && m.name === entryName),
      lib: m.lib === undefined ? undefined : Boolean(m.lib),
    }));
  } else if (rawModules && typeof rawModules === 'object') {
    list = Object.keys(rawModules).map((name) => {
      const m = rawModules[name];
      return {
        name,
        src: String(m.src),
        deps: Array.isArray(m.deps) ? m.deps.map(String) : [],
        entry: Boolean(m.entry) || (entryName != null && name === entryName),
        lib: m.lib === undefined ? undefined : Boolean(m.lib),
      };
    });
  } else {
    throw new Error('Project must define a non-empty "modules" array or object');
  }
  if (list.length === 0) {
    throw new Error('Project "modules" list is empty');
  }
  return list;
}

function topoSortModules(modules) {
  const byName = new Map();
  for (const mod of modules) {
    if (!mod.name || typeof mod.name !== 'string') {
      throw new Error('Every module must have a non-empty string "name"');
    }
    if (byName.has(mod.name)) {
      throw new Error(`Duplicate module name: "${mod.name}"`);
    }
    byName.set(mod.name, mod);
  }

  for (const mod of modules) {
    for (const dep of mod.deps || []) {
      if (!byName.has(dep)) {
        throw new Error(`Module "${mod.name}" depends on unknown module "${dep}"`);
      }
      if (dep === mod.name) {
        throw new Error(`Dependency cycle detected: "${mod.name}" depends on itself`);
      }
    }
  }

  // Deterministic DFS post-order topological sort with explicit cycle path
  const state = new Map(); // 0=unvisited, 1=visiting, 2=visited
  const stack = [];
  const ordered = [];

  function visit(name) {
    const st = state.get(name) || 0;
    if (st === 2) return;
    if (st === 1) {
      const idx = stack.indexOf(name);
      const cycle = [...stack.slice(idx), name].join(' -> ');
      throw new Error(`Dependency cycle detected: ${cycle}`);
    }
    state.set(name, 1);
    stack.push(name);
    const mod = byName.get(name);
    for (const dep of mod.deps || []) {
      visit(dep);
    }
    stack.pop();
    state.set(name, 2);
    ordered.push(mod);
  }

  for (const mod of modules) {
    visit(mod.name);
  }

  return ordered;
}

function computeTransitiveDeps(orderedModules) {
  const orderIndex = new Map();
  orderedModules.forEach((m, i) => orderIndex.set(m.name, i));
  const trans = new Map();
  for (const mod of orderedModules) {
    const set = new Set();
    for (const dep of mod.deps || []) {
      for (const td of trans.get(dep) || []) {
        set.add(td);
      }
      set.add(dep);
    }
    const sorted = Array.from(set).sort((a, b) => orderIndex.get(a) - orderIndex.get(b));
    trans.set(mod.name, sorted);
  }
  return trans;
}

function loadManifest(manifestPath) {
  const abs = path.resolve(manifestPath);
  const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const baseDir = path.dirname(abs);
  const modules = normalizeModulesList(raw.modules, raw.entry).map((m) => ({
    ...m,
    src: path.resolve(baseDir, m.src),
  }));
  return {
    name: raw.name || path.basename(baseDir),
    baseDir,
    target: raw.target ? normalizeTarget(raw.target) : 'x64-elf',
    out: raw.out ? path.resolve(baseDir, raw.out) : null,
    cacheDir: path.resolve(baseDir, raw.cacheDir || '.runelle-cache'),
    stage4Compat: Boolean(raw.stage4Compat),
    modules,
  };
}

function resolveRc6Path(explicitRc6) {
  const candidates = [
    explicitRc6,
    process.env.RUNELLE_RC6,
    '/tmp/rc6_shared/rc6_3',
    path.join(REPO_ROOT, 'bin', 'rc6_3'),
    path.join(REPO_ROOT, 'bin', 'rc6'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return path.resolve(c);
  }
  throw new Error('Stage-6 compiler (rc6_3) not found; pass --rc6 <path> or set RUNELLE_RC6');
}

function resolveRt6Object(explicitRt6, rc6Path, cacheDir, cc) {
  if (explicitRt6) {
    const abs = path.resolve(explicitRt6);
    if (!fs.existsSync(abs)) throw new Error(`Specified runtime object not found: ${abs}`);
    return abs;
  }
  if (process.env.RUNELLE_RT6 && fs.existsSync(process.env.RUNELLE_RT6)) {
    return path.resolve(process.env.RUNELLE_RT6);
  }
  if (fs.existsSync(RT6_C_SRC)) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const cSha = computeFileSha256(RT6_C_SRC);
    const outObj = path.join(cacheDir, 'runtime-stage6-vheap.o');
    const shaFile = path.join(cacheDir, 'runtime-stage6-vheap.sha256');
    if (fs.existsSync(outObj) && fs.existsSync(shaFile) && fs.readFileSync(shaFile, 'utf8').trim() === cSha) {
      return outObj;
    }
    execFileSync(cc, ['-std=c11', '-O2', '-c', RT6_C_SRC, '-o', outObj], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
    });
    fs.writeFileSync(shaFile, `${cSha}\n`);
    return outObj;
  }
  const sibling = path.join(path.dirname(rc6Path), 'runtime-stage6-vheap.o');
  if (fs.existsSync(sibling)) return sibling;
  throw new Error('Stage-6 runtime (runtime-stage6-vheap.o / .c) not found; pass --rt6 <path> or set RUNELLE_RT6');
}

function readCacheJson(cacheFile) {
  if (!fs.existsSync(cacheFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (parsed && parsed.version === 1) return parsed;
    return null;
  } catch {
    return null;
  }
}

function writeCacheJsonAtomic(cacheFile, data) {
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  const tmpFile = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmpFile, cacheFile);
}

function mapsEqual(a, b) {
  if (!a || !b) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return false;
    if (a[ka[i]] !== b[kb[i]]) return false;
  }
  return true;
}

function buildStage4Compat(opts) {
  const ordered = topoSortModules(opts.modules);
  const target = normalizeTarget(opts.target);
  const s4Target = STAGE4_TARGET_MAP[target];
  const cacheDir = path.resolve(opts.cacheDir);
  const targetCacheDir = path.join(cacheDir, 'stage4-compat', target);
  fs.mkdirSync(targetCacheDir, { recursive: true });
  const cacheFile = path.join(cacheDir, 'graph.json');
  const prevCache = readCacheJson(cacheFile);

  const cc = opts.cc || process.env.RUNELLE_CC || 'cc';
  let rc4Path = opts.rc4 || process.env.RUNELLE_RC4 || null;
  if (!rc4Path) {
    const bootRoot = path.join(cacheDir, 'stage4-boot');
    const bootDir = path.join(bootRoot, s4Target);
    const bootIndex = path.join(bootRoot, `${s4Target}.path`);
    if (fs.existsSync(bootIndex)) {
      const candidate = fs.readFileSync(bootIndex, 'utf8').trim();
      if (candidate && fs.existsSync(candidate)) {
        rc4Path = candidate;
      }
    }
    if (!rc4Path) {
      fs.rmSync(bootDir, { recursive: true, force: true });
      fs.mkdirSync(bootDir, { recursive: true });
      const crossVerifyPath = path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js');
      const { bootstrapStage4Compilers } = require(crossVerifyPath);
      const boot = bootstrapStage4Compilers(bootDir, [s4Target]);
      rc4Path = boot[s4Target];
      if (rc4Path && fs.existsSync(rc4Path)) {
        fs.writeFileSync(bootIndex, `${rc4Path}\n`);
      }
    }
  }
  if (!rc4Path || !fs.existsSync(rc4Path)) {
    throw new Error(`Stage-4 compiler not found for target ${s4Target}`);
  }

  const combinedParts = [];
  const sourceHashes = {};
  for (const mod of ordered) {
    const srcText = fs.readFileSync(mod.src, 'utf8');
    sourceHashes[mod.name] = sha256Buffer(Buffer.from(srcText, 'utf8'));
    combinedParts.push(srcText);
  }
  const combinedSource = combinedParts.join('\n') + '\n';
  const combinedSha = sha256Buffer(Buffer.from(combinedSource, 'utf8'));
  const compilerSha = computeFileSha256(rc4Path);

  const objExt = target === 'win64-coff' ? '.obj' : '.o';
  const objPath = path.join(targetCacheDir, `combined${objExt}`);
  const prevS4 = prevCache && prevCache.mode === 'stage4-compat' && prevCache.target === target
    ? prevCache.stage4
    : null;

  let compiled = [];
  let skipped = [];
  let objSha = null;

  const canSkip = Boolean(
    prevS4 &&
    prevS4.compiler_sha256 === compilerSha &&
    prevS4.combined_sha256 === combinedSha &&
    fs.existsSync(objPath) &&
    computeFileSha256(objPath) === prevS4.obj_sha256
  );

  if (canSkip) {
    skipped = ordered.map((m) => m.name);
    objSha = prevS4.obj_sha256;
  } else {
    const res = spawnSync(rc4Path, [], {
      input: Buffer.from(combinedSource, 'utf8'),
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120000,
    });
    if (res.error) throw res.error;
    if (res.status !== 0) {
      const errText = res.stderr ? res.stderr.toString('utf8') : '';
      throw new Error(`Stage-4 compat compilation failed (exit ${res.status}): ${errText}`);
    }
    fs.writeFileSync(objPath, res.stdout);
    objSha = sha256Buffer(res.stdout);
    compiled = ordered.map((m) => m.name);
  }

  let relinked = false;
  let outExe = null;
  let rt4Sha = null;
  if (target === 'x64-elf' && opts.out && !opts.compileOnly) {
    outExe = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outExe), { recursive: true });
    const rt4Obj = path.join(cacheDir, 'stage4-compat', 'runtime-stage4.o');
    const rt4CSrcSha = computeFileSha256(RT4_C_SRC);
    const rt4ShaFile = path.join(cacheDir, 'stage4-compat', 'runtime-stage4.sha256');
    if (!fs.existsSync(rt4Obj) || !fs.existsSync(rt4ShaFile) || fs.readFileSync(rt4ShaFile, 'utf8').trim() !== rt4CSrcSha) {
      execFileSync(cc, ['-std=c11', '-O2', '-c', RT4_C_SRC, '-o', rt4Obj], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30000,
      });
      fs.writeFileSync(rt4ShaFile, `${rt4CSrcSha}\n`);
    }
    rt4Sha = computeFileSha256(rt4Obj);
    const needLink = !fs.existsSync(outExe) ||
      compiled.length > 0 ||
      !prevS4 ||
      prevS4.out !== outExe ||
      prevS4.rt4_sha256 !== rt4Sha;
    if (needLink) {
      execFileSync(cc, ['-no-pie', objPath, rt4Obj, '-Wl,-z,noexecstack', '-o', outExe], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30000,
      });
      relinked = true;
    }
  }

  const nextCache = {
    version: 1,
    mode: 'stage4-compat',
    target,
    stage4: {
      compiler_sha256: compilerSha,
      combined_sha256: combinedSha,
      source_hashes: sourceHashes,
      obj_path: objPath,
      obj_sha256: objSha,
      out: outExe,
      rt4_sha256: rt4Sha,
    },
  };
  writeCacheJsonAtomic(cacheFile, nextCache);

  return {
    mode: 'stage4-compat',
    target,
    order: ordered.map((m) => m.name),
    compiled,
    skipped,
    relinked,
    out: outExe,
    objects: { combined: objPath },
    rmis: {},
    cacheFile,
  };
}

function buildGraph(options) {
  if (!options || !options.modules) {
    throw new Error('buildGraph requires an options object with "modules"');
  }
  const target = normalizeTarget(options.target || 'x64-elf');
  const cacheDir = path.resolve(options.cacheDir || '.runelle-cache');
  const rawModules = normalizeModulesList(options.modules, options.entry);

  if (options.stage4Compat) {
    return buildStage4Compat({
      ...options,
      target,
      cacheDir,
      modules: rawModules,
    });
  }

  const ordered = topoSortModules(rawModules);
  const transDeps = computeTransitiveDeps(ordered);
  const rc6Path = resolveRc6Path(options.rc6);
  const compilerSha = computeFileSha256(rc6Path);
  const cc = options.cc || process.env.RUNELLE_CC || 'cc';

  const targetCacheDir = path.join(cacheDir, target);
  fs.mkdirSync(targetCacheDir, { recursive: true });
  const cacheFile = path.join(cacheDir, 'graph.json');
  const prevCache = readCacheJson(cacheFile);
  const cacheValidHeader = Boolean(
    prevCache &&
    prevCache.mode === 'stage6' &&
    prevCache.target === target &&
    prevCache.compiler_sha256 === compilerSha
  );
  const prevMods = cacheValidHeader && prevCache.modules ? prevCache.modules : {};

  const objExt = target === 'win64-coff' ? '.obj' : '.o';
  const compiled = [];
  const skipped = [];
  const nextModulesCache = {};
  const moduleResults = {};
  const emittedRmiHash = {};
  const emittedRmiPath = {};
  const emittedObjPath = {};
  const emittedObjSha = {};

  // Determine whether we have an explicit entry module
  const hasExplicitEntry = ordered.some((m) => m.entry);

  for (const mod of ordered) {
    const srcAbs = path.resolve(mod.src);
    if (!fs.existsSync(srcAbs)) {
      throw new Error(`Source file for module "${mod.name}" not found: ${srcAbs}`);
    }
    const sourceSha = computeFileSha256(srcAbs);
    const tdeps = transDeps.get(mod.name) || [];
    const depRmiHashes = {};
    for (const d of tdeps) {
      depRmiHashes[d] = emittedRmiHash[d];
    }

    const isLib = mod.lib !== undefined ? mod.lib : !mod.entry;
    const objPath = path.join(targetCacheDir, `${mod.name}${objExt}`);
    const rmiPath = path.join(targetCacheDir, `${mod.name}.rmi`);

    const prev = prevMods[mod.name];
    let canSkip = false;
    if (
      prev &&
      prev.is_lib === isLib &&
      prev.source_sha256 === sourceSha &&
      mapsEqual(prev.dep_rmi_hashes, depRmiHashes) &&
      fs.existsSync(objPath) &&
      fs.existsSync(rmiPath)
    ) {
      const diskObjSha = computeFileSha256(objPath);
      if (diskObjSha === prev.obj_sha256) {
        try {
          const parsedRmi = parseRmiFile(rmiPath);
          if (parsedRmi.hash === prev.emitted_rmi_hash) {
            canSkip = true;
          }
        } catch {
          canSkip = false;
        }
      }
    }

    let modRmiHash;
    let modObjSha;
    let rmiChanged = false;

    if (canSkip) {
      skipped.push(mod.name);
      modRmiHash = prev.emitted_rmi_hash;
      modObjSha = prev.obj_sha256;
    } else {
      const args = [srcAbs];
      if (isLib) args.push('--lib');
      args.push('--target', target);
      for (const d of tdeps) {
        args.push('--import-rmi', emittedRmiPath[d]);
      }
      args.push('--emit-rmi', rmiPath, '-o', objPath);

      const res = spawnSync(rc6Path, args, {
        maxBuffer: 64 * 1024 * 1024,
        timeout: 60000,
      });
      if (res.error) throw res.error;
      if (res.status !== 0) {
        const stderrText = res.stderr ? res.stderr.toString('utf8') : '';
        throw new Error(`Compilation failed for module "${mod.name}" (exit ${res.status}): ${stderrText}`);
      }
      const parsed = parseRmiFile(rmiPath);
      modRmiHash = parsed.hash;
      modObjSha = computeFileSha256(objPath);
      rmiChanged = !prev || prev.emitted_rmi_hash !== modRmiHash;
      compiled.push(mod.name);
    }

    emittedRmiHash[mod.name] = modRmiHash;
    emittedRmiPath[mod.name] = rmiPath;
    emittedObjPath[mod.name] = objPath;
    emittedObjSha[mod.name] = modObjSha;

    nextModulesCache[mod.name] = {
      src: srcAbs,
      source_sha256: sourceSha,
      dep_rmi_hashes: depRmiHashes,
      emitted_rmi_hash: modRmiHash,
      obj_path: objPath,
      rmi_path: rmiPath,
      obj_sha256: modObjSha,
      is_lib: isLib,
    };

    moduleResults[mod.name] = {
      name: mod.name,
      src: srcAbs,
      action: canSkip ? 'skipped' : 'compiled',
      source_sha256: sourceSha,
      dep_rmi_hashes: depRmiHashes,
      emitted_rmi_hash: modRmiHash,
      rmi_changed: rmiChanged,
      obj_path: objPath,
      rmi_path: rmiPath,
      is_lib: isLib,
    };
  }

  // Native linking (only for host x64-elf when out path is requested and an entry exists)
  let relinked = false;
  let outExe = null;
  let linkCache = null;

  const shouldLink = Boolean(
    target === 'x64-elf' &&
    options.out &&
    !options.compileOnly &&
    (hasExplicitEntry || ordered.some((m) => m.lib === false))
  );

  if (shouldLink) {
    outExe = path.resolve(options.out);
    fs.mkdirSync(path.dirname(outExe), { recursive: true });
    const rt6Obj = resolveRt6Object(options.rt6, rc6Path, cacheDir, cc);
    const rt6Sha = computeFileSha256(rt6Obj);
    const prevLink = cacheValidHeader ? prevCache.link : null;

    const needRelink = !fs.existsSync(outExe) ||
      !prevLink ||
      prevLink.out !== outExe ||
      prevLink.runtime_sha256 !== rt6Sha ||
      !mapsEqual(prevLink.obj_sha256s, emittedObjSha);

    if (needRelink) {
      // Put entry module first, then remaining objects in reverse topo order, then runtime
      const entryObjs = [];
      const libObjs = [];
      for (const mod of ordered) {
        if (!nextModulesCache[mod.name].is_lib) entryObjs.push(emittedObjPath[mod.name]);
        else libObjs.push(emittedObjPath[mod.name]);
      }
      libObjs.reverse();
      const linkArgs = ['-no-pie', ...entryObjs, ...libObjs, rt6Obj, '-Wl,-z,noexecstack', '-o', outExe];
      execFileSync(cc, linkArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30000,
      });
      relinked = true;
    }

    linkCache = {
      out: outExe,
      obj_sha256s: emittedObjSha,
      runtime_sha256: rt6Sha,
    };
  }

  const nextCache = {
    version: 1,
    mode: 'stage6',
    target,
    compiler_sha256: compilerSha,
    modules: nextModulesCache,
    link: linkCache,
  };
  writeCacheJsonAtomic(cacheFile, nextCache);

  return {
    mode: 'stage6',
    target,
    order: ordered.map((m) => m.name),
    compiled,
    skipped,
    relinked,
    out: outExe,
    objects: emittedObjPath,
    rmis: emittedRmiPath,
    modules: moduleResults,
    cacheFile,
  };
}

function parseCliModuleSpec(spec) {
  // Format: name=path[:dep1,dep2,...]
  const eq = spec.indexOf('=');
  if (eq <= 0) {
    throw new Error(`Invalid --module spec "${spec}" (expected name=path[:dep1,dep2])`);
  }
  const name = spec.slice(0, eq).trim();
  const rest = spec.slice(eq + 1);
  // Split optional trailing :dep1,dep2 carefully (avoid Windows drive letter like C:\)
  let src = rest;
  let deps = [];
  const colonIdx = rest.lastIndexOf(':');
  if (colonIdx > 1) {
    src = rest.slice(0, colonIdx);
    const depPart = rest.slice(colonIdx + 1).trim();
    if (depPart.length > 0) {
      deps = depPart.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return { name, src: path.resolve(src), deps };
}

function parseCliArgs(argv) {
  const opts = {
    manifest: null,
    modules: [],
    entry: null,
    out: null,
    target: null,
    cacheDir: null,
    rc6: null,
    rt6: null,
    rc4: null,
    cc: null,
    compileOnly: false,
    stage4Compat: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      opts.help = true;
    } else if (a === '--manifest' || a === '-m') {
      opts.manifest = argv[++i];
    } else if (a === '--project' || a === '-p') {
      opts.manifest = path.join(argv[++i], 'runelle2.json');
    } else if (a === '--module') {
      opts.modules.push(parseCliModuleSpec(argv[++i]));
    } else if (a === '--entry') {
      opts.entry = argv[++i];
    } else if (a === '-o' || a === '--out') {
      opts.out = argv[++i];
    } else if (a === '--target') {
      opts.target = argv[++i];
    } else if (a === '--cache-dir') {
      opts.cacheDir = argv[++i];
    } else if (a === '--rc6') {
      opts.rc6 = argv[++i];
    } else if (a === '--rt6') {
      opts.rt6 = argv[++i];
    } else if (a === '--rc4') {
      opts.rc4 = argv[++i];
    } else if (a === '--cc') {
      opts.cc = argv[++i];
    } else if (a === '--compile-only') {
      opts.compileOnly = true;
    } else if (a === '--stage4-compat') {
      opts.stage4Compat = true;
    } else if (a === '--json') {
      opts.json = true;
    } else if (!a.startsWith('-') && !opts.manifest) {
      opts.manifest = a.endsWith('.json') ? a : path.join(a, 'runelle2.json');
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

function printCliHelp() {
  process.stdout.write([
    'runelle2 build-graph — Stage-6 .rmi content-hash incremental DAG builder',
    '',
    'Usage:',
    '  node tools/stage6/build-graph.js [runelle2.json | --project <dir>] [options]',
    '  node tools/stage6/build-graph.js --module name=path[:dep1,dep2] ... --entry <name> -o <exe>',
    '',
    'Options:',
    '  --manifest, -m <file>   Path to runelle2.json project manifest',
    '  --project, -p <dir>     Project directory containing runelle2.json',
    '  --module <spec>         Add module (name=src.runelle[:dep1,dep2])',
    '  --entry <name>          Mark entry module (compiled without --lib)',
    '  -o, --out <path>        Output native executable path (for x64-elf)',
    '  --target <t>            x64-elf | win64-coff | arm64-elf | arm64-macho',
    '  --cache-dir <dir>       Cache directory (default: .runelle-cache)',
    '  --rc6 <path>            Path to Stage-6 rc6_3 compiler binary',
    '  --rt6 <path>            Path to runtime-stage6-vheap.o',
    '  --compile-only          Compile objects/.rmi without linking executable',
    '  --stage4-compat         Fallback to Stage-4 compiler & runtime',
    '  --json                  Emit structured JSON build result',
    '  -h, --help              Show this help',
    '',
  ].join('\n'));
}

function main(argv = process.argv.slice(2)) {
  const cli = parseCliArgs(argv);
  if (cli.help) {
    printCliHelp();
    return 0;
  }

  let buildOpts;
  if (cli.modules.length > 0) {
    buildOpts = {
      modules: cli.modules,
      entry: cli.entry,
      out: cli.out ? path.resolve(cli.out) : null,
      target: cli.target || 'x64-elf',
      cacheDir: cli.cacheDir ? path.resolve(cli.cacheDir) : path.resolve('.runelle-cache'),
      rc6: cli.rc6,
      rt6: cli.rt6,
      rc4: cli.rc4,
      cc: cli.cc,
      compileOnly: cli.compileOnly,
      stage4Compat: cli.stage4Compat,
    };
  } else {
    const manifestPath = cli.manifest || path.resolve('runelle2.json');
    const manifest = loadManifest(manifestPath);
    buildOpts = {
      modules: manifest.modules,
      entry: cli.entry,
      out: cli.out ? path.resolve(cli.out) : manifest.out,
      target: cli.target || manifest.target,
      cacheDir: cli.cacheDir ? path.resolve(cli.cacheDir) : manifest.cacheDir,
      rc6: cli.rc6,
      rt6: cli.rt6,
      rc4: cli.rc4,
      cc: cli.cc,
      compileOnly: cli.compileOnly,
      stage4Compat: cli.stage4Compat || manifest.stage4Compat,
    };
  }

  const result = buildGraph(buildOpts);
  if (cli.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    const total = result.order.length;
    process.stdout.write(
      `[runelle2 build-graph] mode=${result.mode} target=${result.target} ` +
      `compiled=${result.compiled.length}/${total} skipped=${result.skipped.length}/${total} ` +
      `relinked=${result.relinked ? 'yes' : 'no'}\n`
    );
  }
  return 0;
}

module.exports = {
  VALID_TARGETS,
  normalizeTarget,
  computeFileSha256,
  parseRmi,
  parseRmiFile,
  topoSortModules,
  computeTransitiveDeps,
  loadManifest,
  parseCliModuleSpec,
  buildGraph,
};

if (require.main === module) {
  try {
    process.exit(main());
  } catch (err) {
    process.stderr.write(`error: ${err && err.message ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
