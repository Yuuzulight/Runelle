'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STAGE6_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage6');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';

const MODULES = ['geo', 'pathfind', 'trie'];

function runRc6(compiler, args) {
  return spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
}

function mustRunRc6(compiler, args) {
  const res = runRc6(compiler, args);
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString('utf8') : ''}`
  );
  return res;
}

function acquireCompiler(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6_OBJ)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6_OBJ };
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Src = path.join(STAGE4_DIR, 'runtime-stage4.c');
  const rc4OptSrc = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
  const rt6Src = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
  const rc6SsaSrc = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
  const rc6SelfSrc = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', rt4Src, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', rt6Src, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });

  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (comp, srcBuf, outObj) => {
    const r = spawnSync(comp, [], { input: srcBuf, env: CLEAN_ENV, maxBuffer: 64 << 20, timeout: 60000 });
    assert.equal(r.status, 0, `${path.basename(comp)} failed: ${r.stderr.toString('utf8')}`);
    fs.writeFileSync(outObj, r.stdout);
  };
  const rc4OptBuf = fs.readFileSync(rc4OptSrc);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    const obj = path.join(tmp, `rc4opt_${i}.o`);
    c4(prev, rc4OptBuf, obj);
    execFileSync('gcc', ['-no-pie', obj, rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(rc6SsaSrc), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const o = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', o]);
    execFileSync('gcc', ['-no-pie', o, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function extractArm64Text(target, buf) {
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
  throw new Error(`Unsupported target: ${target}`);
}

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
}

function f64FromBitsStr(s) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setBigUint64(0, BigInt(s), true);
  return dv.getFloat64(0, true);
}

function refHaversineKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dlat = (lat2 - lat1) * rad;
  const dlon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dlat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dlon / 2) ** 2;
  return 6371.0 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

test('Runelle Stage-6d Spatial Geometry, A* Pathfinding & Trie/FSM stdlib (geo, pathfind, trie)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-spatial-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const modObjs = [];
    const modRmis = [];

    await t.test('1. Hygiene, 4-target compile (x64-elf, win64-coff, arm64-elf, arm64-macho), .rmi & bit-identical ARM64 .text', () => {
      const forbiddenWord = ['b', 'l', 'o', 'o', 'd'].join('');
      const forbiddenPath = '/' + 'home' + '/';
      const stage4Prefix = 'r4' + '_';
      const forbiddenRe = new RegExp(`(${forbiddenWord}|${forbiddenPath}|\\b${stage4Prefix})`, 'i');
      const stage4SymRe = new RegExp(`\\b${stage4Prefix}`);

      for (const m of MODULES) {
        const srcPath = path.join(STDLIB6_DIR, `${m}.runelle`);
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.equal(forbiddenRe.test(text), false, `${m}.runelle contains forbidden pattern`);

        const objX64 = path.join(tmp, `${m}.o`);
        const rmiPath = path.join(tmp, `${m}.rmi`);
        const objWin = path.join(tmp, `${m}.win64.obj`);
        const objA64Elf = path.join(tmp, `${m}.arm64.o`);
        const objA64Macho = path.join(tmp, `${m}.macho.o`);

        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', objX64]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', objWin]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', objA64Elf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', objA64Macho]);

        const rmi = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmi, /^RMI1$/m);
        assert.match(rmi, /^HASH [0-9a-f]{16}$/m);
        assert.match(rmi, new RegExp(`^MODULE s6_${m}$`, 'm'));

        const nmOut = execFileSync('nm', [objX64], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nmOut, stage4SymRe, `${m}.o must not reference Stage-4 runtime symbols`);

        const coff = fs.readFileSync(objWin);
        assert.equal(coff.readUInt16LE(0), 0x8664, `${m}.win64.obj must be AMD64 COFF`);

        const eBuf = fs.readFileSync(objA64Elf);
        const mBuf = fs.readFileSync(objA64Macho);
        assert.equal(eBuf.readUInt16LE(18), 183, `${m}.arm64.o must be EM_AARCH64`);
        assert.equal(mBuf.readUInt32LE(0), 0xfeedfacf, `${m}.macho.o must be MH_MAGIC_64`);
        const eText = extractArm64Text('arm64-elf', eBuf);
        const mText = extractArm64Text('arm64-macho', mBuf);
        assert.ok(eText.equals(mText), `${m}: arm64-elf and arm64-macho .text must be bit-identical`);

        modObjs.push(objX64);
        modRmis.push(rmiPath);
        t.diagnostic(`${m}: x64=${fs.statSync(objX64).size}B, win64=${coff.length}B, arm64 .text=${eText.length}B IDENTICAL`);
      }
    });

    await t.test('2. Native end-to-end verification: Geo (Hull, PIP, Seg, Area, Haversine), A* & KD-Tree NN, Prefix Trie & DFA FSM + 0 leaks', () => {
      const harnessSrc = `program

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_getf64(h: Handle, idx: u64) -> f64
extern fn r6_setf64(h: Handle, idx: u64, v: f64) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn prng_next(s: u64) -> u64 {
  let mut x: u64 = s + 0x9E3779B97F4A7C15u64
  x = (x ^ (x >> 30u64)) * 0xBF58476D1CE4E5B9u64
  x = (x ^ (x >> 27u64)) * 0x94D049BB133111EBu64
  return x ^ (x >> 31u64)
}

