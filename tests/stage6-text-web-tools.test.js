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

const MODS = ['template', 'diff', 'markdown', 'semver'];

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
    const obj = path.join(tmp, `rc6_${i}.o`);
    mustRunRc6(prev, [rc6SelfSrc, '-o', obj]);
    execFileSync('gcc', ['-no-pie', obj, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  return { rc6: path.join(tmp, 'rc6_3'), rt6Obj };
}

function compileAndRun(rc6, rt6Obj, tmp, name, src, extraObjs, extraRmis) {
  const srcPath = path.join(tmp, `${name}.runelle`);
  const objPath = path.join(tmp, `${name}.o`);
  const exePath = path.join(tmp, name);
  fs.writeFileSync(srcPath, src, 'utf8');
  const flags = [];
  for (const rmi of extraRmis) {
    flags.push('--import-rmi', rmi);
  }
  mustRunRc6(rc6, [srcPath, ...flags, '-o', objPath]);
  execFileSync('gcc', ['-no-pie', objPath, ...extraObjs, rt6Obj, '-Wl,-z,noexecstack', '-o', exePath], {
    env: CLEAN_ENV,
    timeout: 30000,
  });
  const res = spawnSync(exePath, [], { env: CLEAN_ENV, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 30000 });
  return { res, objPath, exePath };
}

function extractTextSection(target, buf) {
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
  const nmOut = execFileSync('nm', [exePath], { encoding: 'utf8', env: CLEAN_ENV, timeout: 15000 });
  const legacySymRe = new RegExp('\\br' + '4_');
  assert.doesNotMatch(nmOut, legacySymRe, `${exePath} must not reference any legacy stage4 symbol`);
}

test('Runelle Stage-6 Web/Dev Text Engines: template, diff, markdown & semver', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-text-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const compiled = {};

    await t.test('1. Separate compilation (.o + .rmi), 4-target cross-OS & bit-identical ARM64 .text across all 4 modules', () => {
      const legacyRe = new RegExp('\\br' + '4_');
      const homePathRe = new RegExp('/home/' + 'antigravity');
      for (const m of MODS) {
        const srcPath = path.join(STDLIB6_DIR, `${m}.runelle`);
        const srcText = fs.readFileSync(srcPath, 'utf8');
        assert.doesNotMatch(srcText, legacyRe, `${m}.runelle must have zero legacy stage4 references`);
        assert.doesNotMatch(srcText, homePathRe, `${m}.runelle must have zero hardcoded home paths`);

        const obj = path.join(tmp, `${m}.o`);
        const rmi = path.join(tmp, `${m}.rmi`);
        const winObj = path.join(tmp, `${m}.win64.obj`);
        const a64Elf = path.join(tmp, `${m}.arm64.o`);
        const a64Macho = path.join(tmp, `${m}.macho.o`);

        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmi, '-o', obj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', a64Elf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', a64Macho]);

        const rmiTxt = fs.readFileSync(rmi, 'utf8');
        assert.match(rmiTxt, /^RMI1$/m);
        assert.match(rmiTxt, new RegExp(`^MODULE s6_${m}$`, 'm'));

        const coff = fs.readFileSync(winObj);
        assert.equal(coff.readUInt16LE(0), 0x8664, `${m} win64-coff machine mismatch`);

        const eText = extractTextSection('arm64-elf', fs.readFileSync(a64Elf));
        const mText = extractTextSection('arm64-macho', fs.readFileSync(a64Macho));
        assert.ok(eText.length > 0, `${m} arm64 .text empty`);
        assert.ok(eText.equals(mText), `${m} arm64-elf vs arm64-macho .text mismatch (${eText.length}B vs ${mText.length}B)`);

        const hashMatch = rmiTxt.match(/^HASH ([0-9a-f]+)$/m);
        compiled[m] = { obj, rmi, hash: hashMatch ? hashMatch[1] : '', arm64TextBytes: eText.length };
      }
      t.diagnostic(
        MODS.map((m) => `${m}(HASH=${compiled[m].hash}, arm64.text=${compiled[m].arm64TextBytes}B)`).join(' | ')
      );
    });

    await t.test('2. s6_template: {{var}} HTML escaping, {{{raw}}}, nested {{#if}}/{{else}}/{{#unless}}, comments & 0 leaks', () => {
      const appSrc = `program
import s6_template

extern fn r6_free(h: Handle) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let ctx: Handle = tpl_ctx_new()
  let k_user: str = "user"
  let v_user: str = "<script>alert(\\"xss\\")</script> & 'ok'"
  let k_raw: str = "badge"
  let v_raw: str = "<b>PRO</b>"
  let k_admin: str = "is_admin"
  let k_beta: str = "beta"
  let k_zero: str = "zero"
  let v_zero: str = "0"
  let k_false: str = "flag_false"
  let v_false: str = "false"
  let k_role: str = "role"
  let v_role1: str = "guest"
  let v_role2: str = "owner"

  tpl_ctx_set(ctx, k_user, v_user)
  tpl_ctx_set(ctx, k_raw, v_raw)
  tpl_ctx_set_bool(ctx, k_admin, 1i64)
  tpl_ctx_set_bool(ctx, k_beta, 0i64)
  tpl_ctx_set(ctx, k_zero, v_zero)
  tpl_ctx_set(ctx, k_false, v_false)
  tpl_ctx_set(ctx, k_role, v_role1)
  // Overwrite existing key without leaking previous value
  tpl_ctx_set(ctx, k_role, v_role2)

  r6_print_i64(tpl_ctx_len(ctx))
  r6_print_i64(tpl_ctx_has(ctx, k_role))

  let t1: str = "Hello {{ user }}! {{{ badge }}}{{! hidden comment }} [{{missing}}]"
  let o1: String = tpl_render(t1, ctx)
  r6_print_str(o1)
  r6_free(o1)

  let t2: str = "{{#if is_admin}}ADMIN:{{#if beta}}BETA{{else}}{{role}}{{/if}}{{else}}USER{{/if}}|{{#if zero}}BAD{{else}}Z0{{/if}}|{{#if flag_false}}BAD{{else}}F0{{/if}}|{{#unless beta}}STABLE{{/unless}}"
  let o2: String = tpl_render(t2, ctx)
  r6_print_str(o2)
  r6_free(o2)

  let esc_in: str = "a < b & c > \\"d\\" 'e'"
  let esc_out: String = tpl_escape_html(esc_in)
  r6_print_str(esc_out)
  r6_free(esc_out)

  tpl_ctx_free(ctx)
  r6_free(k_user) r6_free(v_user) r6_free(k_raw) r6_free(v_raw)
  r6_free(k_admin) r6_free(k_beta) r6_free(k_zero) r6_free(v_zero)
  r6_free(k_false) r6_free(v_false) r6_free(k_role) r6_free(v_role1) r6_free(v_role2)
  r6_free(t1) r6_free(t2) r6_free(esc_in)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_tpl', appSrc, [compiled.template.obj], [compiled.template.rmi]);
      assert.equal(res.status, 0, `test_tpl failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);
      const lines = res.stdout.trimEnd().split('\n');
      assert.deepEqual(lines, [
        '7',
        '1',
        'Hello &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;ok&#39;! <b>PRO</b> []',
        'ADMIN:owner|Z0|F0|STABLE',
        'a &lt; b &amp; c &gt; &quot;d&quot; &#39;e&#39;',
        '0',
      ]);
    });

    await t.test('3. s6_diff: Levenshtein edit distance, similarity bps, LCS line diff, DiffStats & unified diff hunks', () => {
      const appSrc = `program
import s6_diff

extern fn r6_free(h: Handle) -> i64
extern fn r6_len(h: Handle) -> u64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let s1: str = "kitten"
  let s2: str = "sitting"
  let s3: str = "saturday"
  let s4: str = "sunday"
  let empty: str = ""
  r6_print_i64(diff_levenshtein(s1, s2))
  r6_print_i64(diff_levenshtein(s3, s4))
  r6_print_i64(diff_levenshtein(s1, s1))
  r6_print_i64(diff_levenshtein(empty, s1))
  r6_print_i64(diff_similarity_bps(s1, s1))
  r6_print_i64(diff_similarity_bps(s1, s2))

  let old_doc: str = "line1\\nline2\\nline3\\nline4\\nline5\\nline6\\nline7\\nline8\\n"
  let new_doc: str = "line1\\nline2_mod\\nline3\\nline4\\nline5\\nline6\\nline7\\nline8_mod\\nline9\\n"
  let f_old: str = "a/file.txt"
  let f_new: str = "b/file.txt"

  r6_print_i64(diff_lcs_lines(old_doc, new_doc))
  let st: DiffStats = diff_line_stats(old_doc, new_doc)
  r6_print_i64(st.common)
  r6_print_i64(st.added)
  r6_print_i64(st.deleted)
  r6_print_i64(st.changed)

  // Identical files produce empty unified diff
  let u_same: String = diff_unified(old_doc, old_doc, f_old, f_new, 1i64)
  r6_print_u64(r6_len(u_same))
  r6_free(u_same)

  // Multi-hunk unified diff with context = 1 (lines 2 and 8 separated by 5 unchanged lines -> 2 separate hunks!)
  let u: String = diff_unified(old_doc, new_doc, f_old, f_new, 1i64)
  r6_print_i64(diff_patch_changes(u))
  let marker: str = "---BEGIN-DIFF---"
  r6_print_str(marker)
  r6_print_str(u)
  let end_m: str = "---END-DIFF---"
  r6_print_str(end_m)
  r6_free(u)
  r6_free(marker) r6_free(end_m)

  r6_free(s1) r6_free(s2) r6_free(s3) r6_free(s4) r6_free(empty)
  r6_free(old_doc) r6_free(new_doc) r6_free(f_old) r6_free(f_new)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_diff', appSrc, [compiled.diff.obj], [compiled.diff.rmi]);
      assert.equal(res.status, 0, `test_diff failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const out = res.stdout;
      const beforeDiff = out.split('---BEGIN-DIFF---\n')[0].trimEnd().split('\n');
      assert.deepEqual(beforeDiff, [
        '3',     // kitten -> sitting
        '3',     // saturday -> sunday
        '0',     // identical
        '6',     // "" -> kitten
        '10000', // 100%
        '5714',  // (7 - 3) * 10000 / 7 = 5714
        '6',     // LCS lines (line1, line3, line4, line5, line6, line7)
        '6',     // common
        '3',     // added (line2_mod, line8_mod, line9)
        '2',     // deleted (line2, line8)
        '1',     // changed
        '0',     // identical unified diff length
        '5',     // 2 deletions + 3 additions
      ]);

      const diffBody = out.split('---BEGIN-DIFF---\n')[1].split('\n---END-DIFF---\n')[0];
      const expectedDiff = [
        '--- a/file.txt',
        '+++ b/file.txt',
        '@@ -1,3 +1,3 @@',
        ' line1',
        '-line2',
        '+line2_mod',
        ' line3',
        '@@ -7,2 +7,3 @@',
        ' line7',
        '-line8',
        '+line8_mod',
        '+line9',
        '',
      ].join('\n');
      assert.equal(diffBody, expectedDiff);

      const tail = out.split('---END-DIFF---\n')[1].trim();
      assert.equal(tail, '0', 'expected 0 live vheap handles');
    });

    await t.test('4. s6_markdown: CommonMark subset headings, bold/italic, code, lists, blockquote, links & XSS safety', () => {
      const appSrc = `program
import s6_markdown

extern fn r6_free(h: Handle) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let doc: str = "# Runelle **2.0**\\n\\nHello *world*, ***bold-italic***, _under_, foo_bar_baz, and \`a < b\`!\\n\\nSee [Docs](https://runelle.dev/docs?a=1&b=2) and [Evil](javascript:alert(1)).\\n\\nRaw <script>x</script> and \\\\*escaped\\\\*.\\n\\n- First **item**\\n- Second \`code\`\\n\\n1. Step one\\n2. Step two\\n\\n> Quoted *wisdom*\\n\\n---\\n\\n\`\`\`runelle\\nfn main() -> i64 { return 1 < 2 }\\n\`\`\`\\n"
  let html: String = md_to_html(doc)
  r6_print_str(html)
  r6_free(html)
  r6_free(doc)

  let inl: str = "__bold__ & [safe](/guide)"
  let inl_out: String = md_render_inline(inl)
  let sep: str = "===INLINE==="
  r6_print_str(sep)
  r6_print_str(inl_out)
  r6_free(inl) r6_free(inl_out) r6_free(sep)

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_md', appSrc, [compiled.markdown.obj], [compiled.markdown.rmi]);
      assert.equal(res.status, 0, `test_md failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const parts = res.stdout.split('===INLINE===\n');
      const html = parts[0];
      assert.ok(html.includes('<h1>Runelle <strong>2.0</strong></h1>\n'), html);
      assert.ok(html.includes('<p>Hello <em>world</em>, <strong><em>bold-italic</em></strong>, <em>under</em>, foo_bar_baz, and <code>a &lt; b</code>!</p>\n'), html);
      assert.ok(html.includes('<a href="https://runelle.dev/docs?a=1&amp;b=2">Docs</a>'), html);
      assert.ok(html.includes('<a href="#">Evil</a>'), 'javascript: link must be neutralized to #');
      assert.ok(!html.includes('javascript:'), 'javascript: must never appear in output');
      assert.ok(html.includes('Raw &lt;script&gt;x&lt;/script&gt; and *escaped*.'), html);
      assert.ok(html.includes('<ul>\n<li>First <strong>item</strong></li>\n<li>Second <code>code</code></li>\n</ul>\n'), html);
      assert.ok(html.includes('<ol>\n<li>Step one</li>\n<li>Step two</li>\n</ol>\n'), html);
      assert.ok(html.includes('<blockquote>\n<p>Quoted <em>wisdom</em></p>\n</blockquote>\n'), html);
      assert.ok(html.includes('<hr>\n'), html);
      assert.ok(html.includes('<pre><code class="language-runelle">fn main() -&gt; i64 { return 1 &lt; 2 }\n</code></pre>\n'), html);

      const afterInline = parts[1].trimEnd().split('\n');
      assert.deepEqual(afterInline, [
        '<strong>bold</strong> &amp; <a href="/guide">safe</a>',
        '0',
      ]);
    });

    await t.test('5. s6_semver: strict SemVer 2.0.0 parse, §11 precedence ladder, ^/~/range matching & bumps', () => {
      const appSrc = `program
import s6_semver

extern fn r6_free(h: Handle) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // Parse valid & invalid
  let v_ok: str = "2.14.7-rc.1+build.42"
  let sv: SemVer = semver_parse(v_ok)
  geis sv.valid == 1i64 && sv.major == 2i64 && sv.minor == 14i64 && sv.patch == 7i64 && sv.has_pre == 1i64

  let bad1: str = "01.2.3"
  let bad2: str = "1.2"
  let bad3: str = "1.2.3-01"
  let bad4: str = "1.2.3+"
  let bad5: str = "v1.2.3"
  geis semver_is_valid(bad1) == 0i64
  geis semver_is_valid(bad2) == 0i64
  geis semver_is_valid(bad3) == 0i64
  geis semver_is_valid(bad4) == 0i64
  geis semver_is_valid(bad5) == 0i64

  // Exact SemVer 2.0.0 §11 precedence ladder:
  // 1.0.0-alpha < 1.0.0-alpha.1 < 1.0.0-alpha.beta < 1.0.0-beta < 1.0.0-beta.2 < 1.0.0-beta.11 < 1.0.0-rc.1 < 1.0.0
  let p0: str = "1.0.0-alpha"
  let p1: str = "1.0.0-alpha.1"
  let p2: str = "1.0.0-alpha.beta"
  let p3: str = "1.0.0-beta"
  let p4: str = "1.0.0-beta.2"
  let p5: str = "1.0.0-beta.11"
  let p6: str = "1.0.0-rc.1"
  let p7: str = "1.0.0"
  let p7b: str = "1.0.0+20130313144700"
  let pnum: str = "1.0.0-1"

  geis semver_compare(pnum, p0) == -1i64
  geis semver_compare(p0, p1) == -1i64
  geis semver_compare(p1, p2) == -1i64
  geis semver_compare(p2, p3) == -1i64
  geis semver_compare(p3, p4) == -1i64
  geis semver_compare(p4, p5) == -1i64
  geis semver_compare(p5, p6) == -1i64
  geis semver_compare(p6, p7) == -1i64
  geis semver_compare(p7, p7b) == 0i64
  geis semver_compare(p7, p0) == 1i64
  geis semver_compare(bad1, p7) == -2i64

  // Ranges: ^, ~, >=, <=, >, <, =, *, ||, compound AND, and pre-release isolation
  let r_caret1: str = "^1.2.3"
  let r_caret0: str = "^0.2.3"
  let r_caret00: str = "^0.0.3"
  let r_tilde1: str = "~1.2.3"
  let r_comp: str = ">=1.2.0 <2.0.0"
  let r_or: str = "^1.5.0 || >=3.0.0 <4.0.0"
  let r_pre: str = ">=1.2.3-alpha.1 <2.0.0"

  let v123: str = "1.2.3"
  let v199: str = "1.9.9"
  let v200: str = "2.0.0"
  let v029: str = "0.2.9"
  let v030: str = "0.3.0"
  let v003: str = "0.0.3"
  let v004: str = "0.0.4"
  let v129: str = "1.2.9"
  let v130: str = "1.3.0"
  let v350: str = "3.5.0"
  let v123a2: str = "1.2.3-alpha.2"
  let v150a1: str = "1.5.0-alpha.1"

  geis semver_satisfies(v123, r_caret1) == 1i64
  geis semver_satisfies(v199, r_caret1) == 1i64
  geis semver_satisfies(v200, r_caret1) == 0i64
  geis semver_satisfies(v029, r_caret0) == 1i64
  geis semver_satisfies(v030, r_caret0) == 0i64
  geis semver_satisfies(v003, r_caret00) == 1i64
  geis semver_satisfies(v004, r_caret00) == 0i64

  geis semver_satisfies(v129, r_tilde1) == 1i64
  geis semver_satisfies(v130, r_tilde1) == 0i64

  geis semver_satisfies(v199, r_comp) == 1i64
  geis semver_satisfies(v200, r_comp) == 0i64
  geis semver_satisfies(v350, r_or) == 1i64
  geis semver_satisfies(v200, r_or) == 0i64

  // Pre-release isolation: 1.5.0-alpha.1 does NOT match ^1.2.3; 1.2.3-alpha.2 DOES match >=1.2.3-alpha.1 <2.0.0
  geis semver_satisfies(v150a1, r_caret1) == 0i64
  geis semver_satisfies(v123a2, r_pre) == 1i64

  // Bumps strip pre-release/build metadata
  let bm: String = semver_bump_major(v_ok)
  let bn: String = semver_bump_minor(v_ok)
  let bp: String = semver_bump_patch(v_ok)
  r6_print_str(bm)
  r6_print_str(bn)
  r6_print_str(bp)
  r6_free(bm) r6_free(bn) r6_free(bp)

  r6_free(v_ok) r6_free(bad1) r6_free(bad2) r6_free(bad3) r6_free(bad4) r6_free(bad5)
  r6_free(p0) r6_free(p1) r6_free(p2) r6_free(p3) r6_free(p4) r6_free(p5) r6_free(p6) r6_free(p7) r6_free(p7b) r6_free(pnum)
  r6_free(r_caret1) r6_free(r_caret0) r6_free(r_caret00) r6_free(r_tilde1) r6_free(r_comp) r6_free(r_or) r6_free(r_pre)
  r6_free(v123) r6_free(v199) r6_free(v200) r6_free(v029) r6_free(v030) r6_free(v003) r6_free(v004)
  r6_free(v129) r6_free(v130) r6_free(v350) r6_free(v123a2) r6_free(v150a1)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_semver', appSrc, [compiled.semver.obj], [compiled.semver.rmi]);
      assert.equal(res.status, 0, `test_semver failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);
      assert.deepEqual(res.stdout.trimEnd().split('\n'), ['3.0.0', '2.15.0', '2.14.8', '0']);
    });

    await t.test('6. Combined 4-module integration link (template + diff + markdown + semver, 0 symbol collisions, 0 leaks)', () => {
      const appSrc = `program
import s6_template
import s6_diff
import s6_markdown
import s6_semver

extern fn r6_free(h: Handle) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  // End-to-end release-notes pipeline using all 4 Wave-7H modules together!
  let cur_v: str = "2.0.0"
  let req: str = "^2.0.0"
  geis semver_satisfies(cur_v, req) == 1i64
  let next_v: String = semver_bump_minor(cur_v)

  let md_notes: str = "## Release **2.0.0**\\n\\n- Added \`s6_template\` & \`s6_diff\`"
  let notes_html: String = md_to_html(md_notes)

  let ctx: Handle = tpl_ctx_new()
  let k_ver: str = "version"
  let k_next: str = "next"
  let k_body: str = "body_html"
  let k_ok: str = "compat"
  tpl_ctx_set(ctx, k_ver, cur_v)
  tpl_ctx_set(ctx, k_next, next_v)
  tpl_ctx_set(ctx, k_body, notes_html)
  tpl_ctx_set_bool(ctx, k_ok, semver_satisfies(cur_v, req))

  let page_tpl: str = "<section data-ver=\\"{{version}}\\">{{#if compat}}{{{body_html}}}{{/if}}<footer>Next: {{next}}</footer></section>"
  let page1: String = tpl_render(page_tpl, ctx)

  let v_alt: str = "2.1.0"
  tpl_ctx_set(ctx, k_ver, v_alt)
  let page2: String = tpl_render(page_tpl, ctx)

  let dist: i64 = diff_levenshtein(page1, page2)
  geis dist == 1i64
  let fn_a: str = "v2.0.0.html"
  let fn_b: str = "v2.1.0.html"
  let ud: String = diff_unified(page1, page2, fn_a, fn_b, 0i64)
  geis diff_patch_changes(ud) == 2i64

  r6_print_str(page1)

  r6_free(ud) r6_free(page1) r6_free(page2)
  r6_free(fn_a) r6_free(fn_b) r6_free(v_alt)
  tpl_ctx_free(ctx)
  r6_free(page_tpl) r6_free(k_ver) r6_free(k_next) r6_free(k_body) r6_free(k_ok)
  r6_free(notes_html) r6_free(md_notes) r6_free(next_v) r6_free(cur_v) r6_free(req)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = MODS.map((m) => compiled[m].obj);
      const allRmis = MODS.map((m) => compiled[m].rmi);
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_combined', appSrc, allObjs, allRmis);
      assert.equal(res.status, 0, `test_combined failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);

      const lines = res.stdout.trimEnd().split('\n');
      assert.equal(lines[0], '<section data-ver="2.0.0"><h2>Release <strong>2.0.0</strong></h2>');
      assert.ok(res.stdout.includes('<li>Added <code>s6_template</code> &amp; <code>s6_diff</code></li>'));
      assert.ok(res.stdout.includes('<footer>Next: 2.1.0</footer></section>'));
      assert.equal(lines[lines.length - 1], '0', 'expected 0 live vheap handles after combined run');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
