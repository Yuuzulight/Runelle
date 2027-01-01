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
const MIGRATION_DOC = path.join(REPO_ROOT, 'docs', 'MIGRATION_2.0.md');

const SKIP = process.platform !== 'linux' || process.arch !== 'x64';
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };

const SHARED_RC6 = '/tmp/rc6_shared/rc6_3';
const SHARED_RT6_OBJ = '/tmp/rc6_shared/runtime-stage6-vheap.o';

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
  assert.doesNotMatch(nmOut, legacySymRe, `${exePath} must not reference legacy stage4 symbols`);
}

test('Runelle Stage-6 Signature Spell Grimoire Stdlib & Migration 2.0 Guide', { skip: SKIP, timeout: 240000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s6-grimoire-'));
  try {
    const { rc6, rt6Obj } = acquireCompiler(tmp);
    const grimSrcPath = path.join(STDLIB6_DIR, 'grimoire.runelle');
    const grimObj = path.join(tmp, 'grimoire.o');
    const grimRmi = path.join(tmp, 'grimoire.rmi');

    await t.test('1. Pure Spell grimoire.runelle: 4-target compile, bit-identical ARM64 .text, RMI1 services/enums & zero vtables', () => {
      const src = fs.readFileSync(grimSrcPath, 'utf8');
      const legacyRe = new RegExp('\\br' + '4_');
      const homeRe = new RegExp('/home/' + 'antigravity');
      const forbiddenRe = new RegExp('bloo' + 'd', 'i');
      assert.doesNotMatch(src, legacyRe);
      assert.doesNotMatch(src, homeRe);
      assert.doesNotMatch(src, forbiddenRe);
      // Verify genuine pure Spell syntax markers
      for (const kw of ['domain s6_grimoire', 'rune ', 'grant element Omen', 'grant form SpellSeal', 'grant foundation ManaBudget', 'grant foundation AuditCircle', 'channel AuditCircle', 'anchor ', 'ward ', 'grant ManaSource for ']) {
        assert.ok(src.includes(kw), `grimoire.runelle missing Spell syntax: ${kw}`);
      }

      const winObj = path.join(tmp, 'grimoire.win64.obj');
      const a64Elf = path.join(tmp, 'grimoire.arm64.o');
      const a64Macho = path.join(tmp, 'grimoire.macho.o');
      mustRunRc6(rc6, [grimSrcPath, '--lib', '--emit-rmi', grimRmi, '-o', grimObj]);
      mustRunRc6(rc6, [grimSrcPath, '--lib', '--target', 'win64-coff', '-o', winObj]);
      mustRunRc6(rc6, [grimSrcPath, '--lib', '--target', 'arm64-elf', '-o', a64Elf]);
      mustRunRc6(rc6, [grimSrcPath, '--lib', '--target', 'arm64-macho', '-o', a64Macho]);

      const rmiTxt = fs.readFileSync(grimRmi, 'utf8');
      assert.match(rmiTxt, /^RMI1$/m);
      assert.match(rmiTxt, /^MODULE s6_grimoire$/m);
      assert.match(rmiTxt, /^ENUM Omen 3 Blessing:0:i64 Curse:1:i64 Sealed:2:i64$/m);
      assert.match(rmiTxt, /^SERVICE ManaBudget 2 /m);
      assert.match(rmiTxt, /^SERVICE AuditCircle 1 /m);
      assert.match(rmiTxt, /^STRUCT SpellSeal 4 /m);
      assert.match(rmiTxt, /^STRUCT ManaPool 4 /m);

      const coff = fs.readFileSync(winObj);
      assert.equal(coff.readUInt16LE(0), 0x8664);

      const eText = extractTextSection('arm64-elf', fs.readFileSync(a64Elf));
      const mText = extractTextSection('arm64-macho', fs.readFileSync(a64Macho));
      assert.ok(eText.length > 0);
      assert.ok(eText.equals(mText), `arm64-elf vs arm64-macho .text mismatch (${eText.length}B vs ${mText.length}B)`);

      // Zero vtable indirect calls in monomorphized ManaSource specializations
      const disAll = execFileSync('objdump', ['-d', grimObj], { encoding: 'utf8', env: CLEAN_ENV });
      const odMatch = disAll.match(/<grimoire_measure_od>:\n([\s\S]*?)(?:\n\n|\n[0-9a-f]+ <|$)/);
      assert.ok(odMatch, 'missing <grimoire_measure_od> disassembly block');
      assert.doesNotMatch(odMatch[1], /call\s+\*/, 'grimoire_measure_od must use static dispatch');
      assert.match(odMatch[1], /\bcall\s+[0-9a-f]+/, 'grimoire_measure_od must emit direct static call');
      t.diagnostic(`s6_grimoire arm64.text=${eText.length}B (ELF === Mach-O)`);
    });

    await t.test('2. Spell consumer vs Standard consumer bit-identical .o parity', () => {
      const spellApp = `spell
access s6_grimoire

art run_ritual(pool: Handle, circle: Handle, payload: Handle) -> Omen {
  channel ManaBudget {
    spend: grimoire_budget_abundant_spend,
    remaining: grimoire_budget_abundant_rem
  } {
    channel AuditCircle { trace: grimoire_audit_mix } {
      bind digest: i64 = grimoire_invoke_ritual(pool, circle, payload, 1i64, 25i64)?
      ward digest >= 0i64
      return Omen::Blessing(digest)
    }
  }
  return Omen::Curse(403i64)
}

art main() -> i64 {
  return 0i64
}
`;
      const stdApp = `program
import s6_grimoire

fn run_ritual(pool: Handle, circle: Handle, payload: Handle) -> Omen {
  provide ManaBudget {
    spend: grimoire_budget_abundant_spend,
    remaining: grimoire_budget_abundant_rem
  } {
    provide AuditCircle { trace: grimoire_audit_mix } {
      let digest: i64 = grimoire_invoke_ritual(pool, circle, payload, 1i64, 25i64)?
      geis digest >= 0i64
      return Omen::Blessing(digest)
    }
  }
  return Omen::Curse(403i64)
}

fn main() -> i64 {
  return 0i64
}
`;
      const spPath = path.join(tmp, 'parity_spell.runelle');
      const stPath = path.join(tmp, 'parity_std.runelle');
      const spObj = path.join(tmp, 'parity_spell.o');
      const stObj = path.join(tmp, 'parity_std.o');
      fs.writeFileSync(spPath, spellApp, 'utf8');
      fs.writeFileSync(stPath, stdApp, 'utf8');
      mustRunRc6(rc6, [spPath, '--import-rmi', grimRmi, '-o', spObj]);
      mustRunRc6(rc6, [stPath, '--import-rmi', grimRmi, '-o', stObj]);
      assert.equal(Buffer.compare(fs.readFileSync(spObj), fs.readFileSync(stObj)), 0, 'Spell vs Standard consumer .o must be bit-identical');
    });

    await t.test('3. Full Grimoire runtime suite: ManaBudget, AuditCircle, Omen ?, ward guards, ManaSource & 0 leaks', () => {
      const appSrc = `spell
access s6_grimoire

extern art r6_alloc(bytes: u64) -> Handle
extern art r6_free(h: Handle) -> i64
extern art r6_print_i64(v: i64) -> i64
extern art r6_print_u64(v: u64) -> i64
extern art r6_vheap_live_handles() -> u64
extern art r6_vheap_alloc_count() -> u64

art omen_tag(o: Omen) -> i64 {
  return match o {
    Omen::Blessing(_v) => 0i64,
    Omen::Curse(_c) => 1i64,
    Omen::Sealed(_s) => 2i64,
  }
}

art omen_val(o: Omen) -> i64 {
  return match o {
    Omen::Blessing(v) => v,
    Omen::Curse(c) => c,
    Omen::Sealed(s) => s,
  }
}

art main() -> i64 {
  // 1. ManaSource zero-vtable static dispatch
  ward grimoire_measure_od(7i64, 6i64) == 42i64
  ward grimoire_measure_leyline(10i64, 15i64) == 40i64

  // 2. Omen checked helpers & CircleStage exhaustive match
  bind d_ok: Omen = omen_checked_div(84i64, 2i64)
  bind d_err: Omen = omen_checked_div(84i64, 0i64)
  ward omen_tag(d_ok) == 0i64 && omen_val(d_ok) == 42i64
  ward omen_tag(d_err) == 1i64 && omen_val(d_err) == 422i64
  ward omen_tag(omen_checked_range(5i64, 1i64, 10i64)) == 0i64
  ward omen_tag(omen_checked_range(11i64, 1i64, 10i64)) == 1i64
  ward omen_tag(omen_require_handle(Handle(0u64))) == 1i64
  ward omen_tag(omen_sealed(77i64)) == 2i64 && omen_val(omen_sealed(77i64)) == 77i64
  ward grimoire_stage_code(0i64) == 10i64 && grimoire_stage_code(2i64) == 30i64 && grimoire_stage_code(9i64) == 99i64

  // 3. Passing ward guards & anchored FNV-1a 64-bit checksum ("abc" = 16654208048778073931)
  ward ward_positive(9i64) == 9i64
  ward ward_in_range(5i64, 1i64, 10i64) == 5i64
  bind payload: str = "abc"
  ward ward_handle_min_bytes(payload, 3u64) == 3u64
  bind h_abc: u64 = ward_anchor_fnv64(payload, 3u64)
  r6_print_u64(h_abc)

  // 4. Stateful ManaPool & AuditCircle + lexical ManaBudget & AuditCircle + '?' LIFO unwind
  bind pool: Handle = grimoire_pool_new(50i64)
  bind circle: Handle = grimoire_circle_new(4u64)
  bind alloc0: u64 = r6_vheap_alloc_count()

  channel AuditCircle { trace: grimoire_audit_silent } {
    channel ManaBudget {
      spend: grimoire_budget_abundant_spend,
      remaining: grimoire_budget_abundant_rem
    } {
      // Happy ritual step (cost 20 <= 50 pool and <= 1000 budget)
      bind r1: Omen = grimoire_invoke_ritual(pool, circle, payload, 101i64, 20i64)
      ward omen_tag(r1) == 0i64 && omen_val(r1) >= 0i64
      ward grimoire_circle_count(circle) == 1i64
      ward grimoire_circle_last_event(circle) == 101i64

      // Pool-depletion curse (cost 40 > remaining 30): '?' unwinds nested channel & anchor!
      bind r2: Omen = grimoire_invoke_ritual(pool, circle, payload, 102i64, 40i64)
      ward omen_tag(r2) == 1i64 && omen_val(r2) == 429i64
      // Verify outer AuditCircle was LIFO-restored to grimoire_audit_silent!
      ward AuditCircle::trace(3i64, 4i64) == 7i64

      // Nested strict ManaBudget channel rejects cost 10 (> 5) via '?' unwind
      channel ManaBudget {
        spend: grimoire_budget_strict_spend,
        remaining: grimoire_budget_strict_rem
      } {
        bind r3: Omen = grimoire_invoke_ritual(pool, circle, payload, 103i64, 10i64)
        ward omen_tag(r3) == 1i64 && omen_val(r3) == 429i64
        ward ManaBudget::remaining() == 5i64
      }
      // Outer abundant budget restored
      ward ManaBudget::remaining() == 1000i64

      // Budgeted multi-step ritual
      bind st_ok: Omen = grimoire_step_ritual(4i64, 10i64, 0i64)
      ward omen_tag(st_ok) == 0i64 && omen_val(st_ok) > 0i64
    }

    // Exhausted budget rejects immediately
    channel ManaBudget {
      spend: grimoire_budget_exhausted_spend,
      remaining: grimoire_budget_exhausted_rem
    } {
      bind st_no: Omen = grimoire_step_ritual(2i64, 1i64, 0i64)
      ward omen_tag(st_no) == 1i64 && omen_val(st_no) == 429i64
    }
  }
  // Zero heap allocations across all lexical channel dispatches and anchored rituals!
  ward r6_vheap_alloc_count() == alloc0

  // Verify ring wraparound & 4-field sret snapshots
  grimoire_circle_record(circle, 201i64, 1i64)
  grimoire_circle_record(circle, 202i64, 2i64)
  grimoire_circle_record(circle, 203i64, 3i64)
  grimoire_circle_record(circle, 204i64, 4i64)
  ward grimoire_circle_count(circle) == 5i64
  ward grimoire_circle_last_event(circle) == 204i64

  bind snap: ManaPool = grimoire_pool_snapshot(pool)
  ward snap.remaining == 30i64 && snap.spent == 20i64 && snap.cap == 50i64 && snap.steps == 1i64

  bind seal: SpellSeal = grimoire_seal_summary(pool, circle, 9001i64)
  ward seal.ok == 1i64 && seal.value == 9001i64 && seal.mana_spent == 20i64 && seal.trace_hash != 0u64

  // Verify payload was cleanly unanchored after '?' early returns so r6_free succeeds!
  r6_free(payload)
  grimoire_pool_free(pool)
  grimoire_circle_free(circle)
  r6_print_u64(r6_vheap_live_handles())
  return 0i64
}
`;
      const { res, exePath } = compileAndRun(rc6, rt6Obj, tmp, 'test_grimoire', appSrc, [grimObj], [grimRmi]);
      assert.equal(res.status, 0, `test_grimoire failed (${res.status}): ${res.stderr}`);
      assertCleanElfExe(exePath);
      assert.deepEqual(res.stdout.trimEnd().split('\n'), [
        BigInt('0xe71fa2190541574b').toString(), // exact FNV-1a 64-bit of "abc"
        '0',                                     // zero vheap leaks
      ]);
    });

    await t.test('4. Deterministic exit 2 traps on ward breaches & unchanneled foundation calls', () => {
      const trapWard = `spell
access s6_grimoire
art main() -> i64 { return ward_positive(0i64) }
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'trap_ward_pos', trapWard, [grimObj], [grimRmi]).res.status, 2);

      const trapRange = `spell
access s6_grimoire
art main() -> i64 { return ward_in_range(99i64, 1i64, 10i64) }
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'trap_ward_rng', trapRange, [grimObj], [grimRmi]).res.status, 2);

      const trapUnchanneled = `spell
access s6_grimoire
art main() -> i64 { return ManaBudget::remaining() }
`;
      assert.equal(compileAndRun(rc6, rt6Obj, tmp, 'trap_no_chan', trapUnchanneled, [grimObj], [grimRmi]).res.status, 2);
    });

    await t.test('5. docs/MIGRATION_2.0.md completeness & confidentiality checks', () => {
      const doc = fs.readFileSync(MIGRATION_DOC, 'utf8');
      const homeRe = new RegExp('/home/' + 'antigravity');
      const forbiddenRe = new RegExp('bloo' + 'd', 'i');
      assert.doesNotMatch(doc, homeRe, 'MIGRATION_2.0.md must have zero hardcoded home paths');
      assert.doesNotMatch(doc, forbiddenRe, 'MIGRATION_2.0.md must have zero forbidden words');
      for (const section of [
        'Runelle 2.0',
        'migrate-v2.js',
        '--emit-rmi',
        '--import-rmi',
        'runtime-stage6-vheap.c',
        'r6_alloc',
        'r6_vheap_live_handles',
        'grimoire.runelle',
        'foundation',
        'channel',
        'anchor',
        'ward',
        'arm64-macho',
      ]) {
        assert.ok(doc.includes(section), `MIGRATION_2.0.md missing required topic: ${section}`);
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