fn set_pt(h: Handle, i: i64, x: f64, y: f64) -> i64 {
  r6_setf64(h, u64(i * 2i64), x)
  r6_setf64(h, u64(i * 2i64 + 1i64), y)
  return 0i64
}

fn abs_f64_local(x: f64) -> f64 {
  if x < 0.0 { return -x }
  return x
}

fn test_geo() -> i64 {
  // Segment intersections
  let a1: GeoPt = geo_pt(0.0, 0.0)
  let a2: GeoPt = geo_pt(4.0, 4.0)
  let b1: GeoPt = geo_pt(0.0, 4.0)
  let b2: GeoPt = geo_pt(4.0, 0.0)
  geis geo_segments_intersect(a1, a2, b1, b2) == 1i64
  // Parallel disjoint
  geis geo_segments_intersect(geo_pt(0.0, 0.0), geo_pt(4.0, 0.0), geo_pt(0.0, 1.0), geo_pt(4.0, 1.0)) == 0i64
  // Collinear overlapping vs disjoint
  geis geo_segments_intersect(geo_pt(0.0, 0.0), geo_pt(5.0, 0.0), geo_pt(3.0, 0.0), geo_pt(8.0, 0.0)) == 1i64
  geis geo_segments_intersect(geo_pt(0.0, 0.0), geo_pt(2.0, 0.0), geo_pt(3.0, 0.0), geo_pt(5.0, 0.0)) == 0i64
  // T-junction touching
  geis geo_segments_intersect(geo_pt(0.0, 0.0), geo_pt(4.0, 0.0), geo_pt(2.0, 0.0), geo_pt(2.0, 3.0)) == 1i64
  geis abs_f64_local(geo_dist_2d(geo_pt(0.0, 0.0), geo_pt(3.0, 4.0)) - 5.0) < 1.0e-12

  // Non-convex L-shaped polygon: (0,0)-(2,0)-(2,1)-(1,1)-(1,2)-(0,2), area = 3.0
  let lpoly: Handle = r6_alloc(6u64 * 16u64)
  set_pt(lpoly, 0i64, 0.0, 0.0)
  set_pt(lpoly, 1i64, 2.0, 0.0)
  set_pt(lpoly, 2i64, 2.0, 1.0)
  set_pt(lpoly, 3i64, 1.0, 1.0)
  set_pt(lpoly, 4i64, 1.0, 2.0)
  set_pt(lpoly, 5i64, 0.0, 2.0)
  geis abs_f64_local(geo_polygon_signed_area(lpoly, 6i64) - 3.0) < 1.0e-12
  geis abs_f64_local(geo_polygon_area(lpoly, 6i64) - 3.0) < 1.0e-12
  geis geo_point_in_polygon(0.5, 0.5, lpoly, 6i64) == 1i64
  geis geo_point_in_polygon(1.5, 0.5, lpoly, 6i64) == 1i64
  geis geo_point_in_polygon(0.5, 1.5, lpoly, 6i64) == 1i64
  geis geo_point_in_polygon(1.5, 1.5, lpoly, 6i64) == 0i64 // concave notch
  geis geo_point_in_polygon(1.0, 1.5, lpoly, 6i64) == 1i64 // on boundary
  geis geo_point_in_polygon(-0.1, 0.5, lpoly, 6i64) == 0i64
  r6_free(lpoly)

  // Andrew's monotone chain convex hull: 10x10 square corners + 50 interior/duplicate points
  let sq: Handle = r6_alloc(54u64 * 16u64)
  set_pt(sq, 0i64, 0.0, 0.0)
  set_pt(sq, 1i64, 10.0, 0.0)
  set_pt(sq, 2i64, 10.0, 10.0)
  set_pt(sq, 3i64, 0.0, 10.0)
  let mut seed: u64 = 1234567u64
  let mut i: i64 = 4i64
  while i < 54i64 {
    seed = prng_next(seed)
    let rx: f64 = f64(i64(seed % 900u64)) / 100.0 + 0.5
    seed = prng_next(seed)
    let ry: f64 = f64(i64(seed % 900u64)) / 100.0 + 0.5
    if i == 10i64 { set_pt(sq, i, 0.0, 0.0) }
    else if i == 11i64 { set_pt(sq, i, 5.0, 0.0) } // collinear edge point
    else { set_pt(sq, i, rx, ry) }
    i = i + 1i64
  }
  let sq_hull: Handle = geo_convex_hull(sq, 54i64)
  let sq_hn: i64 = i64(r6_len(sq_hull) / 16u64)
  geis sq_hn == 4i64
  geis abs_f64_local(geo_polygon_signed_area(sq_hull, sq_hn) - 100.0) < 1.0e-9
  r6_free(sq_hull)
  r6_free(sq)

  // Random 300-point cloud convex hull: strict CCW convexity & encloses all 300 points
  let cloud_n: i64 = 300i64
  let cloud: Handle = r6_alloc(u64(cloud_n) * 16u64)
  i = 0i64
  while i < cloud_n {
    seed = prng_next(seed)
    let cx: f64 = f64(i64(seed % 20000u64) - 10000i64) / 10.0
    seed = prng_next(seed)
    let cy: f64 = f64(i64(seed % 20000u64) - 10000i64) / 10.0
    set_pt(cloud, i, cx, cy)
    i = i + 1i64
  }
  let chull: Handle = geo_convex_hull(cloud, cloud_n)
  let chn: i64 = i64(r6_len(chull) / 16u64)
  geis chn >= 3i64 && chn < cloud_n
  geis geo_polygon_signed_area(chull, chn) > 0.0
  // Every consecutive hull triple makes a strict CCW turn
  i = 0i64
  while i < chn {
    let j: i64 = (i + 1i64) % chn
    let k: i64 = (i + 2i64) % chn
    let o: GeoPt = geo_pt(r6_getf64(chull, u64(i * 2i64)), r6_getf64(chull, u64(i * 2i64 + 1i64)))
    let a: GeoPt = geo_pt(r6_getf64(chull, u64(j * 2i64)), r6_getf64(chull, u64(j * 2i64 + 1i64)))
    let b: GeoPt = geo_pt(r6_getf64(chull, u64(k * 2i64)), r6_getf64(chull, u64(k * 2i64 + 1i64)))
    geis geo_cross(o, a, b) > 0.0
    i = i + 1i64
  }
  // Every single cloud point is inside or on the hull boundary
  i = 0i64
  while i < cloud_n {
    let px: f64 = r6_getf64(cloud, u64(i * 2i64))
    let py: f64 = r6_getf64(cloud, u64(i * 2i64 + 1i64))
    geis geo_point_in_polygon(px, py, chull, chn) == 1i64
    i = i + 1i64
  }
  r6_free(chull)
  r6_free(cloud)

  // Collinear degenerate hull -> 2 endpoints
  let col: Handle = r6_alloc(5u64 * 16u64)
  i = 0i64
  while i < 5i64 {
    set_pt(col, i, f64(i), f64(i) * 2.0)
    i = i + 1i64
  }
  let ch_col: Handle = geo_convex_hull(col, 5i64)
  geis r6_len(ch_col) / 16u64 == 2u64
  r6_free(ch_col)
  r6_free(col)

  // Print 4 Haversine distances as f64 bits for exact Node reference check (< 1e-6 km!)
  r6_print_u64(r6_f64_to_bits(geo_haversine_km(0.0, 0.0, 0.0, 180.0)))
  r6_print_u64(r6_f64_to_bits(geo_haversine_km(40.7128, -74.0060, 51.5074, -0.1278)))
  r6_print_u64(r6_f64_to_bits(geo_haversine_km(1.3521, 103.8198, 35.6762, 139.6503)))
  r6_print_u64(r6_f64_to_bits(geo_haversine_km(-33.8688, 151.2093, -33.4489, -70.6693)))
  geis geo_haversine_km(1.3521, 103.8198, 1.3521, 103.8198) == 0.0
  return chn
}

