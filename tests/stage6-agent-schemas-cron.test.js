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

const MODULES = [
  {
    name: 'jsonpath',
    modName: 's6_jsonpath',
    fns: [
      'jsonpath_exists', 'jsonpath_type', 'jsonpath_get_raw', 'jsonpath_get_str',
      'jsonpath_get_i64', 'jsonpath_get_bool', 'jsonpath_array_len',
      'jschema_new', 'jschema_free', 'jschema_require', 'jschema_optional',
      'jschema_check', 'jschema_validate', 'json_check_spec',
    ],
  },
  {
    name: 'mime',
    modName: 's6_mime',
    fns: [
      'mime_from_ext', 'mime_from_path', 'ct_essence', 'mime_is_text', 'ct_param',
      'multipart_free', 'multipart_parse', 'multipart_count',
      'multipart_part_name', 'multipart_part_filename', 'multipart_part_content_type',
      'multipart_part_body', 'multipart_find_by_name',
    ],
  },
  {
    name: 'cron',
    modName: 's6_cron',
    fns: ['cron_parse', 'cron_free', 'cron_matches', 'cron_next_epoch'],
  },
];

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
    execFileSync('gcc', ['-no-pie', '-Wl,-z,noexecstack', obj, rt6Obj, '-o', path.join(tmp, `rc6_${i}`)], { env: CLEAN_ENV, timeout: 30000 });
  }
  assert.ok(fs.readFileSync(path.join(tmp, 'rc6_2.o')).equals(fs.readFileSync(path.join(tmp, 'rc6_3.o'))), 'rc6_2.o !== rc6_3.o');
  const builtRc6 = path.join(tmp, 'rc6_3');
  try {
    const sharedDir = path.dirname(SHARED_RC6);
    fs.mkdirSync(sharedDir, { recursive: true });
    const tmpRt = `${SHARED_RT6_OBJ}.${process.pid}.tmp`;
    fs.copyFileSync(rt6Obj, tmpRt);
    fs.chmodSync(tmpRt, 0o444);
    fs.renameSync(tmpRt, SHARED_RT6_OBJ);
    const tmpBin = `${SHARED_RC6}.${process.pid}.tmp`;
    fs.copyFileSync(builtRc6, tmpBin);
    fs.chmodSync(tmpBin, 0o555);
    fs.renameSync(tmpBin, SHARED_RC6);
    return { rc6: SHARED_RC6, rt6Obj: SHARED_RT6_OBJ };
  } catch {
    return { rc6: builtRc6, rt6Obj };
  }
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

