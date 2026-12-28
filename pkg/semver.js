'use strict';

const { PkgFault, assertNoNetworkSpec } = require('./errors');

const SEMVER_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const DEFAULT_MAX_PACKAGES = 64;
const DEFAULT_MAX_DEPTH = 32;

function parseVersion(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > 128) {
    throw new PkgFault('SemverFormat', `invalid version string: ${String(text)}`);
  }
  assertNoNetworkSpec(text, 'version');
  const m = SEMVER_RE.exec(text);
  if (!m) {
    throw new PkgFault('SemverFormat', `invalid SemVer 2.0.0 version: ${text}`, { version: text });
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  const prerelease = m[4] ? m[4].split('.').map(id => {
    if (/^\d+$/.test(id)) {
      if (id.length > 1 && id[0] === '0') {
        throw new PkgFault('SemverFormat', `numeric prerelease identifier cannot have leading zero: ${text}`);
      }
      // Compare arbitrarily large numeric prerelease identifiers without IEEE-754 precision loss.
      return BigInt(id);
    }
    return id;
  }) : [];
  const build = m[5] ? m[5].split('.') : [];
  return Object.freeze({ major, minor, patch, prerelease, build, raw: text });
}

function compareIdentifiers(a, b) {
  const aNum = typeof a === 'bigint';
  const bNum = typeof b === 'bigint';
  if (aNum && bNum) return a < b ? -1 : a > b ? 1 : 0;
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareVersion(aInput, bInput) {
  const a = typeof aInput === 'string' ? parseVersion(aInput) : aInput;
  const b = typeof bInput === 'string' ? parseVersion(bInput) : bInput;
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareIdentifiers(aPre[i], bPre[i]);
    if (cmp !== 0) return cmp;
  }
  return aPre.length < bPre.length ? -1 : aPre.length > bPre.length ? 1 : 0;
}

function formatVersion(v) {
  const parsed = typeof v === 'string' ? parseVersion(v) : v;
  let out = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  if (parsed.prerelease.length) out += '-' + parsed.prerelease.map(String).join('.');
  if (parsed.build.length) out += '+' + parsed.build.join('.');
  return out;
}

function makeSimpleVersion(major, minor, patch) {
  return Object.freeze({ major, minor, patch, prerelease: [], build: [], raw: `${major}.${minor}.${patch}` });
}

function expandTerm(term) {
  const m = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(term);
  if (!m) throw new PkgFault('SemverConstraint', `invalid constraint term: ${term}`);
  const op = m[1] || '=';
  const ver = parseVersion(m[2]);
  if (op === '^') {
    let upper;
    if (ver.major > 0) upper = makeSimpleVersion(ver.major + 1, 0, 0);
    else if (ver.minor > 0) upper = makeSimpleVersion(0, ver.minor + 1, 0);
    else upper = makeSimpleVersion(0, 0, ver.patch + 1);
    return [
      { op: '>=', version: ver },
      { op: '<', version: upper },
    ];
  }
  if (op === '~') {
    return [
      { op: '>=', version: ver },
      { op: '<', version: makeSimpleVersion(ver.major, ver.minor + 1, 0) },
    ];
  }
  return [{ op, version: ver }];
}

function parseConstraint(spec) {
  if (typeof spec !== 'string') {
    throw new PkgFault('SemverConstraint', 'constraint must be a string');
  }
  assertNoNetworkSpec(spec, 'dependency constraint');
  const trimmed = spec.trim();
  if (!trimmed || trimmed.length > 256) {
    throw new PkgFault('SemverConstraint', `empty or oversized constraint: ${spec}`);
  }
  if (trimmed.includes('||') || trimmed.includes('*')) {
    throw new PkgFault('SemverConstraint', `unsupported wildcard or disjunction in constraint: ${spec}`);
  }
  const tokens = trimmed.split(/[\s,]+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 8) {
    throw new PkgFault('SemverConstraint', `invalid constraint term count: ${spec}`);
  }
  const comparators = [];
  for (const token of tokens) {
    comparators.push(...expandTerm(token));
  }
  return Object.freeze({ raw: trimmed, comparators });
}

function satisfiesComparator(ver, comp) {
  const cmp = compareVersion(ver, comp.version);
  switch (comp.op) {
    case '=': return cmp === 0;
    case '>=': return cmp >= 0;
    case '<=': return cmp <= 0;
    case '>': return cmp > 0;
    case '<': return cmp < 0;
    default: throw new PkgFault('SemverConstraint', `unknown comparator: ${comp.op}`);
  }
}