fn test_pathfind() -> i64 {
  // 15x15 grid with vertical wall at x=7, y=0..12 (leaving gap at y=13,14)
  // and second vertical wall at x=11, y=2..14 (leaving gap at y=0,1) -> S-shaped maze!
  let w: i64 = 15i64
  let h: i64 = 15i64
  let g: Handle = grid_new(w, h)
  let mut y: i64 = 0i64
  while y <= 12i64 {
    grid_set_wall(g, w, h, 7i64, y, 1i64)
    y = y + 1i64
  }
  y = 2i64
  while y <= 14i64 {
    grid_set_wall(g, w, h, 11i64, y, 1i64)
    y = y + 1i64
  }

  // Optimal path from (0,0) to (14,14):
  // Go down to y=13 (+13), cross x=7..8, go up to y=1 (+12), cross x=11..12, go down to y=14 (+13), total dx = 14
  // Total steps = 14 (dx) + 13 (down) + 12 (up) + 13 (down) = 52!
  let path: Handle = astar_grid_path(g, w, h, 0i64, 0i64, 14i64, 14i64)
  geis u64(path) != 0u64
  let plen: i64 = i64(r6_len(path) / 8u64)
  geis plen == 53i64
  geis astar_grid_dist(g, w, h, 0i64, 0i64, 14i64, 14i64) == 52i64
  geis r6_get64(path, 0u64) == 0i64
  geis r6_get64(path, u64(plen - 1i64)) == 14i64 * w + 14i64

  // Verify every single step along reconstructed path is legal and wall-free
  let mut i: i64 = 0i64
  while i < plen {
    let cid: i64 = r6_get64(path, u64(i))
    let cx: i64 = cid % w
    let cy: i64 = cid / w
    geis grid_get_wall(g, w, h, cx, cy) == 0i64
    if i > 0i64 {
      let pid: i64 = r6_get64(path, u64(i - 1i64))
      let px: i64 = pid % w
      let py: i64 = pid / w
      let mut dx: i64 = cx - px
      if dx < 0i64 { dx = -dx }
      let mut dy: i64 = cy - py
      if dy < 0i64 { dy = -dy }
      geis dx + dy == 1i64
    }
    i = i + 1i64
  }
  r6_free(path)

  // Start == goal
  geis astar_grid_dist(g, w, h, 3i64, 3i64, 3i64, 3i64) == 0i64

  // Seal gap at x=7 (y=13, 14) -> goal becomes unreachable
  grid_set_wall(g, w, h, 7i64, 13i64, 1i64)
  grid_set_wall(g, w, h, 7i64, 14i64, 1i64)
  geis astar_grid_dist(g, w, h, 0i64, 0i64, 14i64, 14i64) == -1i64
  let no_path: Handle = astar_grid_path(g, w, h, 0i64, 0i64, 14i64, 14i64)
  geis u64(no_path) == 0u64
  grid_free(g)

  // 2D KD-Tree Nearest-Neighbor & Radius Search vs Brute Force on 1,000 points
  let pn: i64 = 1000i64
  let pts: Handle = r6_alloc(u64(pn) * 16u64)
  let mut seed: u64 = 987654321u64
  i = 0i64
  while i < pn {
    seed = prng_next(seed)
    let x: f64 = f64(i64(seed % 100000u64) - 50000i64) / 100.0
    seed = prng_next(seed)
    let yv: f64 = f64(i64(seed % 100000u64) - 50000i64) / 100.0
    set_pt(pts, i, x, yv)
    i = i + 1i64
  }
  let kdt: Handle = spatial_index_new(pts, pn)
  let mut q: i64 = 0i64
  while q < 150i64 {
    seed = prng_next(seed)
    let qx: f64 = f64(i64(seed % 100000u64) - 50000i64) / 100.0
    seed = prng_next(seed)
    let qy: f64 = f64(i64(seed % 100000u64) - 50000i64) / 100.0
    let kd_id: i64 = spatial_nearest(kdt, qx, qy)
    let bf_id: i64 = nearest_neighbor_2d(pts, pn, qx, qy)
    geis kd_id == bf_id
    q = q + 1i64
  }
  // Radius count exact match against brute-force scan across 25 queries
  q = 0i64
  while q < 25i64 {
    seed = prng_next(seed)
    let qx: f64 = f64(i64(seed % 100000u64) - 50000i64) / 100.0
    seed = prng_next(seed)
    let qy: f64 = f64(i64(seed % 100000u64) - 50000i64) / 100.0
    let rad: f64 = 85.0
    let kd_cnt: i64 = spatial_radius_count(kdt, qx, qy, rad)
    let mut bf_cnt: i64 = 0i64
    let r2: f64 = rad * rad
    i = 0i64
    while i < pn {
      let dx: f64 = qx - r6_getf64(pts, u64(i * 2i64))
      let dy: f64 = qy - r6_getf64(pts, u64(i * 2i64 + 1i64))
      if dx * dx + dy * dy <= r2 {
        bf_cnt = bf_cnt + 1i64
      }
      i = i + 1i64
    }
    geis kd_cnt == bf_cnt
    q = q + 1i64
  }
  spatial_index_free(kdt)
  r6_free(pts)
  return 52i64
}

