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
const STDLIB6_DIR = path.join(REPO_ROOT, 'stdlib', 'stage6');

const RT4_SRC = path.join(STAGE4_DIR, 'runtime-stage4.c');
const RC4_OPT_SRC = path.join(STAGE4_DIR, 'runellec4-opt.runelle');
const RT6_VHEAP_SRC = path.join(STAGE6_DIR, 'runtime-stage6-vheap.c');
const RC6_SSA_SRC = path.join(STAGE6_DIR, 'runellec6-ssa.runelle');
const RC6_SELFHOST_SRC = path.join(STAGE6_DIR, 'runellec6-selfhost.runelle');

const SEARCH_SRC = path.join(STDLIB6_DIR, 'search.runelle');
const CACHE_SRC = path.join(STDLIB6_DIR, 'cache.runelle');
const TABLE_SRC = path.join(STDLIB6_DIR, 'table.runelle');

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6 = '/tmp/rc6_shared/runtime-stage6-vheap.o';

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

function mustRunRc6(compiler, args) {
  const res = spawnSync(compiler, args, { env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
  assert.equal(
    res.status,
    0,
    `${path.basename(compiler)} ${args.join(' ')} failed (${res.status}): ${res.stderr ? res.stderr.toString('utf8') : ''}`
  );
  return res;
}

function ensureToolchain(tmp) {
  if (fs.existsSync(SHARED_RC6) && fs.existsSync(SHARED_RT6)) {
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6 };
  }
  const { bootstrapStage4Compilers } = require(path.join(REPO_ROOT, 'tools', 'ci', 'stage4-cross-verify.js'));
  const rt4Obj = path.join(tmp, 'runtime-stage4.o');
  const rt6Obj = path.join(tmp, 'runtime-stage6-vheap.o');
  execFileSync('gcc', ['-std=c11', '-O2', '-c', RT4_SRC, '-o', rt4Obj], { env: CLEAN_ENV, timeout: 30000 });
  execFileSync('gcc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', RT6_VHEAP_SRC, '-o', rt6Obj], {
    env: CLEAN_ENV,
    timeout: 30000,
  });

  const boot = bootstrapStage4Compilers(path.join(tmp, 'boot'), ['linux-x64']);
  const rc4 = boot['linux-x64'];
  const c4 = (c, src, out) => {
    const r = spawnSync(c, [], { input: src, env: CLEAN_ENV, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
    assert.equal(r.status, 0);
    fs.writeFileSync(out, r.stdout);
  };
  const rc4optSrc = fs.readFileSync(RC4_OPT_SRC);
  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? rc4 : path.join(tmp, `rc4opt_${i - 1}`);
    c4(prev, rc4optSrc, path.join(tmp, `rc4opt_${i}.o`));
    execFileSync('gcc', ['-no-pie', path.join(tmp, `rc4opt_${i}.o`), rt4Obj, '-o', path.join(tmp, `rc4opt_${i}`)], {
      env: CLEAN_ENV,
      timeout: 30000,
    });
  }
  c4(path.join(tmp, 'rc4opt_3'), fs.readFileSync(RC6_SSA_SRC), path.join(tmp, 's0.o'));
  const s0 = path.join(tmp, 's0');
  execFileSync('gcc', ['-no-pie', path.join(tmp, 's0.o'), rt4Obj, '-o', s0], { env: CLEAN_ENV, timeout: 30000 });

  for (let i = 1; i <= 3; i++) {
    const prev = i === 1 ? s0 : path.join(tmp, `rc6_${i - 1}`);
    const o = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [RC6_SELFHOST_SRC, '-o', o]);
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
  throw new Error(`Unsupported target ${target}`);
}

function assertCleanElfExe(exePath) {
  const ph = execFileSync('readelf', ['-lW', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.match(ph, /GNU_STACK.* RW /, `${exePath} missing GNU_STACK RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const needed = dyn.split('\n').filter((l) => l.includes('(NEEDED)'));
  assert.equal(needed.length, 1, `expected libc.so.6 only in ${exePath}, got: ${needed.join(', ')}`);
  assert.match(needed[0], /\[libc\.so\.6\]/);
  const nm = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  assert.doesNotMatch(nm, /\br4_/, `${exePath} must not reference Stage-4 r4_* symbols`);
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs = [], rmiFiles = []) {
  const sp = path.join(tmp, `${name}.runelle`);
  const op = path.join(tmp, `${name}.o`);
  const ep = path.join(tmp, name);
  fs.writeFileSync(sp, src);
  const rmiArgs = [];
  for (const r of rmiFiles) {
    rmiArgs.push('--import-rmi', r);
  }
  mustRunRc6(rc6, [sp, ...rmiArgs, '-o', op]);
  execFileSync('gcc', ['-no-pie', op, ...extraObjs, rt6Obj, '-Wl,-z,noexecstack', '-o', ep], {
    env: CLEAN_ENV,
    timeout: 30000,
  });
  assertCleanElfExe(ep);
  const res = spawnSync(ep, [], { env: CLEAN_ENV, encoding: 'utf8', timeout: 20000 });
  return { res, objPath: op, exePath: ep };
}

function bitsToF64(decStr) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setBigUint64(0, BigInt(decStr), true);
  return dv.getFloat64(0, true);
}

function assertClose(actual, expected, tol, label) {
  const diff = Math.abs(actual - expected);
  assert.ok(
    Number.isFinite(actual) && diff <= tol,
    `${label}: expected ${expected} +/- ${tol}, got ${actual} (diff=${diff})`
  );
}

// Reference Okapi BM25 oracle in JS for exact mathematical verification
function jsBm25Reference(docs, query, k1 = 1.2, b = 0.75) {
  const tok = (s) => (s.toLowerCase().match(/[a-z0-9]+/g) || []);
  const tokenized = docs.map((d) => ({ id: d.id, tokens: tok(d.text) }));
  const N = tokenized.length;
  const avgdl = tokenized.reduce((a, d) => a + d.tokens.length, 0) / N;
  const df = new Map();
  for (const d of tokenized) {
    for (const w of new Set(d.tokens)) {
      df.set(w, (df.get(w) || 0) + 1);
    }
  }
  const qTerms = [...new Set(tok(query))];
  const scores = new Map();
  for (const d of tokenized) {
    let sc = 0;
    const tf = new Map();
    for (const w of d.tokens) tf.set(w, (tf.get(w) || 0) + 1);
    for (const qt of qTerms) {
      const dfq = df.get(qt) || 0;
      const tfq = tf.get(qt) || 0;
      if (dfq > 0 && tfq > 0) {
        const idf = Math.log(1 + (N - dfq + 0.5) / (dfq + 0.5));
        const norm = k1 * (1 - b + b * (d.tokens.length / avgdl));
        sc += idf * ((tfq * (k1 + 1)) / (tfq + norm));
      }
    }
    scores.set(d.id, sc);
  }
  return scores;
}

test('Stage-6 Stdlib Wave-8C: BM25 Full-Text Search, O(1) LRU/TTL Cache, and Columnar Typed DataFrame', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-w8c-'));
  try {
    const { rc6, rt6Obj } = ensureToolchain(tmp);

    const mods = [
      { key: 'search', modName: 's6_search', src: SEARCH_SRC },
      { key: 'cache', modName: 's6_cache', src: CACHE_SRC },
      { key: 'table', modName: 's6_table', src: TABLE_SRC },
    ];
    const built = {};

    await t.test('1. Separate compilation (--lib --emit-rmi), 4-target emit, bit-identical ARM64 .text, SIMD & zero r4_*', () => {
      for (const m of mods) {
        const obj = path.join(tmp, `${m.key}.o`);
        const rmi = path.join(tmp, `${m.key}.rmi`);
        mustRunRc6(rc6, [m.src, '--lib', '--emit-rmi', rmi, '-o', obj]);
        const x64Buf = fs.readFileSync(obj);
        assert.equal(x64Buf.readUInt16LE(18), 62, `${m.key}.o must be x86-64 ELF`);
        const rmiText = fs.readFileSync(rmi, 'utf8');
        assert.match(rmiText, new RegExp(`^MODULE ${m.modName}$`, 'm'), `missing MODULE ${m.modName}`);
        assert.match(rmiText, /^HASH [0-9a-f]{16}$/m, `missing HASH in ${m.key}.rmi`);
        const nmOut = execFileSync('nm', [obj], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
        assert.doesNotMatch(nmOut, /\br4_/, `${m.key}.o must not reference Stage-4 r4_* symbols`);
        built[m.key] = { obj, rmi, rmiText, size: x64Buf.length };

        // 4-target cross-OS emit + bit-identical ARM64 .text check
        const winObj = path.join(tmp, `${m.key}.win64-coff.o`);
        const a64Elf = path.join(tmp, `${m.key}.arm64-elf.o`);
        const a64Macho = path.join(tmp, `${m.key}.arm64-macho.o`);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'arm64-elf', '-o', a64Elf]);
        mustRunRc6(rc6, [m.src, '--lib', '--target', 'arm64-macho', '-o', a64Macho]);

        const winBuf = fs.readFileSync(winObj);
        const elfBuf = fs.readFileSync(a64Elf);
        const machoBuf = fs.readFileSync(a64Macho);
        assert.equal(winBuf.readUInt16LE(0), 0x8664, `${m.key} win64-coff magic`);
        assert.equal(elfBuf.readUInt16LE(18), 183, `${m.key} arm64-elf e_machine`);
        assert.equal(machoBuf.readUInt32LE(0), 0xfeedfacf, `${m.key} arm64-macho magic`);

        const elfText = extractArm64Text('arm64-elf', elfBuf);
        const machoText = extractArm64Text('arm64-macho', machoBuf);
        assert.ok(
          elfText.length > 0 && elfText.equals(machoText),
          `${m.key}: arm64-elf (${elfText.length}B) vs arm64-macho (${machoText.length}B) .text mismatch`
        );
      }

      // Verify key exported APIs and SIMD emission in table.o
      assert.match(built.search.rmiText, /^STRUCT SearchHit 2 /m);
      assert.match(built.search.rmiText, /^FN search_query 3 Handle Handle i64 -> Handle$/m);
      assert.match(built.cache.rmiText, /^STRUCT CacheStats 6 /m);
      assert.match(built.cache.rmiText, /^FN cache_put 5 Handle i64 i64 i64 i64 -> i64$/m);
      assert.match(built.table.rmiText, /^STRUCT ColStatsF64 5 /m);
      assert.match(built.table.rmiText, /^FN table_sort_by 3 Handle i64 i64 -> Handle$/m);
      assert.match(built.table.rmiText, /^FN table_filter_i64_fn 3 Handle i64 u64 -> Handle$/m);

      const disTable = execFileSync('objdump', ['-d', built.table.obj], { encoding: 'utf8', env: CLEAN_ENV });
      assert.match(disTable, /\baddpd\b/, 'table.o must emit native v2f64 SIMD addpd in table_sum_f64');
    });

    await t.test('2. s6_search: ln_f64 accuracy, exact BM25 scoring vs JS oracle, top-K tie-break, 120-doc stress & 0 leaks', () => {
      const corpus = [
        { id: 101, text: 'Runelle Stage6 compiler emits native x64 and ARM64 object code with zero leaks.' },
        { id: 102, text: 'BM25 full text search engine ranks RAG documents by inverse document frequency and BM25 term frequency!' },
        { id: 103, text: 'Local RAG retrieval uses BM25 search over chunked markdown documents for fast AI agents.' },
        { id: 104, text: 'Columnar DataFrame analytics runs SIMD vector sums over contiguous float64 buffers.' },
        { id: 105, text: 'LRU cache with TTL expiration evicts cold entries in O(1) time without heap churn.' },
        { id: 106, text: 'Search ranking tie alpha beta' },
        { id: 107, text: 'Search ranking tie alpha beta' },
      ];
      const qMain = 'BM25 RAG search documents BM25';
      const expected = jsBm25Reference(corpus, qMain);

      const harness = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn main() -> i64 {
  // 1. ln_f64 precision checks
  pf(search_ln_f64(0.001))
  pf(search_ln_f64(0.5))
  pf(search_ln_f64(1.0))
  pf(search_ln_f64(2.0))
  pf(search_ln_f64(2.718281828459045))
  pf(search_ln_f64(10.0))
  pf(search_ln_f64(1000.0))

  // 2. Index 7 RAG corpus documents
  let idx: Handle = search_new()
  let d1: str = "${corpus[0].text}"
  let d2: str = "${corpus[1].text}"
  let d3: str = "${corpus[2].text}"
  let d4: str = "${corpus[3].text}"
  let d5: str = "${corpus[4].text}"
  let d6: str = "${corpus[5].text}"
  let d7: str = "${corpus[6].text}"
  search_add_doc(idx, 101i64, d1)
  search_add_doc(idx, 102i64, d2)
  search_add_doc(idx, 103i64, d3)
  search_add_doc(idx, 104i64, d4)
  search_add_doc(idx, 105i64, d5)
  search_add_doc(idx, 106i64, d6)
  search_add_doc(idx, 107i64, d7)
  r6_free(d1) r6_free(d2) r6_free(d3) r6_free(d4) r6_free(d5) r6_free(d6) r6_free(d7)

  r6_print_i64(search_doc_count(idx))

  // Case-insensitive DF check ("SEARCH" appears in docs 102, 103, 106, 107 -> df=4; "bm25" -> df=2)
  let t_search: str = "SEARCH"
  let t_bm25: str = "bm25"
  let t_miss: str = "nonexistent_term_xyz"
  r6_print_i64(search_term_df(idx, t_search))
  r6_print_i64(search_term_df(idx, t_bm25))
  r6_print_i64(search_term_df(idx, t_miss))
  r6_free(t_search) r6_free(t_bm25) r6_free(t_miss)

  // Query with duplicate term ("BM25" twice -> deduplicated)
  let q1: str = "${qMain}"
  let res: Handle = search_query(idx, q1, 3i64)
  r6_print_i64(search_results_len(res))
  let h0: SearchHit = search_results_hit(res, 0i64)
  let h1: SearchHit = search_results_hit(res, 1i64)
  let h2: SearchHit = search_results_hit(res, 2i64)
  r6_print_i64(h0.doc_id)
  pf(h0.score)
  r6_print_i64(h1.doc_id)
  pf(h1.score)
  r6_print_i64(h2.doc_id)
  pf(h2.score)
  // Verify search_score_doc agrees bit-for-bit with ranked hit score
  pf(search_score_doc(idx, h0.doc_id, q1))
  pf(search_score_doc(idx, 101i64, q1))
  search_results_free(res)
  r6_free(q1)

  // Deterministic tie-breaking: doc 106 and doc 107 have identical text -> doc 106 must rank before 107
  let q_tie: str = "alpha beta"
  let r_tie: Handle = search_query(idx, q_tie, 5i64)
  r6_print_i64(search_results_len(r_tie))
  r6_print_i64(search_results_doc_id(r_tie, 0i64))
  r6_print_i64(search_results_doc_id(r_tie, 1i64))
  search_results_free(r_tie)
  r6_free(q_tie)

  // Empty / no-match query
  let q_none: str = "quantum_unicorn_404"
  let r_none: Handle = search_query(idx, q_none, 5i64)
  r6_print_i64(search_results_len(r_none))
  search_results_free(r_none)
  r6_free(q_none)

  search_free(idx)

  // 3. Stress test: 120 docs triggering hash table rehash & buffer realloc growth
  let big: Handle = search_new()
  let mut i: i64 = 0i64
  let common: str = "common shared token stream for benchmark corpus"
  let needle: str = "common needle raretoken unique42 benchmark"
  while i < 120i64 {
    if i == 73i64 {
      search_add_doc(big, 1000i64 + i, needle)
    } else {
      search_add_doc(big, 1000i64 + i, common)
    }
    i = i + 1i64
  }
  r6_free(common)
  r6_free(needle)
  let q_big: str = "common raretoken unique42"
  let r_big: Handle = search_query(big, q_big, 3i64)
  r6_print_i64(search_doc_count(big))
  r6_print_i64(search_results_doc_id(r_big, 0i64))
  search_results_free(r_big)
  r6_free(q_big)
  search_free(big)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_search', harness, [built.search.obj], [built.search.rmi]);
      assert.equal(res.status, 0, `test_search failed (${res.status}): ${res.stderr}`);
      const L = res.stdout.trim().split('\n');

      // 1. ln_f64 accuracy
      const lnCases = [0.001, 0.5, 1.0, 2.0, Math.E, 10.0, 1000.0];
      for (let i = 0; i < lnCases.length; i++) {
        assertClose(bitsToF64(L[i]), Math.log(lnCases[i]), 1e-13, `ln(${lnCases[i]})`);
      }

      // 2. Corpus counts & DF
      assert.equal(L[7], '7');   // doc_count
      assert.equal(L[8], '4');   // df("SEARCH")
      assert.equal(L[9], '2');   // df("bm25")
      assert.equal(L[10], '0');  // df("nonexistent_term_xyz")

      // 3. Exact BM25 ranking & scores vs JS oracle
      const ranked = [...expected.entries()]
        .filter(([, sc]) => sc > 0)
        .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] - b[0]));
      assert.equal(L[11], '3'); // top_k = 3
      assert.equal(Number(L[12]), ranked[0][0], 'top-1 doc_id');
      assertClose(bitsToF64(L[13]), ranked[0][1], 1e-12, 'top-1 BM25 score');
      assert.equal(Number(L[14]), ranked[1][0], 'top-2 doc_id');
      assertClose(bitsToF64(L[15]), ranked[1][1], 1e-12, 'top-2 BM25 score');
      assert.equal(Number(L[16]), ranked[2][0], 'top-3 doc_id');
      assertClose(bitsToF64(L[17]), ranked[2][1], 1e-12, 'top-3 BM25 score');
      assertClose(bitsToF64(L[18]), ranked[0][1], 1e-12, 'search_score_doc matches top-1');
      assertClose(bitsToF64(L[19]), 0.0, 1e-15, 'non-matching doc score == 0');

      // 4. Tie breaking & empty query
      assert.equal(L[20], '2');
      assert.equal(L[21], '106');
      assert.equal(L[22], '107');
      assert.equal(L[23], '0');

      // 5. 120-doc stress test
      assert.equal(L[24], '120');
      assert.equal(L[25], '1073');

      // 6. Zero handle leaks
      assert.equal(L[26], '0');
    });

    await t.test('3. s6_cache: O(1) LRU eviction, deterministic TTL, CacheStats sret, 500-key stress, blob cache & 0 leaks', () => {
      const harness = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // 1. Capacity-3 LRU order, update-without-evict, peek-without-reorder, TTL expiration
  let c: Handle = cache_new(3i64)
  let r1: i64 = cache_put(c, 10i64, 100i64, 0i64, 1000i64)     // never expires
  let r2: i64 = cache_put(c, 20i64, 200i64, 50i64, 1000i64)    // expires at 1050
  let r3: i64 = cache_put(c, 30i64, 300i64, 200i64, 1000i64)   // expires at 1200
  // LRU order MRU->LRU: 30, 20, 10
  // Peek 10 does NOT move it to MRU or affect hit stats
  let pk10: i64 = cache_peek(c, 10i64, 1010i64, -1i64)
  let lru_before: i64 = cache_lru_key(c)
  // Get 10 promotes 10 to MRU -> order: 10, 30, 20
  let g10: i64 = cache_get(c, 10i64, 1010i64, -1i64)
  let mru_after: i64 = cache_mru_key(c)
  let lru_after: i64 = cache_lru_key(c)
  // Update existing key 30 in FULL cache must NOT evict anything
  let upd30: i64 = cache_put(c, 30i64, 333i64, 200i64, 1010i64) // order: 30, 10, 20
  // Insert key 40 at t=1010 evicts LRU tail (20, which is still live at 1010 < 1050)
  let r4: i64 = cache_put(c, 40i64, 400i64, 30i64, 1010i64)     // expires at 1040; order: 40, 30, 10
  let has20: i64 = cache_has(c, 20i64, 1010i64)
  let g40_ok: i64 = cache_get(c, 40i64, 1039i64, -1i64)         // hit (t=1039 < 1040)
  let g40_exp: i64 = cache_get(c, 40i64, 1040i64, -99i64)       // expired lazily at t=1040!
  let g30_ok: i64 = cache_get(c, 30i64, 1040i64, -1i64)         // hit (333)
  let g99_miss: i64 = cache_get(c, 99i64, 1040i64, -77i64)      // plain miss

  // Purge remaining expired entries at t=1300 (30 expires at 1210; 10 has ttl=0 so survives!)
  let purged: i64 = cache_purge_expired(c, 1300i64)
  let st: CacheStats = cache_stats(c)
  let hr_bits: u64 = r6_f64_to_bits(cache_hit_rate(c))

  r6_print_i64(if r1 == 1i64 && r2 == 1i64 && r3 == 1i64 && upd30 == 0i64 && r4 == 1i64 { 1i64 } else { 0i64 })
  r6_print_i64(pk10)
  r6_print_i64(lru_before)
  r6_print_i64(g10)
  r6_print_i64(mru_after)
  r6_print_i64(lru_after)
  r6_print_i64(has20)
  r6_print_i64(g40_ok)
  r6_print_i64(g40_exp)
  r6_print_i64(g30_ok)
  r6_print_i64(g99_miss)
  r6_print_i64(purged)
  r6_print_i64(st.hits)        // 3 (g10, g40_ok, g30_ok)
  r6_print_i64(st.misses)      // 2 (g40_exp, g99_miss)
  r6_print_i64(st.evictions)   // 1 (key 20 evicted)
  r6_print_i64(st.expirations) // 2 (key 40 lazy + key 30 purged)
  r6_print_i64(st.len)         // 1 (only key 10 survives)
  r6_print_i64(st.cap)         // 3
  r6_print_u64(hr_bits)        // 3/5 = 0.6

  // Explicit delete + clear + monotonic clock sanity
  let del10: i64 = cache_del(c, 10i64)
  let del10_again: i64 = cache_del(c, 10i64)
  r6_print_i64(if del10 == 1i64 && del10_again == 0i64 && cache_len(c) == 0i64 && cache_now_ms() >= 0i64 { 1i64 } else { 0i64 })
  cache_free(c)

  // 2. Capacity-1 edge case
  let c1: Handle = cache_new(1i64)
  cache_put(c1, 1i64, 11i64, 10i64, 100i64)
  cache_put(c1, 2i64, 22i64, 10i64, 105i64)
  let c1_ok: i64 = if cache_len(c1) == 1i64 && cache_has(c1, 1i64, 105i64) == 0i64 && cache_get(c1, 2i64, 105i64, -1i64) == 22i64 && cache_get(c1, 2i64, 115i64, -1i64) == -1i64 && cache_len(c1) == 0i64 { 1i64 } else { 0i64 }
  r6_print_i64(c1_ok)
  cache_free(c1)

  // 3. 500-key stress test on capacity-64 cache
  let cs: Handle = cache_new(64i64)
  let mut k: i64 = 0i64
  while k < 500i64 {
    cache_put(cs, k, k * 7i64 + 1i64, 0i64, 0i64)
    k = k + 1i64
  }
  let mut hot_ok: i64 = 1i64
  k = 436i64
  while k < 500i64 {
    if cache_get(cs, k, 0i64, -1i64) != k * 7i64 + 1i64 { hot_ok = 0i64 }
    k = k + 1i64
  }
  if cache_has(cs, 0i64, 0i64) != 0i64 || cache_has(cs, 435i64, 0i64) != 0i64 { hot_ok = 0i64 }
  let ss: CacheStats = cache_stats(cs)
  r6_print_i64(if hot_ok == 1i64 && ss.len == 64i64 && ss.evictions == 436i64 && ss.hits == 64i64 { 1i64 } else { 0i64 })
  cache_free(cs)

  // 4. Owned Blob LRU+TTL cache (verifies automatic handle cleanup on overwrite, LRU evict, TTL expire, and free!)
  let bc: Handle = cache_blob_new(2i64)
  let s1: str = "blob-alpha"
  let s1b: str = "blob-alpha-v2"
  let s2: str = "blob-beta"
  let s3: str = "blob-gamma"
  cache_blob_put(bc, 1i64, s1, 100i64, 500i64)
  cache_blob_put(bc, 1i64, s1b, 100i64, 500i64)  // overwrite frees old blob-alpha
  cache_blob_put(bc, 2i64, s2, 50i64, 500i64)    // expires at 550
  cache_blob_put(bc, 3i64, s3, 0i64, 510i64)     // evicts key 1 (LRU), frees blob-alpha-v2
  let gb1: Handle = cache_blob_get(bc, 1i64, 510i64) // evicted -> 0
  let gb2_ok: Handle = cache_blob_get(bc, 2i64, 520i64) // hit -> blob-beta
  let gb2_exp: Handle = cache_blob_get(bc, 2i64, 550i64) // expired -> 0 & frees blob-beta
  let gb3: Handle = cache_blob_get(bc, 3i64, 9999i64) // hit -> blob-gamma
  let blob_ok: i64 = if u64(gb1) == 0u64 && u64(gb2_ok) != 0u64 && r6_str_eq(gb2_ok, s2) == 1i64 && u64(gb2_exp) == 0u64 && u64(gb3) != 0u64 && r6_str_eq(gb3, s3) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(blob_ok)
  r6_free(s1) r6_free(s1b) r6_free(s2) r6_free(s3)
  r6_free(gb2_ok) r6_free(gb3)
  cache_free(bc)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_cache', harness, [built.cache.obj], [built.cache.rmi]);
      assert.equal(res.status, 0, `test_cache failed (${res.status}): ${res.stderr}`);
      const L = res.stdout.trim().split('\n');
      assert.equal(L[0], '1');      // put return codes
      assert.equal(L[1], '100');    // pk10
      assert.equal(L[2], '10');     // lru_before
      assert.equal(L[3], '100');    // g10
      assert.equal(L[4], '10');     // mru_after
      assert.equal(L[5], '20');     // lru_after
      assert.equal(L[6], '0');      // has20 after eviction
      assert.equal(L[7], '400');    // g40_ok
      assert.equal(L[8], '-99');    // g40_exp
      assert.equal(L[9], '333');    // g30_ok
      assert.equal(L[10], '-77');   // g99_miss
      assert.equal(L[11], '1');     // purged
      assert.equal(L[12], '3');     // hits
      assert.equal(L[13], '2');     // misses
      assert.equal(L[14], '1');     // evictions
      assert.equal(L[15], '2');     // expirations
      assert.equal(L[16], '1');     // len
      assert.equal(L[17], '3');     // cap
      assertClose(bitsToF64(L[18]), 0.6, 1e-15, 'cache hit_rate == 3/5');
      assert.equal(L[19], '1');     // del + clock
      assert.equal(L[20], '1');     // cap-1 edge
      assert.equal(L[21], '1');     // 500-key stress
      assert.equal(L[22], '1');     // blob cache zero-leak
      assert.equal(L[23], '0');     // r6_vheap_live_handles() == 0
    });

    await t.test('4. s6_table: columnar i64/f64/str DataFrame, SIMD sum/avg/min/max, filter (op & fn-ptr), stable sort_by & 0 leaks', () => {
      const harness = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_f64_to_bits(v: f64) -> u64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn pf(v: f64) -> i64 {
  return r6_print_u64(r6_f64_to_bits(v))
}

fn is_even_id(v: i64) -> i64 {
  if (v & 1i64) == 0i64 { return 1i64 }
  return 0i64
}

fn main() -> i64 {
  let df: Handle = table_new()
  let n_id: str = "id"
  let n_dept: str = "dept"
  let n_score: str = "score"
  let n_sal: str = "salary"
  let c_id: i64 = table_add_col_i64(df, n_id)
  let c_dept: i64 = table_add_col_str(df, n_dept)
  let c_score: i64 = table_add_col_f64(df, n_score)
  let c_sal: i64 = table_add_col_i64(df, n_sal)

  // Verify schema lookup & types
  let cn1: Handle = table_col_name(df, c_dept)
  let schema_ok: i64 = if table_ncols(df) == 4i64 && table_col_idx(df, n_score) == 2i64 && table_col_type(df, c_id) == 1i64 && table_col_type(df, c_score) == 2i64 && table_col_type(df, c_dept) == 3i64 && r6_str_eq(cn1, n_dept) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(schema_ok)
  r6_free(cn1)
  r6_free(n_id) r6_free(n_dept) r6_free(n_score) r6_free(n_sal)

  // Populate 21 rows (forces row_cap 16->32 realloc + str_pool realloc + odd SIMD tail!)
  let d_eng: str = "eng"
  let d_ops: str = "ops"
  let d_ai: str = "ai"
  let mut i: i64 = 0i64
  while i < 21i64 {
    let r: i64 = table_push_row(df)
    table_set_i64(df, c_id, r, i + 1i64)
    let rem: i64 = i % 3i64
    if rem == 0i64 {
      table_set_str(df, c_dept, r, d_eng)
    } else if rem == 1i64 {
      table_set_str(df, c_dept, r, d_ai)
    } else {
      table_set_str(df, c_dept, r, d_ops)
    }
    // Scores: 10.5, 11.0, 11.5, ..., 20.5 (step 0.5)
    table_set_f64(df, c_score, r, 10.5 + f64(i) * 0.5)
    // Salaries with deliberate ties for stability testing: ((20 - i) / 3) * 100
    table_set_i64(df, c_sal, r, ((20i64 - i) / 3i64) * 100i64)
    i = i + 1i64
  }

  r6_print_i64(table_nrows(df))
  r6_print_i64(table_sum_i64(df, c_id))   // sum(1..21) = 231
  r6_print_i64(table_min_i64(df, c_id))   // 1
  r6_print_i64(table_max_i64(df, c_id))   // 21
  pf(table_avg_i64(df, c_id))             // 11.0

  // SIMD v2f64 sum & ColStatsF64 sret (sum of 10.5..20.5 step 0.5 = 21 * 15.5 = 325.5)
  let st: ColStatsF64 = table_stats_f64(df, c_score)
  r6_print_i64(st.count)
  pf(st.sum)
  pf(st.avg)
  pf(st.min_val)
  pf(st.max_val)

  // Filter by str == "ai" (rows 1,4,7,10,13,16,19 -> 7 rows)
  let f_ai: Handle = table_filter_str(df, c_dept, 0i64, d_ai)
  r6_print_i64(table_nrows(f_ai))
  let s_row0: Handle = table_get_str(f_ai, c_dept, 0i64)
  r6_print_i64(if r6_str_eq(s_row0, d_ai) == 1i64 && table_get_i64(f_ai, c_id, 0i64) == 2i64 { 1i64 } else { 0i64 })
  r6_free(s_row0)

  // Chain filter on f_ai: score >= 15.0 (rows with i in {10, 13, 16, 19} -> 4 rows)
  let f_ai_hi: Handle = table_filter_f64(f_ai, c_score, 5i64, 15.0)
  r6_print_i64(table_nrows(f_ai_hi))
  pf(table_sum_f64(f_ai_hi, c_score)) // 15.5 + 17.0 + 18.5 + 20.0 = 71.0
  table_free(f_ai_hi)
  table_free(f_ai)

  // First-class function pointer filter: even IDs (2,4,...,20 -> 10 rows, sum = 110)
  let f_even: Handle = table_filter_i64_fn(df, c_id, is_even_id)
  r6_print_i64(table_nrows(f_even))
  r6_print_i64(table_sum_i64(f_even, c_id))
  table_free(f_even)

  // Stable sort by salary ASC:
  // Original rows with salary == 0 are i=18,19,20 (ids 19,20,21). Stability requires [19, 20, 21] in that exact order!
  let s_sal: Handle = table_sort_by(df, c_sal, 1i64)
  let sal_stable_ok: i64 = if table_get_i64(s_sal, c_sal, 0i64) == 0i64 && table_get_i64(s_sal, c_id, 0i64) == 19i64 && table_get_i64(s_sal, c_id, 1i64) == 20i64 && table_get_i64(s_sal, c_id, 2i64) == 21i64 && table_get_i64(s_sal, c_sal, 20i64) == 600i64 && table_get_i64(s_sal, c_id, 18i64) == 1i64 && table_get_i64(s_sal, c_id, 19i64) == 2i64 && table_get_i64(s_sal, c_id, 20i64) == 3i64 { 1i64 } else { 0i64 }
  r6_print_i64(sal_stable_ok)
  table_free(s_sal)

  // Sort by score DESC -> first row is id 21 (20.5), last row is id 1 (10.5)
  let s_sc: Handle = table_sort_by(df, c_score, 0i64)
  let sc_desc_ok: i64 = if table_get_i64(s_sc, c_id, 0i64) == 21i64 && table_get_i64(s_sc, c_id, 20i64) == 1i64 { 1i64 } else { 0i64 }
  r6_print_i64(sc_desc_ok)
  table_free(s_sc)

  // Stable sort by str dept ASC -> "ai" (7 rows: ids 2,5,8..), then "eng" (7 rows: ids 1,4,7..), then "ops" (7 rows: ids 3,6,9..)
  let s_str: Handle = table_sort_by(df, c_dept, 1i64)
  let st0: Handle = table_get_str(s_str, c_dept, 0i64)
  let st7: Handle = table_get_str(s_str, c_dept, 7i64)
  let st14: Handle = table_get_str(s_str, c_dept, 14i64)
  let str_sort_ok: i64 = if r6_str_eq(st0, d_ai) == 1i64 && table_get_i64(s_str, c_id, 0i64) == 2i64 && table_get_i64(s_str, c_id, 1i64) == 5i64 && r6_str_eq(st7, d_eng) == 1i64 && table_get_i64(s_str, c_id, 7i64) == 1i64 && r6_str_eq(st14, d_ops) == 1i64 && table_get_i64(s_str, c_id, 14i64) == 3i64 { 1i64 } else { 0i64 }
  r6_print_i64(str_sort_ok)
  r6_free(st0) r6_free(st7) r6_free(st14)
  table_free(s_str)

  // Empty filter returns valid 0-row table with intact schema
  let f_empty: Handle = table_filter_i64(df, c_id, 4i64, 9999i64)
  r6_print_i64(if table_nrows(f_empty) == 0i64 && table_ncols(f_empty) == 4i64 { 1i64 } else { 0i64 })
  table_free(f_empty)

  r6_free(d_eng) r6_free(d_ops) r6_free(d_ai)
  table_free(df)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_table', harness, [built.table.obj], [built.table.rmi]);
      assert.equal(res.status, 0, `test_table failed (${res.status}): ${res.stderr}`);
      const L = res.stdout.trim().split('\n');
      assert.equal(L[0], '1');     // schema_ok
      assert.equal(L[1], '21');    // nrows
      assert.equal(L[2], '231');   // sum_i64
      assert.equal(L[3], '1');     // min_i64
      assert.equal(L[4], '21');    // max_i64
      assertClose(bitsToF64(L[5]), 11.0, 1e-12, 'avg_i64');
      assert.equal(L[6], '21');    // st.count
      assertClose(bitsToF64(L[7]), 325.5, 1e-12, 'SIMD sum_f64');
      assertClose(bitsToF64(L[8]), 15.5, 1e-12, 'avg_f64');
      assertClose(bitsToF64(L[9]), 10.5, 1e-12, 'min_f64');
      assertClose(bitsToF64(L[10]), 20.5, 1e-12, 'max_f64');
      assert.equal(L[11], '7');    // filter_str == "ai"
      assert.equal(L[12], '1');    // row 0 check
      assert.equal(L[13], '4');    // chained filter_f64 >= 15.0
      assertClose(bitsToF64(L[14]), 71.0, 1e-12, 'chained sum_f64');
      assert.equal(L[15], '10');   // fn-ptr filter even IDs
      assert.equal(L[16], '110');  // sum of even IDs
      assert.equal(L[17], '1');    // stable sort_by salary ASC
      assert.equal(L[18], '1');    // sort_by score DESC
      assert.equal(L[19], '1');    // stable sort_by str dept ASC
      assert.equal(L[20], '1');    // empty filter schema intact
      assert.equal(L[21], '0');    // r6_vheap_live_handles() == 0
    });

    await t.test('5. Integrated 3-module link (s6_search + s6_cache + s6_table): RAG analytics pipeline & 0 leaks', () => {
      const harness = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // Store documents & BM25 query scores in s6_table, index in s6_search, cache top doc_id in s6_cache!
  let docs_tbl: Handle = table_new()
  let c_id_n: str = "doc_id"
  let c_txt_n: str = "body"
  let c_sc_n: str = "bm25"
  let c_id: i64 = table_add_col_i64(docs_tbl, c_id_n)
  let c_txt: i64 = table_add_col_str(docs_tbl, c_txt_n)
  let c_sc: i64 = table_add_col_f64(docs_tbl, c_sc_n)
  r6_free(c_id_n) r6_free(c_txt_n) r6_free(c_sc_n)

  let t0: str = "Stage6 SIMD vector engine accelerates neural tensor matmul"
  let t1: str = "BM25 inverted index powers local RAG search with exact IDF ranking"
  let t2: str = "O1 LRU TTL cache memoizes hot RAG search queries cleanly"
  let t3: str = "Columnar DataFrame supports fast filter sum avg and stable sort"

  let r0: i64 = table_push_row(docs_tbl) table_set_i64(docs_tbl, c_id, r0, 10i64) table_set_str(docs_tbl, c_txt, r0, t0)
  let r1: i64 = table_push_row(docs_tbl) table_set_i64(docs_tbl, c_id, r1, 20i64) table_set_str(docs_tbl, c_txt, r1, t1)
  let r2: i64 = table_push_row(docs_tbl) table_set_i64(docs_tbl, c_id, r2, 30i64) table_set_str(docs_tbl, c_txt, r2, t2)
  let r3: i64 = table_push_row(docs_tbl) table_set_i64(docs_tbl, c_id, r3, 40i64) table_set_str(docs_tbl, c_txt, r3, t3)
  r6_free(t0) r6_free(t1) r6_free(t2) r6_free(t3)

  // Index all rows from DataFrame into BM25 search index
  let idx: Handle = search_new()
  let mut i: i64 = 0i64
  while i < table_nrows(docs_tbl) {
    let body: Handle = table_get_str(docs_tbl, c_txt, i)
    search_add_doc(idx, table_get_i64(docs_tbl, c_id, i), body)
    r6_free(body)
    i = i + 1i64
  }

  // Score every row for query "BM25 RAG search" and store in DataFrame column
  let q: str = "BM25 RAG search"
  i = 0i64
  while i < table_nrows(docs_tbl) {
    let sc: f64 = search_score_doc(idx, table_get_i64(docs_tbl, c_id, i), q)
    table_set_f64(docs_tbl, c_sc, i, sc)
    i = i + 1i64
  }

  // Filter positive-score hits & sort descending by bm25 in DataFrame
  let hits_tbl: Handle = table_filter_f64(docs_tbl, c_sc, 4i64, 0.0)
  let ranked_tbl: Handle = table_sort_by(hits_tbl, c_sc, 0i64)
  let top_from_tbl: i64 = table_get_i64(ranked_tbl, c_id, 0i64)

  // Query BM25 directly and cache top result in LRU/TTL cache
  let qcache: Handle = cache_new(8i64)
  let qhash: i64 = 4242i64
  let cached0: i64 = cache_get(qcache, qhash, 1000i64, -1i64) // miss
  let sr: Handle = search_query(idx, q, 2i64)
  let top_from_sr: i64 = search_results_doc_id(sr, 0i64)
  cache_put(qcache, qhash, top_from_sr, 500i64, 1000i64)
  let cached1: i64 = cache_get(qcache, qhash, 1200i64, -1i64) // hit (20)
  let cached2: i64 = cache_get(qcache, qhash, 1500i64, -1i64) // expired (-1)
  let cs: CacheStats = cache_stats(qcache)

  r6_print_i64(table_nrows(ranked_tbl)) // 2 docs matched (20 and 30)
  r6_print_i64(top_from_tbl)            // 20
  r6_print_i64(top_from_sr)             // 20
  r6_print_i64(if cached0 == -1i64 && cached1 == 20i64 && cached2 == -1i64 && cs.hits == 1i64 && cs.misses == 2i64 && cs.expirations == 1i64 { 1i64 } else { 0i64 })

  search_results_free(sr)
  cache_free(qcache)
  table_free(ranked_tbl)
  table_free(hits_tbl)
  table_free(docs_tbl)
  search_free(idx)
  r6_free(q)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(
        rc6,
        rt6Obj,
        tmp,
        'test_w8c_integrated',
        harness,
        [built.search.obj, built.cache.obj, built.table.obj],
        [built.search.rmi, built.cache.rmi, built.table.rmi]
      );
      assert.equal(res.status, 0, `test_w8c_integrated failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '2',  // matched rows
        '20', // top from DataFrame sort
        '20', // top from BM25 query
        '1',  // LRU/TTL cache miss->hit->expire sequence
        '0',  // r6_vheap_live_handles() == 0
      ]);
    });

    await t.test('6. Source hygiene across all 4 owned Wave-8C files (0 forbidden names, 0 home paths, 0 r4_* in stdlib)', () => {
      const forbiddenLang = new RegExp(['b', 'l', 'o', 'o', 'd'].join(''), 'i');
      const forbiddenHome = '/' + ['home', 'antigravity'].join('/');
      const ownedFiles = [SEARCH_SRC, CACHE_SRC, TABLE_SRC, __filename];
      for (const fp of ownedFiles) {
        const text = fs.readFileSync(fp, 'utf8');
        assert.doesNotMatch(text, forbiddenLang, `forbidden identifier found in ${fp}`);
        assert.ok(!text.includes(forbiddenHome), `hardcoded home path found in ${fp}`);
        if (fp.endsWith('.runelle')) {
          assert.doesNotMatch(text, /\br4_/, `Stage-4 r4_* reference found in ${fp}`);
        }
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
