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

const MODULES = ['sort', 'heap', 'graph', 'bitset'];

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

test('Runelle Stage-6d DSA & Graph stdlib (sort, heap, graph, bitset): 4-target compile, runtime verification & zero leaks', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-dsa-'));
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

    await t.test('2. Native end-to-end verification: 5,000-elem introsort & radix sort, MinHeap/Deque, BFS/Topo/Dijkstra/DSU, BitSet & Bloom + 0 leaks', () => {
      const harnessSrc = `program

extern fn r6_alloc(bytes: u64) -> Handle
extern fn r6_free(h: Handle) -> i64
extern fn r6_get64(h: Handle, idx: u64) -> i64
extern fn r6_set64(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_set8(h: Handle, idx: u64, v: i64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn prng_step(s: u64) -> u64 {
  let mut x: u64 = s + 0x9E3779B97F4A7C15u64
  x = (x ^ (x >> 30u64)) * 0xBF58476D1CE4E5B9u64
  x = (x ^ (x >> 27u64)) * 0x94D049BB133111EBu64
  return x ^ (x >> 31u64)
}

fn make_tagged_key(prefix: i64, id: i64) -> Handle {
  let h: Handle = r6_alloc(12u64)
  r6_set8(h, 0u64, prefix)
  r6_set8(h, 1u64, 45i64)
  let mut v: u64 = u64(id)
  let mut i: u64 = 2u64
  while i < 12u64 {
    r6_set8(h, i, i64(48u64 + (v % 10u64)))
    v = v / 10u64
    i = i + 1u64
  }
  return h
}

fn test_sort_5000() -> i64 {
  let n: i64 = 5000i64
  let a: Handle = r6_alloc(u64(n) * 8u64)
  let mut seed: u64 = 0x123456789ABCDEF0u64
  let mut xor_before: u64 = 0u64
  let mut i: i64 = 0i64
  while i < n {
    seed = prng_step(seed)
    let mut v: i64 = i64(seed)
    if i == 0i64 { v = -9223372036854775807i64 - 1i64 }
    else if i == 1i64 { v = 9223372036854775807i64 }
    else if (i & 31i64) == 0i64 { v = -42i64 }
    r6_set64(a, u64(i), v)
    xor_before = xor_before ^ u64(v)
    i = i + 1i64
  }
  geis is_sorted_i64(a, n) == 0i64
  sort_i64(a, n)
  geis is_sorted_i64(a, n) == 1i64
  geis r6_get64(a, 0u64) == -9223372036854775807i64 - 1i64
  geis r6_get64(a, u64(n - 1i64)) == 9223372036854775807i64

  let mut xor_after: u64 = 0u64
  i = 0i64
  while i < n {
    xor_after = xor_after ^ u64(r6_get64(a, u64(i)))
    i = i + 1i64
  }
  geis xor_after == xor_before

  // Verify lower_bound & upper_bound on duplicate -42 values
  let lb: i64 = lower_bound_i64(a, n, -42i64)
  let ub: i64 = upper_bound_i64(a, n, -42i64)
  geis ub - lb >= 150i64
  geis r6_get64(a, u64(lb)) == -42i64
  geis r6_get64(a, u64(ub - 1i64)) == -42i64
  geis r6_get64(a, u64(ub)) > -42i64

  // Reverse then re-sort (exercises reverse-sorted adversarial input)
  reverse_i64(a, n)
  geis is_sorted_i64(a, n) == 0i64
  geis r6_get64(a, 0u64) == 9223372036854775807i64
  sort_i64(a, n)
  geis is_sorted_i64(a, n) == 1i64
  r6_free(a)

  // 5,000-element LSD 8-bit radix sort over full u64 range
  let u: Handle = r6_alloc(u64(n) * 8u64)
  let mut uxor_before: u64 = 0u64
  seed = 0xCAFEBABE13572468u64
  i = 0i64
  while i < n {
    seed = prng_step(seed)
    let mut uv: u64 = seed
    if i == 10i64 { uv = 0u64 }
    else if i == 20i64 { uv = 0xFFFFFFFFFFFFFFFFu64 }
    else if i == 30i64 { uv = 0x8000000000000000u64 }
    r6_set64(u, u64(i), i64(uv))
    uxor_before = uxor_before ^ uv
    i = i + 1i64
  }
  geis is_sorted_u64(u, n) == 0i64
  radix_sort_u64(u, n)
  geis is_sorted_u64(u, n) == 1i64
  geis u64(r6_get64(u, 0u64)) == 0u64
  geis u64(r6_get64(u, u64(n - 1i64))) == 0xFFFFFFFFFFFFFFFFu64
  let mut uxor_after: u64 = 0u64
  i = 0i64
  while i < n {
    uxor_after = uxor_after ^ u64(r6_get64(u, u64(i)))
    i = i + 1i64
  }
  geis uxor_after == uxor_before
  r6_free(u)

  // Small-range radix sort (exercises zero-scatter pass skipping on high zero bytes)
  let sm: Handle = r6_alloc(128u64 * 8u64)
  i = 0i64
  while i < 128i64 {
    r6_set64(sm, u64(i), (127i64 - i) * 3i64)
    i = i + 1i64
  }
  radix_sort_u64(sm, 128i64)
  geis is_sorted_u64(sm, 128i64) == 1i64
  geis r6_get64(sm, 0u64) == 0i64
  geis r6_get64(sm, 127u64) == 381i64
  r6_free(sm)
  return 5000i64
}

fn test_heap_deque() -> i64 {
  let h: Handle = minheap_new()
  let mut seed: u64 = 777u64
  let mut i: i64 = 0i64
  let mut xor_in: u64 = 0u64
  while i < 1000i64 {
    seed = prng_step(seed)
    let v: i64 = i64(seed % 100000u64) - 50000i64
    minheap_push(h, v)
    xor_in = xor_in ^ u64(v)
    i = i + 1i64
  }
  geis minheap_len(h) == 1000i64
  let mut prev: i64 = minheap_peek(h)
  let mut xor_out: u64 = 0u64
  i = 0i64
  while i < 1000i64 {
    let cur: i64 = minheap_pop(h)
    geis cur >= prev
    prev = cur
    xor_out = xor_out ^ u64(cur)
    i = i + 1i64
  }
  geis minheap_len(h) == 0i64
  geis xor_out == xor_in
  minheap_free(h)

  // Deque64 wrap-around & multi-resize verification
  let d: Handle = deque_new()
  i = 0i64
  while i < 100i64 {
    deque_push_back(d, i)
    deque_push_front(d, -(i + 1i64))
    i = i + 1i64
  }
  geis deque_len(d) == 200i64
  geis deque_peek_front(d) == -100i64
  geis deque_peek_back(d) == 99i64
  // Pop 100 from front: should be -100, -99, ..., -1
  i = 0i64
  while i < 100i64 {
    geis deque_pop_front(d) == -(100i64 - i)
    i = i + 1i64
  }
  // Pop 100 from back: should be 99, 98, ..., 0
  i = 0i64
  while i < 100i64 {
    geis deque_pop_back(d) == 99i64 - i
    i = i + 1i64
  }
  geis deque_len(d) == 0i64
  deque_free(d)
  return 1000i64
}

fn test_graph_dsu() -> i64 {
  // Weighted directed graph (7 vertices; node 6 unreachable from 0)
  // 0->1(4), 0->2(1), 2->1(2), 1->3(1), 2->3(5), 3->4(3), 1->4(10), 4->5(0), 2->5(12)
  // Shortest paths from 0: [0, 3, 1, 4, 7, 7, -1]
  // BFS hop distances from 0: [0, 1, 1, 2, 2, 2, -1]
  let g: Handle = graph_new(7i64)
  graph_add_edge(g, 0i64, 1i64, 4i64)
  graph_add_edge(g, 0i64, 2i64, 1i64)
  graph_add_edge(g, 2i64, 1i64, 2i64)
  graph_add_edge(g, 1i64, 3i64, 1i64)
  graph_add_edge(g, 2i64, 3i64, 5i64)
  graph_add_edge(g, 3i64, 4i64, 3i64)
  graph_add_edge(g, 1i64, 4i64, 10i64)
  graph_add_edge(g, 4i64, 5i64, 0i64)
  graph_add_edge(g, 2i64, 5i64, 12i64)

  let bdist: Handle = graph_bfs_dist(g, 0i64)
  geis r6_get64(bdist, 0u64) == 0i64
  geis r6_get64(bdist, 1u64) == 1i64
  geis r6_get64(bdist, 2u64) == 1i64
  geis r6_get64(bdist, 3u64) == 2i64
  geis r6_get64(bdist, 4u64) == 2i64
  geis r6_get64(bdist, 5u64) == 2i64
  geis r6_get64(bdist, 6u64) == -1i64
  r6_free(bdist)

  let ddist: Handle = graph_dijkstra(g, 0i64)
  geis r6_get64(ddist, 0u64) == 0i64
  geis r6_get64(ddist, 1u64) == 3i64
  geis r6_get64(ddist, 2u64) == 1i64
  geis r6_get64(ddist, 3u64) == 4i64
  geis r6_get64(ddist, 4u64) == 7i64
  geis r6_get64(ddist, 5u64) == 7i64
  geis r6_get64(ddist, 6u64) == -1i64
  r6_free(ddist)

  // Topological sort on acyclic graph g
  let topo: Handle = graph_topo_sort(g)
  geis u64(topo) != 0u64
  let pos: Handle = r6_alloc(7u64 * 8u64)
  let mut i: i64 = 0i64
  while i < 7i64 {
    let v: i64 = r6_get64(topo, u64(i))
    geis v >= 0i64 && v < 7i64
    r6_set64(pos, u64(v), i)
    i = i + 1i64
  }
  geis r6_get64(pos, 0u64) < r6_get64(pos, 2u64)
  geis r6_get64(pos, 2u64) < r6_get64(pos, 1u64)
  geis r6_get64(pos, 1u64) < r6_get64(pos, 3u64)
  geis r6_get64(pos, 3u64) < r6_get64(pos, 4u64)
  geis r6_get64(pos, 4u64) < r6_get64(pos, 5u64)
  r6_free(pos)
  r6_free(topo)

  // Add a back-edge 4 -> 2 creating a cycle; topo sort must reject with Handle(0u64)
  graph_add_edge(g, 4i64, 2i64, 1i64)
  let cyc: Handle = graph_topo_sort(g)
  geis u64(cyc) == 0u64
  graph_free(g)

  // Larger 100-node weighted graph (edge resize > 16 + Dijkstra heap growth)
  let g2: Handle = graph_new(100i64)
  i = 0i64
  while i < 99i64 {
    graph_add_edge(g2, i, i + 1i64, 3i64)
    if i + 2i64 < 100i64 {
      graph_add_edge(g2, i, i + 2i64, 5i64)
    }
    i = i + 1i64
  }
  // Best path 0 -> 98 = 49 hops of weight 5 = 245; 0 -> 99 = 245 + 3 = 248
  let d2: Handle = graph_dijkstra(g2, 0i64)
  geis r6_get64(d2, 98u64) == 245i64
  geis r6_get64(d2, 99u64) == 248i64
  r6_free(d2)
  graph_free(g2)

  // DSU over 500 elements: merge into 5 mod-5 congruence classes
  let dsu: Handle = dsu_new(500i64)
  let mut merges: i64 = 0i64
  i = 5i64
  while i < 500i64 {
    merges = merges + dsu_unite(dsu, i, i - 5i64)
    i = i + 1i64
  }
  geis merges == 495i64
  geis dsu_unite(dsu, 0i64, 495i64) == 0i64
  geis dsu_same(dsu, 3i64, 498i64) == 1i64
  geis dsu_same(dsu, 3i64, 499i64) == 0i64
  geis dsu_find(dsu, 2i64) == dsu_find(dsu, 497i64)
  dsu_free(dsu)
  return 248i64
}

fn test_bitset_bloom() -> i64 {
  let a: Handle = bitset_new(1000i64)
  let b: Handle = bitset_new(1000i64)
  // Set multiples of 3 in a (0, 3, ..., 999 -> 334 bits)
  let mut i: i64 = 0i64
  while i < 1000i64 {
    if (i % 3i64) == 0i64 { bitset_set(a, i) }
    if (i % 5i64) == 0i64 { bitset_set(b, i) }
    i = i + 1i64
  }
  geis bitset_popcount(a) == 334i64
  geis bitset_popcount(b) == 200i64
  geis bitset_test(a, 0i64) == 1i64
  geis bitset_test(a, 63i64) == 1i64
  geis bitset_test(a, 64i64) == 0i64
  geis bitset_test(a, 999i64) == 1i64

  bitset_clear(a, 999i64)
  geis bitset_test(a, 999i64) == 0i64
  geis bitset_popcount(a) == 333i64
  bitset_set(a, 999i64)
  geis bitset_popcount(a) == 334i64

  // Clone via or_into empty bitset, verify AND / OR / XOR popcounts
  // |A| = 334, |B| = 200, |A & B| (multiples of 15 in 0..999: 0,15..990 -> 67)
  // |A | B| = 334 + 200 - 67 = 467; |A ^ B| = 467 - 67 = 400
  let c_and: Handle = bitset_new(1000i64)
  let c_or: Handle = bitset_new(1000i64)
  let c_xor: Handle = bitset_new(1000i64)
  bitset_or_into(c_and, a)
  bitset_and_into(c_and, b)
  geis bitset_popcount(c_and) == 67i64

  bitset_or_into(c_or, a)
  bitset_or_into(c_or, b)
  geis bitset_popcount(c_or) == 467i64

  bitset_or_into(c_xor, a)
  bitset_xor_into(c_xor, b)
  geis bitset_popcount(c_xor) == 400i64

  bitset_free(a)
  bitset_free(b)
  bitset_free(c_and)
  bitset_free(c_or)
  bitset_free(c_xor)

  // Bloom filter: m = 16384 bits, k = 7 hashes, 1000 inserted keys, 2000 unseen keys
  let bf: Handle = bloom_new(16384i64, 7i64)
  i = 0i64
  while i < 1000i64 {
    let k: Handle = make_tagged_key(65i64, i)
    bloom_add_bytes(bf, k)
    r6_free(k)
    i = i + 1i64
  }
  // 0 false negatives allowed!
  i = 0i64
  while i < 1000i64 {
    let k: Handle = make_tagged_key(65i64, i)
    geis bloom_might_contain_bytes(bf, k) == 1i64
    r6_free(k)
    i = i + 1i64
  }
  // Measure false positives across 2000 disjoint keys
  let mut fp: i64 = 0i64
  i = 0i64
  while i < 2000i64 {
    let k: Handle = make_tagged_key(90i64, i + 100000i64)
    if bloom_might_contain_bytes(bf, k) != 0i64 {
      fp = fp + 1i64
    }
    r6_free(k)
    i = i + 1i64
  }
  // Theoretical FP rate for m=16384, n=1000, k=7 is ~0.11% (~2/2000); assert < 2% (40)
  geis fp < 40i64
  bloom_free(bf)
  return fp
}

fn main() -> i64 {
  r6_print_i64(test_sort_5000())
  r6_print_i64(test_heap_deque())
  r6_print_i64(test_graph_dsu())
  r6_print_i64(test_bitset_bloom())
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const appSrc = path.join(tmp, 'dsa_app.runelle');
      const appObj = path.join(tmp, 'dsa_app.o');
      const appExe = path.join(tmp, 'dsa_app');
      fs.writeFileSync(appSrc, harnessSrc);

      const importFlags = modRmis.flatMap((r) => ['--import-rmi', r]);
      mustRunRc6(rc6, [appSrc, ...importFlags, '-o', appObj]);
      execFileSync('gcc', ['-no-pie', appObj, ...modObjs, rt6Obj, '-o', appExe], { env: CLEAN_ENV, timeout: 30000 });
      assertCleanElfExe(appExe);

      const run = spawnSync(appExe, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 20000 });
      assert.equal(run.status, 0, `dsa_app failed (${run.status}): ${run.stderr}`);
      const lines = run.stdout.trim().split('\n');
      assert.equal(lines.length, 5, `unexpected output:\n${run.stdout}`);
      assert.equal(lines[0], '5000');
      assert.equal(lines[1], '1000');
      assert.equal(lines[2], '248');
      const fpCount = Number(lines[3]);
      assert.ok(Number.isInteger(fpCount) && fpCount >= 0 && fpCount < 40, `unexpected Bloom FP count: ${lines[3]}`);
      assert.equal(lines[4], '0', 'expected zero leaked vheap handles');
      t.diagnostic(`Bloom filter FP rate: ${fpCount}/2000 (${((fpCount / 2000) * 100).toFixed(2)}%), leaked handles=0`);
    });

    await t.test('3. Deterministic exit 2 safety traps on empty pops and OOB indices', () => {
      const importFlags = modRmis.flatMap((r) => ['--import-rmi', r]);
      const trapCases = [
        ['trap_heap_pop', 'let h: Handle = minheap_new()\n  let v: i64 = minheap_pop(h)\n  minheap_free(h)\n  return v'],
        ['trap_deque_pop', 'let d: Handle = deque_new()\n  let v: i64 = deque_pop_front(d)\n  deque_free(d)\n  return v'],
        ['trap_bitset_oob', 'let b: Handle = bitset_new(64i64)\n  let v: i64 = bitset_test(b, 64i64)\n  bitset_free(b)\n  return v'],
        ['trap_dsu_oob', 'let u: Handle = dsu_new(10i64)\n  let v: i64 = dsu_find(u, 10i64)\n  dsu_free(u)\n  return v'],
      ];
      for (const [name, body] of trapCases) {
        const sp = path.join(tmp, `${name}.runelle`);
        const op = path.join(tmp, `${name}.o`);
        const ep = path.join(tmp, name);
        fs.writeFileSync(sp, `program\nfn main() -> i64 {\n  ${body}\n}\n`);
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