fn make_bin_str(n: i64) -> Handle {
  if n == 0i64 {
    let h0: Handle = r6_alloc(1u64)
    r6_set8(h0, 0u64, 48i64)
    return h0
  }
  let mut bits: i64 = 0i64
  let mut tmp: i64 = n
  while tmp > 0i64 {
    bits = bits + 1i64
    tmp = tmp / 2i64
  }
  let h: Handle = r6_alloc(u64(bits))
  let mut k: i64 = bits - 1i64
  tmp = n
  while k >= 0i64 {
    r6_set8(h, u64(k), 48i64 + (tmp & 1i64))
    tmp = tmp / 2i64
    k = k - 1i64
  }
  return h
}

fn test_trie_fsm() -> i64 {
  let tr: Handle = trie_new()
  let w1: str = "app"
  let w2: str = "apple"
  let w3: str = "application"
  let w4: str = "apply"
  let w5: str = "apt"
  let w6: str = "banana"
  let w7: str = "band"
  let w8: str = "bandana"
  let w9: str = "cat"
  geis trie_insert(tr, w1) == 1i64
  geis trie_insert(tr, w2) == 1i64
  geis trie_insert(tr, w3) == 1i64
  geis trie_insert(tr, w4) == 1i64
  geis trie_insert(tr, w5) == 1i64
  geis trie_insert(tr, w6) == 1i64
  geis trie_insert(tr, w7) == 1i64
  geis trie_insert(tr, w8) == 1i64
  geis trie_insert(tr, w9) == 1i64
  // Duplicate insert returns 0 and does not inflate counts
  geis trie_insert(tr, w2) == 0i64

  geis trie_has(tr, w2) == 1i64
  geis trie_has(tr, w8) == 1i64
  let p_appl: str = "appl"
  let p_dog: str = "dog"
  let p_empty: str = ""
  let p_ap: str = "ap"
  let p_ban: str = "ban"
  geis trie_has(tr, p_appl) == 0i64
  geis trie_has(tr, p_dog) == 0i64
  geis trie_count_prefix(tr, p_empty) == 9i64
  geis trie_count_prefix(tr, p_ap) == 5i64
  geis trie_count_prefix(tr, w1) == 4i64
  geis trie_count_prefix(tr, p_appl) == 3i64
  geis trie_count_prefix(tr, p_ban) == 3i64
  geis trie_count_prefix(tr, w7) == 2i64
  geis trie_count_prefix(tr, p_dog) == 0i64

  let q1: str = "applesauce"
  let q2: str = "applications"
  let q3: str = "appreciate"
  let q4: str = "bandanas"
  let q5: str = "bandit"
  let q6: str = "zebra"
  geis trie_longest_prefix_len(tr, q1) == 5i64
  geis trie_longest_prefix_len(tr, q2) == 11i64
  geis trie_longest_prefix_len(tr, q3) == 3i64
  geis trie_longest_prefix_len(tr, q4) == 7i64
  geis trie_longest_prefix_len(tr, q5) == 4i64
  geis trie_longest_prefix_len(tr, q6) == 0i64

  // Bulk insert 200 dynamic binary strings to exercise node-pool realloc growth
  let mut i: i64 = 0i64
  while i < 200i64 {
    let bs: Handle = make_bin_str(i)
    geis trie_insert(tr, bs) == 1i64
    geis trie_has(tr, bs) == 1i64
    r6_free(bs)
    i = i + 1i64
  }
  geis trie_count_prefix(tr, p_empty) == 209i64
  trie_free(tr)

  r6_free(w1) r6_free(w2) r6_free(w3) r6_free(w4) r6_free(w5)
  r6_free(w6) r6_free(w7) r6_free(w8) r6_free(w9)
  r6_free(p_appl) r6_free(p_dog) r6_free(p_empty) r6_free(p_ap) r6_free(p_ban)
  r6_free(q1) r6_free(q2) r6_free(q3) r6_free(q4) r6_free(q5) r6_free(q6)

  // FSM 1: Signed decimal integer DFA ^[+-]?[0-9]+$
  let int_dfa: Handle = fsm_new(3i64, 128i64, 0i64)
  fsm_set_trans(int_dfa, 0i64, 43i64, 1i64) // '+'
  fsm_set_trans(int_dfa, 0i64, 45i64, 1i64) // '-'
  fsm_set_trans_range(int_dfa, 0i64, 48i64, 57i64, 2i64)
  fsm_set_trans_range(int_dfa, 1i64, 48i64, 57i64, 2i64)
  fsm_set_trans_range(int_dfa, 2i64, 48i64, 57i64, 2i64)
  fsm_set_accept(int_dfa, 2i64, 1i64)

  let ok1: str = "0"
  let ok2: str = "-98765"
  let ok3: str = "+42"
  let bad1: str = ""
  let bad2: str = "-"
  let bad3: str = "12a3"
  let bad4: str = "--5"
  geis fsm_accepts_bytes(int_dfa, ok1) == 1i64
  geis fsm_accepts_bytes(int_dfa, ok2) == 1i64
  geis fsm_accepts_bytes(int_dfa, ok3) == 1i64
  geis fsm_accepts_bytes(int_dfa, bad1) == 0i64
  geis fsm_accepts_bytes(int_dfa, bad2) == 0i64
  geis fsm_accepts_bytes(int_dfa, bad3) == 0i64
  geis fsm_accepts_bytes(int_dfa, bad4) == 0i64
  geis fsm_step(int_dfa, 0i64, 45i64) == 1i64
  geis fsm_step(int_dfa, 1i64, 53i64) == 2i64
  geis fsm_step(int_dfa, 2i64, 65i64) == -1i64
  r6_free(ok1) r6_free(ok2) r6_free(ok3)
  r6_free(bad1) r6_free(bad2) r6_free(bad3) r6_free(bad4)
  fsm_free(int_dfa)

  // FSM 2: Binary multiples-of-3 DFA over ASCII '0'(48) / '1'(49)
  let mod3: Handle = fsm_new(3i64, 128i64, 0i64)
  fsm_set_accept(mod3, 0i64, 1i64)
  fsm_set_trans(mod3, 0i64, 48i64, 0i64) fsm_set_trans(mod3, 0i64, 49i64, 1i64)
  fsm_set_trans(mod3, 1i64, 48i64, 2i64) fsm_set_trans(mod3, 1i64, 49i64, 0i64)
  fsm_set_trans(mod3, 2i64, 48i64, 1i64) fsm_set_trans(mod3, 2i64, 49i64, 2i64)
  i = 0i64
  while i < 64i64 {
    let bs: Handle = make_bin_str(i)
    let want: i64 = if (i % 3i64) == 0i64 { 1i64 } else { 0i64 }
    geis fsm_accepts_bytes(mod3, bs) == want
    geis fsm_run_bytes(mod3, bs) == (i % 3i64)
    r6_free(bs)
    i = i + 1i64
  }
  fsm_free(mod3)
  return 209i64
}