test('Runelle Stage-6d Agent JSONPath/Schema, MIME/Multipart & Cron Stdlib (jsonpath, mime, cron)', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-schemas-cron-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const built = {};

    await t.test('1. 4-target compile, .rmi contracts, bit-identical AArch64 .text & hygiene', () => {
      const forbiddenRe = new RegExp('blo' + 'od', 'i');
      const homePathRe = new RegExp('/home/' + 'antigravity');
      const r4Re = new RegExp('\\b' + 'r4' + '_');

      for (const m of MODULES) {
        const srcPath = path.join(STDLIB6_DIR, `${m.name}.runelle`);
        assert.ok(fs.existsSync(srcPath), `missing ${srcPath}`);
        const text = fs.readFileSync(srcPath, 'utf8');
        assert.equal(forbiddenRe.test(text), false, `${m.name}.runelle contains forbidden word`);
        assert.equal(homePathRe.test(text), false, `${m.name}.runelle contains home path`);
        assert.equal(r4Re.test(text), false, `${m.name}.runelle contains legacy stage-4 runtime reference`);

        const objPath = path.join(tmp, `${m.name}.o`);
        const rmiPath = path.join(tmp, `${m.name}.rmi`);
        mustRunRc6(rc6, [srcPath, '--lib', '--emit-rmi', rmiPath, '-o', objPath]);

        const rmiText = fs.readFileSync(rmiPath, 'utf8');
        assert.match(rmiText, /^RMI1$/m);
        assert.match(rmiText, /^HASH [0-9a-f]{16}$/m);
        assert.match(rmiText, new RegExp(`^MODULE ${m.modName}$`, 'm'));
        for (const fn of m.fns) {
          assert.match(rmiText, new RegExp(`^FN ${fn} `, 'm'), `${m.name}.rmi missing FN ${fn}`);
        }

        const winObj = path.join(tmp, `${m.name}.win64.obj`);
        const armElf = path.join(tmp, `${m.name}.arm64.elf.o`);
        const armMacho = path.join(tmp, `${m.name}.arm64.macho.o`);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-elf', '-o', armElf]);
        mustRunRc6(rc6, [srcPath, '--lib', '--target', 'arm64-macho', '-o', armMacho]);

        const eText = extractTextSection('arm64-elf', fs.readFileSync(armElf));
        const mText = extractTextSection('arm64-macho', fs.readFileSync(armMacho));
        assert.ok(eText.length > 0, `${m.name} empty arm64 .text`);
        assert.ok(eText.equals(mText), `${m.name} arm64-elf vs arm64-macho .text mismatch (${eText.length}B vs ${mText.length}B)`);

        built[m.name] = { objPath, rmiPath, armTextBytes: eText.length };
      }
    });

    await t.test('2. s6_jsonpath: nested dot/index JSONPath lookup & AI agent structured-output schema validator', () => {
      const payload = JSON.stringify({
        tool: 'search_docs',
        args: {
          query: 'Runelle "2.0"\nStage-6',
          filters: [
            { field: 'lang', values: ['en', 'jp'] },
            { field: 'tier', values: [10, 20, -42] },
          ],
        },
        meta: {
          'x-trace.id': 'tr-9981',
          retry: true,
          limit: 50,
          err: null,
          ratio: 0.75,
        },
      });
      const escPayload = payload.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn jp_str_c(doc: str, p: str) -> String {
  let out: String = jsonpath_get_str(doc, p)
  r6_free(p)
  return out
}

fn jp_i64_c(doc: str, p: str, d: i64) -> i64 {
  let out: i64 = jsonpath_get_i64(doc, p, d)
  r6_free(p)
  return out
}

fn jp_ty_c(doc: str, p: str) -> i64 {
  let out: i64 = jsonpath_type(doc, p)
  r6_free(p)
  return out
}

fn main() -> i64 {
  let doc: str = "${escPayload}"

  let tool: String = jp_str_c(doc, "$.tool")
  let q: String = jp_str_c(doc, "$.args.query")
  let f0: String = jp_str_c(doc, "$.args.filters[0].field")
  let f0v1: String = jp_str_c(doc, "$.args.filters[0].values[1]")
  let tid: String = jp_str_c(doc, "$.meta[\\"x-trace.id\\"]")
  let bare_tool: String = jp_str_c(doc, "tool")
  let exp_q: str = "Runelle \\"2.0\\"\\nStage-6"
  geis u64(q) != 0u64 && r6_str_eq(q, exp_q) == 1i64
  geis u64(bare_tool) != 0u64 && r6_str_eq(bare_tool, tool) == 1i64

  r6_print_str(tool)
  r6_print_str(f0)
  r6_print_str(f0v1)
  r6_print_str(tid)
  r6_print_i64(jp_i64_c(doc, "$.args.filters[1].values[2]", 0i64))
  r6_print_i64(jp_i64_c(doc, "$.meta.limit", 0i64))
  r6_print_i64(jp_i64_c(doc, "$.meta.ratio", -99i64))

  let p_retry: str = "$.meta.retry"
  let p_fil: str = "$.args.filters"
  let p_miss: str = "$.args.filters[9]"
  r6_print_i64(jsonpath_get_bool(doc, p_retry, -1i64))
  r6_print_i64(jsonpath_array_len(doc, p_fil))
  r6_print_i64(jsonpath_exists(doc, p_miss))

  // Type tags: NULL=1, BOOL=2, NUMBER=3, STRING=4, ARRAY=5, OBJECT=6, MISSING=0
  r6_print_i64(jp_ty_c(doc, "$.meta.err"))
  r6_print_i64(jp_ty_c(doc, "$.meta.retry"))
  r6_print_i64(jp_ty_c(doc, "$.meta.limit"))
  r6_print_i64(jp_ty_c(doc, "$.tool"))
  r6_print_i64(jp_ty_c(doc, "$.args.filters"))
  r6_print_i64(jp_ty_c(doc, "$"))
  r6_print_i64(jp_ty_c(doc, "$.nope"))

  // Structured output schema validation (programmatic + declarative spec)
  let sc: Handle = jschema_new()
  let r1: str = "$.tool"
  let r2: str = "$.args.filters"
  let r3: str = "$.meta.limit"
  let r4: str = "$.meta.optional_tag"
  jschema_require(sc, r1, 4i64)
  jschema_require(sc, r2, 5i64)
  jschema_require(sc, r3, 3i64)
  jschema_optional(sc, r4, 4i64)
  r6_print_i64(jschema_check(sc, doc))
  r6_print_i64(jschema_validate(sc, doc))

  // Wrong type at rule #3 ($.meta.limit is string instead of number)
  let bad_ty: str = "{\\"tool\\":\\"x\\",\\"args\\":{\\"filters\\":[]},\\"meta\\":{\\"limit\\":\\"fifty\\"}}"
  r6_print_i64(jschema_check(sc, bad_ty))

  // Optional key present with wrong type (rule #4)
  let bad_opt: str = "{\\"tool\\":\\"x\\",\\"args\\":{\\"filters\\":[]},\\"meta\\":{\\"limit\\":5,\\"optional_tag\\":123}}"
  r6_print_i64(jschema_check(sc, bad_opt))

  // Malformed JSON -> -1
  let bad_json: str = "{\\"tool\\": "
  r6_print_i64(jschema_check(sc, bad_json))

  // One-shot declarative spec
  let spec_ok: str = "$.tool:str;$.args:obj;$.args.filters[0].field:str;$.meta.retry:bool;$.meta.absent?:num"
  let spec_bad: str = "$.tool:num"
  r6_print_i64(json_check_spec(doc, spec_ok))
  r6_print_i64(json_check_spec(doc, spec_bad))

  r6_free(spec_ok) r6_free(spec_bad) r6_free(bad_ty) r6_free(bad_opt) r6_free(bad_json)
  r6_free(r1) r6_free(r2) r6_free(r3) r6_free(r4)
  jschema_free(sc)
  r6_free(p_retry) r6_free(p_fil) r6_free(p_miss)
  r6_free(tool) r6_free(q) r6_free(exp_q) r6_free(f0) r6_free(f0v1) r6_free(tid) r6_free(bare_tool)
  r6_free(doc)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_jsonpath', src, [built.jsonpath.objPath], [built.jsonpath.rmiPath]);
      assert.equal(res.status, 0, `test_jsonpath failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        'search_docs',
        'lang',
        'jp',
        'tr-9981',
        '-42',
        '50',
        '-99',
        '1',
        '2',
        '0',
        '1',
        '2',
        '3',
        '4',
        '5',
        '6',
        '0',
        '0',
        '1',
        '3',
        '4',
        '-1',
        '1',
        '0',
        '0',
      ]);
    });

    await t.test('3. s6_mime: MIME extension/path lookup, Content-Type params & RFC 7578 multipart/form-data parser', () => {
      const mpBody = [
        '--RunelleBoundary77',
        'Content-Disposition: form-data; name="title"',
        '',
        'Runelle 2.0',
        '--RunelleBoundary77',
        'Content-Disposition: form-data; name="meta"',
        'Content-Type: application/json; charset=utf-8',
        '',
        '{"ok":true}',
        '--RunelleBoundary77',
        'Content-Disposition: form-data; name="upload"; filename="hello \\"world\\".bin"',
        'Content-Type: application/octet-stream',
        '',
        'LINE1\r\nLINE2',
        '--RunelleBoundary77--',
        '',
      ].join('\r\n');
      const escMp = mpBody.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n');

      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_str_eq(a: str, b: str) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn print_consume(s: String) -> i64 {
  r6_print_str(s)
  r6_free(s)
  return 0i64
}

fn mime_ext_c(e: str) -> String {
  let out: String = mime_from_ext(e)
  r6_free(e)
  return out
}

fn mime_path_c(p: str) -> String {
  let out: String = mime_from_path(p)
  r6_free(p)
  return out
}

fn main() -> i64 {
  print_consume(mime_ext_c(".JSON"))
  print_consume(mime_ext_c("wasm"))
  print_consume(mime_ext_c(".runelle"))
  print_consume(mime_path_c("/srv/assets/logo.SVG"))
  print_consume(mime_path_c("/dir.v2/Makefile"))

  let ct1: str = "  Multipart/Form-Data ; BOUNDARY=RunelleBoundary77 ; charset=\\"UTF-8\\" "
  let ct2: str = "image/png"
  print_consume(ct_essence(ct1))
  let p_b: str = "boundary"
  let p_c: str = "charset"
  let p_m: str = "missing"
  let bval: String = ct_param(ct1, p_b)
  print_consume(ct_param(ct1, p_c))
  r6_print_u64(u64(ct_param(ct1, p_m)))
  r6_print_i64(mime_is_text(ct1))
  r6_print_i64(mime_is_text(ct2))
  let ct3: str = "application/json; charset=utf-8"
  r6_print_i64(mime_is_text(ct3))
  r6_free(ct1) r6_free(ct2) r6_free(ct3) r6_free(p_b) r6_free(p_c) r6_free(p_m)

  // Parse 3-part multipart/form-data payload
  let raw_mp: str = "${escMp}"
  let mp: Handle = multipart_parse(raw_mp, bval)
  geis u64(mp) != 0u64
  r6_print_i64(multipart_count(mp))

  let k_meta: str = "meta"
  let k_up: str = "upload"
  let k_none: str = "absent"
  r6_print_i64(multipart_find_by_name(mp, k_meta))
  r6_print_i64(multipart_find_by_name(mp, k_up))
  r6_print_i64(multipart_find_by_name(mp, k_none))

  print_consume(multipart_part_name(mp, 0i64))
  print_consume(multipart_part_body(mp, 0i64))
  print_consume(multipart_part_content_type(mp, 1i64))
  print_consume(multipart_part_body(mp, 1i64))
  print_consume(multipart_part_filename(mp, 2i64))
  let bin_body: Handle = multipart_part_body(mp, 2i64)
  let exp_bin: str = "LINE1\\r\\nLINE2"
  geis r6_str_eq(bin_body, exp_bin) == 1i64
  r6_free(bin_body) r6_free(exp_bin)

  // Unclosed multipart rejected -> Handle(0u64)
  let bad_mp: str = "--RunelleBoundary77\\r\\nContent-Disposition: form-data; name=\\"a\\"\\r\\n\\r\\nhi"
  r6_print_u64(u64(multipart_parse(bad_mp, bval)))
  r6_free(bad_mp)

  multipart_free(mp)
  r6_free(k_meta) r6_free(k_up) r6_free(k_none) r6_free(raw_mp) r6_free(bval)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_mime', src, [built.mime.objPath], [built.mime.rmiPath]);
      assert.equal(res.status, 0, `test_mime failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        'application/json',
        'application/wasm',
        'text/plain; charset=utf-8',
        'image/svg+xml',
        'application/octet-stream',
        'multipart/form-data',
        'UTF-8',
        '0',
        '0',
        '0',
        '1',
        '3',
        '1',
        '2',
        '-1',
        'title',
        'Runelle 2.0',
        'application/json; charset=utf-8',
        '{"ok":true}',
        'hello "world".bin',
        '0',
        '0',
      ]);
    });

    await t.test('4. s6_cron: 5-field POSIX cron parsing, DOM/DOW OR rule, leap-century jumping & invalid rejection', () => {
      // Exact UTC reference timestamps via Date.UTC
      const fri1745 = Math.trunc(Date.UTC(2027, 0, 1, 17, 45, 0) / 1000);   // Fri 2027-01-01 17:45 UTC
      const mon0900 = Math.trunc(Date.UTC(2027, 0, 4, 9, 0, 0) / 1000);     // Mon 2027-01-04 09:00 UTC
      const mon0915 = Math.trunc(Date.UTC(2027, 0, 4, 9, 15, 0) / 1000);    // Mon 2027-01-04 09:15 UTC
      const sun0830 = Math.trunc(Date.UTC(2027, 0, 3, 8, 30, 0) / 1000);    // Sun 2027-01-03 08:30 UTC
      const fri15th = Math.trunc(Date.UTC(2027, 0, 15, 0, 0, 0) / 1000);    // Fri 2027-01-15 00:00 UTC
      const mon4th = Math.trunc(Date.UTC(2027, 0, 4, 0, 0, 0) / 1000);      // Mon 2027-01-04 00:00 UTC
      const tue5th = Math.trunc(Date.UTC(2027, 0, 5, 0, 0, 0) / 1000);      // Tue 2027-01-05 00:00 UTC
      const mar2096 = Math.trunc(Date.UTC(2096, 2, 1, 0, 0, 0) / 1000);     // 2096-03-01 00:00 UTC
      const feb2104 = Math.trunc(Date.UTC(2104, 1, 29, 0, 0, 0) / 1000);    // 2104-02-29 00:00 UTC (skips non-leap 2100!)
      const jan2027NextDay = Math.trunc(Date.UTC(2027, 0, 2, 0, 0, 0) / 1000);

      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_vheap_live_handles() -> u64

fn parse_c(s: str) -> Handle {
  let c: Handle = cron_parse(s)
  r6_free(s)
  return c
}

fn main() -> i64 {
  // 1. Weekday business hours every 15m: skips weekend Fri 17:45 -> Mon 09:00 -> Mon 09:15
  let c_biz: Handle = parse_c("*/15 9-17 * * 1-5")
  geis u64(c_biz) != 0u64
  r6_print_i64(cron_matches(c_biz, ${fri1745}i64))
  r6_print_i64(cron_matches(c_biz, ${sun0830}i64))
  let n1: i64 = cron_next_epoch(c_biz, ${fri1745}i64)
  let n2: i64 = cron_next_epoch(c_biz, n1)
  r6_print_i64(n1)
  r6_print_i64(n2)
  cron_free(c_biz)

  // 2. DOW 7 == Sunday (5-7 covers Fri, Sat, Sun)
  let c_wknd: Handle = parse_c("30 8 * * 5-7")
  geis u64(c_wknd) != 0u64
  r6_print_i64(cron_matches(c_wknd, ${sun0830}i64))
  cron_free(c_wknd)

  // 3. POSIX DOM/DOW OR semantics: 15th of month OR Monday
  let c_or: Handle = parse_c("0 0 15 * 1")
  geis u64(c_or) != 0u64
  r6_print_i64(cron_matches(c_or, ${mon4th}i64))
  r6_print_i64(cron_matches(c_or, ${fri15th}i64))
  r6_print_i64(cron_matches(c_or, ${tue5th}i64))
  cron_free(c_or)

  // 4. Leap-century jump: Feb 29 after 2096-03-01 skips non-leap 2100 -> 2104-02-29
  let c_leap: Handle = parse_c("0 0 29 2 *")
  geis u64(c_leap) != 0u64
  r6_print_i64(cron_next_epoch(c_leap, ${mar2096}i64))
  cron_free(c_leap)

  // 5. @daily preset
  let c_daily: Handle = parse_c("@daily")
  geis u64(c_daily) != 0u64
  r6_print_i64(cron_next_epoch(c_daily, ${fri1745}i64))
  cron_free(c_daily)

  // 6. Impossible date Feb 31 -> -1
  let c_imp: Handle = parse_c("0 0 31 2 *")
  geis u64(c_imp) != 0u64
  r6_print_i64(cron_next_epoch(c_imp, ${fri1745}i64))
  cron_free(c_imp)

  // 7. Malformed expressions rejected -> Handle(0u64)
  r6_print_u64(u64(parse_c("")))
  r6_print_u64(u64(parse_c("* * *")))
  r6_print_u64(u64(parse_c("60 * * * *")))
  r6_print_u64(u64(parse_c("*/0 * * * *")))
  r6_print_u64(u64(parse_c("5-2 * * * *")))
  r6_print_u64(u64(parse_c("@bogus")))

  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res } = compileAndRun(rc6, rt6Obj, tmp, 'test_cron', src, [built.cron.objPath], [built.cron.rmiPath]);
      assert.equal(res.status, 0, `test_cron failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), [
        '1',
        '0',
        String(mon0900),
        String(mon0915),
        '1',
        '1',
        '1',
        '0',
        String(feb2104),
        String(jan2027NextDay),
        '-1',
        '0',
        '0',
        '0',
        '0',
        '0',
        '0',
        '0',
      ]);
    });

    await t.test('5. Combined 3-module native link (multipart webhook -> JSONPath schema -> Cron schedule), libc.so.6-only & GNU_STACK RW', () => {
      const startEp = Math.trunc(Date.UTC(2027, 0, 1, 9, 17, 0) / 1000);
      const nextEp = Math.trunc(Date.UTC(2027, 0, 1, 9, 30, 0) / 1000);
      const hookBody = [
        '--AgentHook42',
        'Content-Disposition: form-data; name="job"',
        'Content-Type: application/json',
        '',
        '{"agent":"scheduler","schedule":"0,30 * * * *","targets":["runelle","ci"]}',
        '--AgentHook42--',
        '',
      ].join('\r\n');
      const escHook = hookBody.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n');

      const src = `program
extern fn r6_free(h: Handle) -> i64
extern fn r6_print_i64(v: i64) -> i64
extern fn r6_print_u64(v: u64) -> i64
extern fn r6_print_str(s: str) -> i64
extern fn r6_vheap_live_handles() -> u64

fn main() -> i64 {
  let hdr: str = "multipart/form-data; boundary=AgentHook42"
  let pb: str = "boundary"
  let bnd: String = ct_param(hdr, pb)
  r6_free(hdr) r6_free(pb)

  let body: str = "${escHook}"
  let mp: Handle = multipart_parse(body, bnd)
  r6_free(body) r6_free(bnd)
  geis u64(mp) != 0u64

  let k_job: str = "job"
  let idx: i64 = multipart_find_by_name(mp, k_job)
  r6_free(k_job)
  geis idx == 0i64

  let job_ct: String = multipart_part_content_type(mp, idx)
  geis mime_is_text(job_ct) == 1i64
  r6_free(job_ct)

  let job_json: Handle = multipart_part_body(mp, idx)
  let spec: str = "$.agent:str;$.schedule:str;$.targets:arr;$.targets[0]:str"
  geis json_check_spec(job_json, spec) == 1i64
  r6_free(spec)

  let p_sch: str = "$.schedule"
  let p_tgt: str = "$.targets[0]"
  let expr_s: String = jsonpath_get_str(job_json, p_sch)
  let first_tgt: String = jsonpath_get_str(job_json, p_tgt)
  r6_free(p_sch) r6_free(p_tgt)

  let cr: Handle = cron_parse(expr_s)
  geis u64(cr) != 0u64
  let next_run: i64 = cron_next_epoch(cr, ${startEp}i64)
  r6_print_str(first_tgt)
  r6_print_i64(next_run)

  cron_free(cr)
  r6_free(expr_s) r6_free(first_tgt) r6_free(job_json)
  multipart_free(mp)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const allObjs = MODULES.map((m) => built[m.name].objPath);
      const allRmis = MODULES.map((m) => built[m.name].rmiPath);
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_combined', src, allObjs, allRmis);
      assert.equal(res.status, 0, `test_combined failed (${res.status}): ${res.stderr}`);
      assert.deepEqual(res.stdout.trim().split('\n'), ['runelle', String(nextEp), '0']);

      const dyn = execFileSync('readelf', ['-d', exePath], { env: CLEAN_ENV, encoding: 'utf8' });
      const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map((m) => m[1]);
      assert.deepEqual(needed, ['libc.so.6'], `expected libc.so.6 only, got ${JSON.stringify(needed)}`);

      const phdrs = execFileSync('readelf', ['-lW', exePath], { env: CLEAN_ENV, encoding: 'utf8' });
      const stackLine = phdrs.split('\n').find((l) => l.includes('GNU_STACK'));
      assert.ok(stackLine && /\bRW\b/.test(stackLine) && !/\bRWE\b/.test(stackLine), `unexpected GNU_STACK: ${stackLine}`);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