function satisfies(versionInput, constraintInput) {
  const ver = typeof versionInput === 'string' ? parseVersion(versionInput) : versionInput;
  const constraint = typeof constraintInput === 'string' ? parseConstraint(constraintInput) : constraintInput;
  for (const comp of constraint.comparators) {
    if (!satisfiesComparator(ver, comp)) return false;
  }
  if (ver.prerelease.length > 0) {
    const allowedByTuple = constraint.comparators.some(comp =>
      comp.version.prerelease.length > 0 &&
      comp.version.major === ver.major &&
      comp.version.minor === ver.minor &&
      comp.version.patch === ver.patch
    );
    if (!allowedByTuple) return false;
  }
  return true;
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeCatalog(catalogInput) {
  const catalog = new Map();
  const entries = catalogInput instanceof Map
    ? [...catalogInput.entries()]
    : Object.entries(catalogInput || {});
  for (const [name, list] of entries) {
    if (!Array.isArray(list)) {
      throw new PkgFault('CatalogFormat', `catalog entry for ${name} must be an array`);
    }
    const seenVersions = new Set();
    const sorted = list.map(pkg => {
      const ver = parseVersion(pkg.version);
      if (pkg.name !== name) {
        throw new PkgFault('CatalogFormat', `catalog package name mismatch: ${pkg.name} !== ${name}`);
      }
      if (seenVersions.has(pkg.version)) {
        throw new PkgFault('CatalogDuplicate', `duplicate version ${name}@${pkg.version} in catalog`);
      }
      seenVersions.add(pkg.version);
      return { ...pkg, _parsedVersion: ver };
    }).sort((a, b) => {
      const cmp = compareVersion(b._parsedVersion, a._parsedVersion);
      if (cmp !== 0) return cmp;
      // Deterministic tie-breaking for equal-precedence build metadata regardless of input order.
      return compareStrings(a.version, b.version);
    });
    catalog.set(name, sorted);
  }
  return catalog;
}

// Verify DAG acyclicity AND longest-path depth (including through shared leaves) in O(V + E).
// Tracks deepestChild per node so a shared-subtree depth violation reconstructs the COMPLETE
// deep path (e.g. app -> z -> a -> b -> c) for accurate conflict-directed backjumping blame.
function verifyAcyclicAndDepth(selected, rootName, maxDepth) {
  const color = new Map(); // 0=white, 1=gray, 2=black
  const subtreeHeight = new Map(); // longest downward path length from node (leaf = 0)
  const deepestChild = new Map(); // child achieving subtreeHeight (undefined for leaf)
  const stack = [];

  function buildFullPath(prefix, startNode) {
    const full = [...prefix];
    let cur = startNode;
    while (cur !== undefined) {
      full.push(cur);
      cur = deepestChild.get(cur);
    }
    return full;
  }

  function dfs(name, depth) {
    if (depth > maxDepth) {
      throw new PkgFault('GraphLimit', `dependency depth exceeds maxDepth (${maxDepth})`, {
        path: [...stack, name],
      });
    }
    color.set(name, 1);
    stack.push(name);
    const pkg = selected.get(name);
    const deps = Object.keys(pkg.dependencies || {}).sort(compareStrings);
    let maxChildHeight = -1;
    let bestChild;
    for (const dep of deps) {
      if (!selected.has(dep)) continue;
      const state = color.get(dep) || 0;
      if (state === 1) {
        const idx = stack.indexOf(dep);
        const cycle = [...stack.slice(idx), dep];
        throw new PkgFault('DependencyCycle', `dependency cycle detected: ${cycle.join(' -> ')}`, {
          cycle,
        });
      }
      let childHeight;
      if (state === 2) {
        childHeight = subtreeHeight.get(dep);
        // Enforce maxDepth even when reaching an already-visited shared subtree via a deeper path,
        // and include the ENTIRE deepest tail below dep in path for culprit attribution!
        if (depth + 1 + childHeight > maxDepth) {
          throw new PkgFault('GraphLimit', `dependency depth exceeds maxDepth (${maxDepth})`, {
            path: buildFullPath(stack, dep),
          });
        }
      } else {
        childHeight = dfs(dep, depth + 1);
      }
      if (childHeight > maxChildHeight) {
        maxChildHeight = childHeight;
        bestChild = dep;
      }
    }
    stack.pop();
    color.set(name, 2);
    const height = maxChildHeight + 1;
    subtreeHeight.set(name, height);
    if (bestChild !== undefined) deepestChild.set(name, bestChild);
    return height;
  }

  dfs(rootName, 1);
}

// Deterministic topological sort (Kahn's algorithm, dependencies before dependents,
// lexicographical tie-breaking by package name).
function computeTopologicalOrder(selected) {
  const remainingDeps = new Map();
  const dependents = new Map();
  for (const name of selected.keys()) {
    remainingDeps.set(name, 0);
    dependents.set(name, []);
  }
  for (const [name, pkg] of selected.entries()) {
    const deps = Object.keys(pkg.dependencies || {}).sort(compareStrings);
    remainingDeps.set(name, deps.length);
    for (const dep of deps) {
      dependents.get(dep).push(name);
    }
  }
  const ready = [...remainingDeps.entries()]
    .filter(([, count]) => count === 0)
    .map(([name]) => name)
    .sort(compareStrings);

  const order = [];
  while (ready.length > 0) {
    const next = ready.shift();
    order.push(next);
    const parents = dependents.get(next).sort(compareStrings);
    for (const parent of parents) {
      const nextCount = remainingDeps.get(parent) - 1;
      remainingDeps.set(parent, nextCount);
      if (nextCount === 0) {
        ready.push(parent);
        ready.sort(compareStrings);
      }
    }
  }

  if (order.length !== selected.size) {
    throw new PkgFault('DependencyCycle', 'graph contains an unresolved cycle');
  }
  return order;
}

// Deterministic bounded backtracking resolver with MRV/unit propagation and
// conflict-directed backjumping (CBJ):
// - Discards stale branch dependencies & package counts cleanly on backtrack.
// - Never blows up exponentially over unrelated multi-version leaves before a late pin.
// - Selects highest compatible versions deterministically with lexicographical tie-breaking.
// - Enforces cycle detection, conflict detection, missing-dep detection, maxPackages, and maxDepth.
function resolveGraph({ root, catalog: catalogInput, maxPackages = DEFAULT_MAX_PACKAGES, maxDepth = DEFAULT_MAX_DEPTH, maxSteps = 4096 }) {
  if (!root || typeof root !== 'object' || !root.name || !root.version) {
    throw new PkgFault('ManifestSchema', 'root package manifest is required');
  }
  const rootWithVersion = { ...root, _parsedVersion: parseVersion(root.version) };
  const catalog = normalizeCatalog(catalogInput);

  let steps = 0;
  let cycleFailure = null;
  let depthFailure = null;
  let sizeFailure = null;
  let missingFailure = null;
  let conflictFailure = null;

  function collectReachable(assignment) {
    const constraints = new Map(); // depName -> Array<{ from, spec, parsed }>
    const reachable = new Set([root.name]);
    const queue = [root.name];
    while (queue.length > 0) {
      const currentName = queue.shift();
      const currentPkg = assignment.get(currentName);
      if (!currentPkg) continue;
      const deps = currentPkg.dependencies || {};
      const depNames = Object.keys(deps).sort(compareStrings);
      for (const depName of depNames) {
        const spec = deps[depName];
        const parsed = parseConstraint(spec);
        if (!constraints.has(depName)) constraints.set(depName, []);
        constraints.get(depName).push({ from: currentName, spec, parsed });
        if (assignment.has(depName) && !reachable.has(depName)) {
          reachable.add(depName);
          queue.push(depName);
        }
      }
    }
    return { reachable, constraints };
  }

  function solve(assignment) {
    if (++steps > maxSteps) {
      throw new PkgFault('VersionConflict', 'dependency resolution exceeded deterministic search bound');
    }

    const { reachable, constraints } = collectReachable(assignment);

    // Prune any previously selected package that is no longer reachable from root.
    const pruned = new Map();
    for (const name of reachable) {
      pruned.set(name, assignment.get(name));
    }

    // Backtrackable maxPackages check (including required unassigned reachable deps):
    // a discarded branch must not abort a valid forced downgrade or branch into oversized subtrees.
    let unassignedCount = 0;
    for (const depName of constraints.keys()) {
      if (depName !== root.name && !pruned.has(depName)) unassignedCount++;
    }
    if (pruned.size + unassignedCount > maxPackages) {
      if (!sizeFailure) {
        sizeFailure = new PkgFault('GraphLimit', `resolved package count exceeds maxPackages (${maxPackages})`);
      }
      // Blame ONLY packages currently introducing dependencies (0-dep leaves can never reduce graph size).
      const blame = new Set();
      for (const [pkgName, pkg] of pruned.entries()) {
        if (Object.keys(pkg.dependencies || {}).length > 0) blame.add(pkgName);
      }
      return { ok: false, blame };
    }

    // Check for any cycle or depth overflow among currently assigned packages first.
    try {
      verifyAcyclicAndDepth(pruned, root.name, maxDepth);
    } catch (err) {
      if (err instanceof PkgFault && err.code === 'DependencyCycle') {
        if (!cycleFailure) cycleFailure = err;
        return { ok: false, blame: new Set(err.detail.cycle || pruned.keys()) };
      }
      if (err instanceof PkgFault && err.code === 'GraphLimit') {
        if (!depthFailure) depthFailure = err;
        return { ok: false, blame: new Set(err.detail.path || pruned.keys()) };
      }
      throw err;
    }

    // Ensure every currently assigned reachable dependency still satisfies all active constraints.
    const depNames = [...constraints.keys()].sort(compareStrings);
    for (const depName of depNames) {
      if (depName === root.name) continue;
      if (pruned.has(depName)) {
        const chosen = pruned.get(depName);
        const reqs = constraints.get(depName);
        if (!reqs.every(req => satisfies(chosen._parsedVersion, req.parsed))) {
          if (!conflictFailure) {
            conflictFailure = new PkgFault('VersionConflict', `no version of ${depName} satisfies all constraints`, {
              package: depName,
              constraints: reqs.map(r => ({ from: r.from, spec: r.spec })),
              available: (catalog.get(depName) || []).map(c => c.version),
            });
          }
          const blame = new Set([depName]);
          for (const r of reqs) blame.add(r.from);
          return { ok: false, blame };
        }
      }
    }

    // Forward-check ALL unassigned reachable dependencies and pick the most constrained (MRV /
    // unit propagation) with deterministic lexicographical tie-breaking!
    let bestDep = null;
    let bestMatching = null;
    let bestReqs = null;

    for (const depName of depNames) {
      if (depName === root.name || pruned.has(depName)) continue;
      const candidates = catalog.get(depName);
      const reqs = constraints.get(depName);
      if (!candidates || candidates.length === 0) {
        if (!missingFailure) {
          missingFailure = new PkgFault('MissingDependency', `missing offline package: ${depName}`, {
            package: depName,
            requiredBy: reqs.map(r => r.from),
          });
        }
        return { ok: false, blame: new Set(reqs.map(r => r.from)) };
      }
      const matching = candidates.filter(cand =>
        reqs.every(req => satisfies(cand._parsedVersion, req.parsed))
      );
      if (matching.length === 0) {
        if (!conflictFailure) {
          conflictFailure = new PkgFault('VersionConflict', `no version of ${depName} satisfies all constraints`, {
            package: depName,
            constraints: reqs.map(r => ({ from: r.from, spec: r.spec })),
            available: candidates.map(c => c.version),
          });
        }
        return { ok: false, blame: new Set(reqs.map(r => r.from)) };
      }
      if (bestDep === null || matching.length < bestMatching.length) {
        bestDep = depName;
        bestMatching = matching;
        bestReqs = reqs;
      }
    }

    if (bestDep === null) {
      return { ok: true, assignment: pruned };
    }

    const combinedBlame = new Set(bestReqs.map(r => r.from));
    for (const cand of bestMatching) {
      const nextAssignment = new Map(pruned);
      nextAssignment.set(bestDep, cand);
      const result = solve(nextAssignment);
      if (result.ok) return result;

      // Conflict-directed backjumping: if bestDep was not involved in the failure,
      // trying alternative versions of bestDep cannot resolve the conflict.
      if (!result.blame.has(bestDep)) {
        return result;
      }
      for (const b of result.blame) combinedBlame.add(b);
    }

    combinedBlame.delete(bestDep);
    return { ok: false, blame: combinedBlame };
  }

  const solved = solve(new Map([[root.name, rootWithVersion]]));
  if (!solved.ok) {
    if (cycleFailure) throw cycleFailure;
    if (depthFailure) throw depthFailure;
    if (sizeFailure) throw sizeFailure;
    if (missingFailure) throw missingFailure;
    if (conflictFailure) throw conflictFailure;
    throw new PkgFault('VersionConflict', 'unable to resolve dependency graph');
  }
  const selected = solved.assignment;

  // Final verification of cycle-freedom and longest-path maxDepth on winning assignment.
  verifyAcyclicAndDepth(selected, root.name, maxDepth);

  const order = computeTopologicalOrder(selected);

  const packages = order.map(name => {
    const pkg = selected.get(name);
    const copy = { ...pkg };
    delete copy._parsedVersion;
    return copy;
  });

  return {
    root: root.name,
    order,
    packages,
    byName: new Map(packages.map(p => [p.name, p])),
  };
}

module.exports = {
  DEFAULT_MAX_PACKAGES,
  DEFAULT_MAX_DEPTH,
  parseVersion,
  compareVersion,
  formatVersion,
  parseConstraint,
  satisfies,
  verifyAcyclicAndDepth,
  computeTopologicalOrder,
  resolveGraph,
};