fn main() -> i64 {
  r6_print_i64(test_geo())
  r6_print_i64(test_pathfind())
  r6_print_i64(test_trie_fsm())
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const appSrc = path.join(tmp, 'spatial_app.runelle');
      const appObj = path.join(tmp, 'spatial_app.o');
      const appExe = path.join(tmp, 'spatial_app');
      fs.writeFileSync(appSrc, harnessSrc);

      const importFlags = modRmis.flatMap((r) => ['--import-rmi', r]);
      mustRunRc6(rc6, [appSrc, ...importFlags, '-o', appObj]);
      execFileSync('gcc', ['-no-pie', appObj, ...modObjs, rt6Obj, '-o', appExe], { env: CLEAN_ENV, timeout: 30000 });
      assertCleanElfExe(appExe);

      const run = spawnSync(appExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 20000 });
      assert.equal(run.status, 0, `spatial_app failed (${run.status}): ${run.stderr}`);
      const lines = run.stdout.trim().split('\n');
      assert.equal(lines.length, 8, `unexpected output:\n${run.stdout}`);

      // Verify Haversine distances against exact JS Math reference (< 1e-6 km = sub-millimeter!)
      const pairs = [
        ['Antipodes', 0, 0, 0, 180],
        ['NYC-London', 40.7128, -74.0060, 51.5074, -0.1278],
        ['Singapore-Tokyo', 1.3521, 103.8198, 35.6762, 139.6503],
        ['Sydney-Santiago', -33.8688, 151.2093, -33.4489, -70.6693],
      ];
      for (let i = 0; i < pairs.length; i++) {
        const [label, lat1, lon1, lat2, lon2] = pairs[i];
        const got = f64FromBitsStr(lines[i]);
        const exp = refHaversineKm(lat1, lon1, lat2, lon2);
        const err = Math.abs(got - exp);
        assert.ok(err < 1e-6, `${label} Haversine mismatch: got=${got}, exp=${exp}, err=${err}`);
        t.diagnostic(`Haversine ${label}: ${got.toFixed(6)} km (err=${err.toExponential(2)} km)`);
      }

      const hullCount = Number(lines[4]);
      assert.ok(hullCount >= 3 && hullCount < 300, `unexpected hull vertex count: ${lines[4]}`);
      assert.equal(lines[5], '52');
      assert.equal(lines[6], '209');
      assert.equal(lines[7], '0', 'expected zero leaked vheap handles');
    });

    await t.test('3. Deterministic exit 2 safety traps on OOB grid/FSM/polygon arguments', () => {
      const importFlags = modRmis.flatMap((r) => ['--import-rmi', r]);
      const trapCases = [
        ['trap_grid_oob', 'let g: Handle = grid_new(4i64, 4i64)\n  let v: i64 = grid_set_wall(g, 4i64, 4i64, 4i64, 0i64, 1i64)\n  grid_free(g)\n  return v'],
        ['trap_astar_oob', 'let g: Handle = grid_new(4i64, 4i64)\n  let v: i64 = astar_grid_dist(g, 4i64, 4i64, 0i64, 0i64, 5i64, 0i64)\n  grid_free(g)\n  return v'],
        ['trap_fsm_oob', 'let f: Handle = fsm_new(2i64, 128i64, 0i64)\n  let v: i64 = fsm_set_trans(f, 2i64, 65i64, 0i64)\n  fsm_free(f)\n  return v'],
        ['trap_geo_neg', 'let p: Handle = r6_alloc(16u64)\n  let a: f64 = geo_polygon_area(p, -1i64)\n  r6_free(p)\n  return i64_from_f64(a)'],
      ];
      for (const [name, body] of trapCases) {
        const sp = path.join(tmp, `${name}.runelle`);
        const op = path.join(tmp, `${name}.o`);
        const ep = path.join(tmp, name);
        const decls = name === 'trap_geo_neg'
          ? 'extern fn r6_alloc(bytes: u64) -> Handle\nextern fn r6_free(h: Handle) -> i64\n'
          : '';
        fs.writeFileSync(sp, `program\n${decls}fn main() -> i64 {\n  ${body}\n}\n`);
        mustRunRc6(rc6, [sp, ...importFlags, '-o', op]);
        execFileSync('gcc', ['-no-pie', op, ...modObjs, rt6Obj, '-o', ep], { env: CLEAN_ENV, timeout: 30000 });
        const r = spawnSync(ep, [], { env: CLEAN_ENV, timeout: 10000 });
        assert.equal(r.status, 2, `${name} must trap with exit 2, got ${r.status}`);
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
