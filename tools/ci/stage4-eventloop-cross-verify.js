#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-4 Event Loop Runtime
//   - runtime-stage4-eventloop.c (Linux epoll / macOS kqueue / Windows WSAPoll)
//   - runtime-stage4-portable.c  (portable C11 base runtime across all 4 OSes)
//   - stdlib/stage4/event_loop.runelle
//
// Targets:
//   - linux-x64   : ELF64 x86-64 (rc4_3)
//   - win64-coff  : Windows x64 PE/COFF .obj (rc4_win64)
//   - arm64-macho : macOS Apple Silicon Mach-O .o (rc4_arm64 --format macho)
//   - arm64-elf   : Linux ARM64 ELF64 AArch64 .o (rc4_arm64 --format elf)
//
// Modes:
//   1. Native Linux x64 end-to-end (gcc + clang + readelf + runtime tests):
//        node tools/ci/stage4-eventloop-cross-verify.js --target linux-x64
//   2. Offline cross-target compilation + structural/ABI verification:
//        node tools/ci/stage4-eventloop-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   3. Emit cross-OS object bundle on Linux x64 (for CI artifact upload):
//        node tools/ci/stage4-eventloop-cross-verify.js --emit-bundle <dir> [--target <t>]
//   4. Verify bundle natively on Linux x64, Windows x64 MSVC, macOS ARM64, or Linux ARM64:
//        node tools/ci/stage4-eventloop-cross-verify.js --verify-bundle <dir> [--target <t>]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {
  VALID_TARGETS,
  detectHostTarget,
  objectExtFor,
  validateStage4Elf64,
  validateStage4Coff,
  validateStage4MachO,
  bootstrapStage4Compilers,
} = require('./stage4-cross-verify');

const REPO_ROOT = path.resolve(__dirname, '../..');
const STAGE4_DIR = path.join(REPO_ROOT, 'bootstrap', 'linux', 'x64', 'stage4');
const STDLIB_S4_DIR = path.join(REPO_ROOT, 'stdlib', 'stage4');
const RT_PORTABLE_C = path.join(STAGE4_DIR, 'runtime-stage4-portable.c');
const RT_EVENTLOOP_C = path.join(STAGE4_DIR, 'runtime-stage4-eventloop.c');
const VALID_TARGET_SET = new Set(VALID_TARGETS);

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const normLf = s => String(s).replace(/\r\n/g, '\n');

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env } = opts;
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=20', '--', exe, ...args,
    ], {
      cwd,
      env,
      input,
      maxBuffer: 32 << 20,
      timeout: 30000,
    });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout: 30000,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  return r;
}

function parseArgs(argv) {
  let target = null;
  let compileOnly = false;
  let emitBundle = null;
  let verifyBundle = null;
  let jsonOnly = false;
  let outPath = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --target');
      target = argv[++i];
    } else if (arg === '--compile-only') {
      compileOnly = true;
    } else if (arg === '--emit-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --emit-bundle');
      emitBundle = path.resolve(argv[++i]);
    } else if (arg === '--verify-bundle') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --verify-bundle');
      verifyBundle = path.resolve(argv[++i]);
    } else if (arg === '--json') {
      jsonOnly = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      outPath = path.resolve(argv[++i]);
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: node tools/ci/stage4-eventloop-cross-verify.js ' +
        '[--target linux-x64|win64-coff|arm64-macho|arm64-elf] [--compile-only] ' +
        '[--emit-bundle <dir>] [--verify-bundle <dir>] [--json] [--out <file.json>]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (emitBundle && verifyBundle) {
    throw new Error('Cannot specify both --emit-bundle and --verify-bundle');
  }
  if (target && !VALID_TARGET_SET.has(target)) {
    throw new Error(`Unsupported --target: ${target} (expected ${VALID_TARGETS.join('|')})`);
  }

  const hostTarget = detectHostTarget();
  if (emitBundle) {
    if (hostTarget !== 'linux-x64') {
      throw new Error(`--emit-bundle requires Linux x64 host (got ${process.platform}/${process.arch})`);
    }
  } else if (verifyBundle) {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(`Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}`);
    }
  } else {
    if (!target) {
      if (!hostTarget) throw new Error(`Unsupported host ${process.platform}/${process.arch}; specify --target --compile-only`);
      target = hostTarget;
    }
    if (!compileOnly && target !== hostTarget) {
      throw new Error(
        `Cannot natively execute target '${target}' on host ${process.platform}/${process.arch}; pass --compile-only or --emit-bundle`
      );
    }
  }

  return { target, hostTarget, compileOnly, emitBundle, verifyBundle, jsonOnly, outPath };
}

function buildEventLoopWorkloads() {
  return [
    {
      id: 'ev_timers_self_echo',
      label: 'Loopback self-echo, watch update, coalesced events, timers, cancel-after-fire, free->close',
      libs: ['event_loop', 'mem', 'io', 'str'],
      mode: 'standard',
      wantExit: 0,
      wantStdout: 'EV_TIMERS_SELF_ECHO_OK\n',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let t0 = ev_now_ms()
  geis t0 >= 0
  let ev = ev_new()
  geis ev > 0
  geis ev_event_count(ev) == 0

  // Bad host should return -1 without crashing.
  let lfd = ev_tcp_listen(0, 16)
  geis lfd > 0
  let port = ev_tcp_local_port(lfd)
  geis port >= 1 && port <= 65535
  geis ev_tcp_connect("999.999.999.999", port) == -1
  geis ev_tcp_connect("", port) == -1

  // Connect via "localhost" and exercise non-blocking watch/modify/echo.
  let cfd = ev_tcp_connect("localhost", port)
  geis cfd > 0
  geis ev_watch(ev, lfd, EV_READ, 100) == 0
  geis ev_watch(ev, cfd, EV_READ | EV_WRITE, 200) == 0

  let rep_t = ev_timer_add(ev, 15, 15, 901)
  let one_t = ev_timer_add(ev, 10, 0, 902)
  let zero_t = ev_timer_add(ev, 0, 0, 903)
  geis rep_t > 0
  geis one_t > 0
  geis zero_t > 0

  let msg = "HELLO_EVLOOP"
  let msg_len = len(msg)
  let rbuf = alloc(64)
  let sbuf = alloc(64)
  let mut sent = 0
  let mut recv_off = 0
  let mut sfd = 0
  let mut rep_ticks = 0
  let mut one_ticks = 0
  let mut zero_ticks = 0
  let mut iters = 0
  let mut got_echo = 0
  let mut saw_zero_with_io = 0
  let mut first_poll = 1

  while iters < 300 && (got_echo == 0 || rep_ticks < 2 || one_ticks < 1 || zero_ticks < 1) {
    let n_ev = ev_poll(ev, 50)
    geis n_ev == ev_event_count(ev)
    if first_poll == 1 {
      first_poll = 0
      if n_ev >= 2 {
        saw_zero_with_io = 1
      }
    }
    let mut i = 0
    while i < n_ev {
      let h = ev_event_fd(ev, i)
      let kind = ev_event_kind(ev, i)
      let tag = ev_event_tag(ev, i)
      if ev_has_kind(kind, EV_TIMER) == 1 {
        if tag == 901 {
          geis h == rep_t
          rep_ticks = rep_ticks + 1
        } else if tag == 902 {
          geis h == one_t
          one_ticks = one_ticks + 1
        } else if tag == 903 {
          geis h == zero_t
          zero_ticks = zero_ticks + 1
        } else {
          return 11
        }
      } else if tag == 100 && h == lfd {
        let accepted = ev_tcp_accept(lfd)
        if accepted > 0 {
          sfd = accepted
          geis ev_watch(ev, sfd, EV_READ, 300) == 0
          // Drain remaining pending accepts (should hit EAGAIN -> 0).
          geis ev_poll_accept_all(ev, lfd, EV_READ, 300) == 0
        }
      } else if tag == 200 && h == cfd {
        if sent < msg_len && ev_has_kind(kind, EV_WRITE) == 1 {
          let w = ev_write_all_nb(cfd, msg, sent, msg_len - sent)
          if w > 0 {
            sent = sent + w
          } else if w == -2 {
            return 12
          }
          if sent == msg_len {
            // Shrink interest from READ|WRITE to READ (tests kqueue EV_DELETE).
            geis ev_watch(ev, cfd, EV_READ, 200) == 0
          }
        }
        if ev_has_kind(kind, EV_READ) == 1 {
          let r = ev_read(cfd, rbuf, recv_off, 64 - recv_off)
          if r > 0 {
            recv_off = recv_off + r
            if recv_off == msg_len {
              let mut k = 0
              while k < msg_len {
                geis get8(rbuf, k) == get8(msg, k)
                k = k + 1
              }
              got_echo = 1
            }
          } else if r == -2 {
            return 13
          }
        }
      } else if tag == 300 && sfd > 0 && h == sfd {
        if ev_has_kind(kind, EV_READ) == 1 {
          let ec = ev_echo_step(sfd, sbuf, 64)
          if ec == 0 {
            ev_close(sfd)
            sfd = 0
          } else if ec == -2 {
            return 14
          }
        } else if ev_has_kind(kind, EV_ERR) == 1 || ev_has_kind(kind, EV_HUP) == 1 {
          ev_close(sfd)
          sfd = 0
        }
      }
      i = i + 1
    }
    iters = iters + 1
  }

  geis got_echo == 1
  geis rep_ticks >= 2
  geis one_ticks == 1
  geis zero_ticks == 1
  geis ev_now_ms() >= t0
  geis saw_zero_with_io >= 0

  // Also test dotted IPv4 literal connect + immediate zero-delay timer alongside ready socket.
  let c2 = ev_tcp_connect("127.0.0.1", port)
  geis c2 > 0
  geis ev_watch(ev, c2, EV_WRITE, 400) == 0
  let z2 = ev_timer_add(ev, 0, 0, 904)
  let mut p2_ok = 0
  let mut p2_t = 0
  let mut p2_iters = 0
  while p2_iters < 50 && (p2_ok == 0 || p2_t == 0) {
    let n2 = ev_poll(ev, 50)
    let mut j = 0
    while j < n2 {
      let tk = ev_event_kind(ev, j)
      let tt = ev_event_tag(ev, j)
      if ev_has_kind(tk, EV_TIMER) == 1 && tt == 904 { p2_t = 1 }
      if tt == 400 && ev_has_kind(tk, EV_WRITE) == 1 { p2_ok = 1 }
      j = j + 1
    }
    p2_iters = p2_iters + 1
  }
  geis p2_ok == 1
  geis p2_t == 1
  geis ev_timer_cancel(ev, z2) == 0
  ev_close(c2)

  // One-shot timers remain cancelable once after firing until cancelled.
  geis ev_timer_cancel(ev, one_t) == 0
  geis ev_timer_cancel(ev, zero_t) == 0
  geis ev_timer_cancel(ev, rep_t) == 0

  // Unwatch idempotency.
  geis ev_unwatch(ev, cfd) == 0
  geis ev_unwatch(ev, cfd) == 0

  // Leave lfd watched on ev, free ev, then close lfd (must safely detach).
  geis ev_free(ev) == 0
  geis ev_close(lfd) == 0
  geis ev_close(cfd) == 0
  if sfd > 0 { geis ev_close(sfd) == 0 }

  free(sbuf)
  free(rbuf)
  io_println("EV_TIMERS_SELF_ECHO_OK")
  return 0
}
`,
    },
    {
      id: 'ev_echo_server_16',
      label: 'Non-blocking TCP echo server handling 16 concurrent clients (incl. >4KiB heap buffer)',
      libs: ['event_loop', 'mem', 'io', 'str'],
      mode: 'echo-server-16',
      wantExit: 0,
      wantStdout: 'ECHO_16_OK\n',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let ev = ev_new()
  geis ev > 0
  let lfd = ev_tcp_listen(0, 64)
  geis lfd > 0
  let port = ev_tcp_local_port(lfd)
  geis port >= 1 && port <= 65535
  geis ev_watch(ev, lfd, EV_READ, 1) == 0

  // Signal listening port immediately (unbuffered stdout write).
  io_print("PORT=")
  let pstr = str_from_i32(port)
  io_println(pstr)
  str_free(pstr)

  // 8192-byte buffer exercises both stack (<=4096) and heap (>4096) paths.
  let buf = alloc(8192)
  let mut closed_clients = 0
  let mut rounds = 0
  while closed_clients < 16 && rounds < 2000 {
    let n_ev = ev_poll(ev, 50)
    let mut i = 0
    while i < n_ev {
      let h = ev_event_fd(ev, i)
      let kind = ev_event_kind(ev, i)
      let tag = ev_event_tag(ev, i)
      if tag == 1 && h == lfd {
        let _acc = ev_poll_accept_all(ev, lfd, EV_READ, 2)
      } else if tag == 2 {
        if ev_has_kind(kind, EV_READ) == 1 {
          let ec = ev_echo_step(h, buf, 8192)
          if ec == 0 || ec == -2 {
            ev_close(h)
            closed_clients = closed_clients + 1
          }
        } else if ev_has_kind(kind, EV_ERR) == 1 || ev_has_kind(kind, EV_HUP) == 1 {
          ev_close(h)
          closed_clients = closed_clients + 1
        }
      }
      i = i + 1
    }
    rounds = rounds + 1
  }

  geis closed_clients == 16
  ev_close(lfd)
  ev_free(ev)
  free(buf)
  io_println("ECHO_16_OK")
  return 0
}
`,
    },
    {
      id: 'ev_trap_uaf_free',
      label: 'Loop handle UAF after r4_ev_free + slot reuse -> exit 2',
      libs: ['event_loop'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let ev1 = ev_new()
  ev_free(ev1)
  let ev2 = ev_new()
  geis ev_event_count(ev2) == 0
  return ev_event_count(ev1)
}
`,
    },
    {
      id: 'ev_trap_double_free',
      label: 'Loop handle double-free -> exit 2',
      libs: ['event_loop'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let ev1 = ev_new()
  ev_free(ev1)
  return ev_free(ev1)
}
`,
    },
    {
      id: 'ev_trap_uaf_close',
      label: 'Socket handle UAF/double-close after r4_ev_close + slot reuse -> exit 2',
      libs: ['event_loop'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let fd1 = ev_tcp_listen(0, 8)
  ev_close(fd1)
  let fd2 = ev_tcp_listen(0, 8)
  geis ev_tcp_local_port(fd2) > 0
  return ev_close(fd1)
}
`,
    },
    {
      id: 'ev_trap_uaf_timer',
      label: 'Timer handle UAF/double-cancel after r4_ev_timer_cancel + reuse -> exit 2',
      libs: ['event_loop'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let ev = ev_new()
  let t1 = ev_timer_add(ev, 50, 0, 1)
  ev_timer_cancel(ev, t1)
  let t2 = ev_timer_add(ev, 50, 0, 2)
  geis t2 > 0
  return ev_timer_cancel(ev, t1)
}
`,
    },
    {
      id: 'ev_trap_oneshot_2x',
      label: 'One-shot timer cancelable once after firing, second cancel -> exit 2',
      libs: ['event_loop'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let ev = ev_new()
  let t = ev_timer_add(ev, 0, 0, 7)
  geis ev_poll(ev, 50) == 1
  geis ev_timer_cancel(ev, t) == 0
  return ev_timer_cancel(ev, t)
}
`,
    },
    {
      id: 'ev_trap_wrong_kind',
      label: 'Socket handle passed to ev_free (wrong kind) -> exit 2',
      libs: ['event_loop'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let ev = ev_new()
  let fd = ev_tcp_listen(0, 8)
  geis ev > 0 && fd > 0
  return ev_free(fd)
}
`,
    },
    {
      id: 'ev_trap_watch_2loops',
      label: 'Watching same fd on two different loops -> exit 2',
      libs: ['event_loop'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let ev1 = ev_new()
  let ev2 = ev_new()
  let fd = ev_tcp_listen(0, 8)
  geis ev_watch(ev1, fd, EV_READ, 1) == 0
  return ev_watch(ev2, fd, EV_READ, 2)
}
`,
    },
    {
      id: 'ev_trap_timer_xloop',
      label: 'Cancelling timer against wrong event loop -> exit 2',
      libs: ['event_loop'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let ev1 = ev_new()
  let ev2 = ev_new()
  let t = ev_timer_add(ev1, 50, 0, 1)
  return ev_timer_cancel(ev2, t)
}
`,
    },
    {
      id: 'ev_trap_read_oob',
      label: 'Overflow-safe bounds check in r4_ev_read -> exit 2',
      libs: ['event_loop', 'mem'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let fd = ev_tcp_listen(0, 8)
  let buf = alloc(16)
  return ev_read(fd, buf, 2147483647, 1)
}
`,
    },
  ];
}

function combineSource(workload) {
  const parts = [];
  for (const lib of workload.libs) {
    parts.push(fs.readFileSync(path.join(STDLIB_S4_DIR, `${lib}.runelle`), 'utf8'));
  }
  parts.push(workload.src);
  return parts.join('\n') + '\n';
}

function compileWorkloadObject(compilers, target, workload, outObjPath) {
  const combined = combineSource(workload);
  const exe = compilers[target];
  const args = target === 'arm64-macho' ? ['--format', 'macho'] : target === 'arm64-elf' ? ['--format', 'elf'] : [];
  const r = runBounded(exe, args, { input: combined, env: compilers.poisonEnv });
  assert.equal(r.status, 0, `${target}:${workload.id} compile failed (exit ${r.status}): ${r.stderr.toString()}`);
  fs.mkdirSync(path.dirname(outObjPath), { recursive: true });
  fs.writeFileSync(outObjPath, r.stdout);
  return r.stdout;
}

function validateAndOfflineCheck(target, workload, objPath, objBuf) {
  let meta;
  let mode = 'offline-structural';
  if (target === 'linux-x64') {
    meta = validateStage4Elf64(objBuf, { expectMachine: 62, expectZeroRelocs: false });
  } else if (target === 'win64-coff') {
    meta = validateStage4Coff(objBuf, { expectZeroRelocs: false, objPath });
    mode = meta.objdumpAudited ? 'offline-coff-objdump' : 'offline-coff-structural';
  } else if (target === 'arm64-macho') {
    meta = validateStage4MachO(objBuf, { expectZeroRelocs: false });
  } else if (target === 'arm64-elf') {
    meta = validateStage4Elf64(objBuf, { expectMachine: 183, expectZeroRelocs: false });
  } else {
    throw new Error(`Unsupported target: ${target}`);
  }
  return { meta, mode };
}

function compileRuntimesNative(target, workDir) {
  const rtPortCopy = path.join(workDir, 'runtime-stage4-portable.c');
  const rtEvCopy = path.join(workDir, 'runtime-stage4-eventloop.c');
  fs.copyFileSync(RT_PORTABLE_C, rtPortCopy);
  fs.copyFileSync(RT_EVENTLOOP_C, rtEvCopy);

  if (target === 'win64-coff') {
    let res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-portable.c', '/Foruntime-stage4-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC portable runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', 'runtime-stage4-eventloop.c', '/Foruntime-stage4-eventloop.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC eventloop runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return {
      rtPortObj: path.join(workDir, 'runtime-stage4-portable.obj'),
      rtEvObj: path.join(workDir, 'runtime-stage4-eventloop.obj'),
      compiler: 'cl.exe',
      extraCompilersChecked: [],
    };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtPortObj = path.join(workDir, 'runtime-stage4-portable.o');
  const rtEvObj = path.join(workDir, 'runtime-stage4-eventloop.o');
  for (const [src, obj] of [[rtPortCopy, rtPortObj], [rtEvCopy, rtEvObj]]) {
    const res = spawnSync(cc, [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', src, '-o', obj,
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`${cc} compile failed for ${path.basename(src)}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
  }

  const extraCompilersChecked = [];
  if (target === 'linux-x64' || target === 'arm64-elf') {
    for (const altCc of ['gcc', 'clang']) {
      if (!hasCommand(altCc)) continue;
      const altObj = path.join(workDir, `runtime-stage4-eventloop.${altCc}.o`);
      const res = spawnSync(altCc, [
        '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-c', rtEvCopy, '-o', altObj,
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      if (res.error || res.status !== 0) {
        throw new Error(`${altCc} strict C11 compile failed for runtime-stage4-eventloop.c: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
      }
      extraCompilersChecked.push(altCc);
    }
  }

  return { rtPortObj, rtEvObj, compiler: cc, extraCompilersChecked };
}

function assertLinuxElfHygiene(exePath, exeBase) {
  if (!hasCommand('readelf')) return;
  const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
  assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  const dyn = execFileSync('readelf', ['-d', exePath], { encoding: 'utf8', timeout: 15000 });
  const needed = [...dyn.matchAll(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/g)].map(m => m[1]);
  assert.deepEqual(needed, ['libc.so.6'], `${exeBase}: expected NEEDED [libc.so.6] only, got ${JSON.stringify(needed)}`);
}

function linkNative(target, workDir, runtime, objPath, exeBase) {
  if (target === 'win64-coff') {
    const exeName = `${exeBase}.exe`;
    const res = spawnSync('cl.exe', [
      '/nologo', `/Fe${exeName}`, runtime.rtPortObj, runtime.rtEvObj, objPath,
      'ws2_32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(workDir, exeName);
  }

  if (target === 'arm64-macho') {
    const exePath = path.join(workDir, exeBase);
    const res = spawnSync('clang', [runtime.rtPortObj, runtime.rtEvObj, objPath, '-o', exePath], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return exePath;
  }

  const exePath = path.join(workDir, exeBase);
  const res = spawnSync('cc', [runtime.rtPortObj, runtime.rtEvObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
    cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (res.error || res.status !== 0) {
    throw new Error(`cc link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
  }
  if (target === 'linux-x64') {
    assertLinuxElfHygiene(exePath, exeBase);
  } else if (hasCommand('readelf')) {
    const ph = execFileSync('readelf', ['-W', '-l', exePath], { encoding: 'utf8', timeout: 15000 });
    assert.match(ph, /GNU_STACK\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+RW\s/, `${exeBase}: GNU_STACK must be RW`);
  }
  return exePath;
}

function runEchoClient(port, payload) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const chunks = [];
    let received = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error(`echo client timed out (${received}/${payload.length} bytes)`));
    }, 10000);

    sock.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    sock.on('data', chunk => {
      chunks.push(chunk);
      received += chunk.length;
      if (received >= payload.length && !settled) {
        settled = true;
        clearTimeout(timer);
        const echoed = Buffer.concat(chunks);
        if (!echoed.equals(payload)) {
          sock.destroy();
          reject(new Error(`echo payload mismatch (sent ${payload.length}B, got ${echoed.length}B)`));
          return;
        }
        sock.end();
        resolve();
      }
    });

    sock.on('end', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`server closed early (${received}/${payload.length} bytes)`));
      }
    });

    sock.on('connect', () => {
      sock.write(payload);
    });
  });
}

async function executeEchoServer16(exePath, spec, workDir) {
  const child = spawn(exePath, [], {
    cwd: workDir,
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutAll = '';
  let stderrAll = '';
  let startedClients = false;
  let clientsErr = null;
  let clientsPromise = null;

  const killTimer = setTimeout(() => {
    child.kill('SIGKILL');
  }, 15000);

  try {
    const exitCode = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.stderr.on('data', chunk => {
        stderrAll += chunk.toString('utf8');
      });
      child.stdout.on('data', chunk => {
        stdoutAll += chunk.toString('utf8');
        if (!startedClients) {
          const norm = normLf(stdoutAll);
          const m = norm.match(/^PORT=(\d+)\n/);
          if (m) {
            startedClients = true;
            const port = Number.parseInt(m[1], 10);
            const tasks = [];
            for (let i = 0; i < 16; i++) {
              // Client 0 and 1 send > 4096 bytes to exercise heap temp buffer path.
              const sz = i < 2 ? 6000 : 128 + i * 37;
              const payload = Buffer.alloc(sz);
              for (let b = 0; b < sz; b++) {
                payload[b] = (b * 31 + i * 17 + 5) & 0xff;
              }
              tasks.push(runEchoClient(port, payload));
            }
            clientsPromise = Promise.all(tasks).catch(err => {
              clientsErr = err;
              child.kill('SIGKILL');
            });
          }
        }
      });
      child.on('close', code => resolve(code));
    });

    if (clientsPromise) await clientsPromise;
    if (clientsErr) throw clientsErr;
    assert(startedClients, `${spec.id}: server never printed PORT=<n> (stdout=${JSON.stringify(stdoutAll)}, stderr=${JSON.stringify(stderrAll)})`);
    assert.equal(exitCode, spec.wantExit, `${spec.id}: expected exit ${spec.wantExit}, got ${exitCode} (stderr=${stderrAll})`);
    const lines = normLf(stdoutAll).split('\n');
    const trailing = lines.slice(1).join('\n');
    assert.equal(trailing, normLf(spec.wantStdout), `${spec.id}: stdout tail mismatch (got ${JSON.stringify(stdoutAll)})`);
    assert.equal(normLf(stderrAll), normLf(spec.wantStderr), `${spec.id}: stderr mismatch`);
  } finally {
    clearTimeout(killTimer);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }
}

async function executeAndAssertWorkload(exePath, spec, workDir) {
  if (spec.mode === 'echo-server-16') {
    await executeEchoServer16(exePath, spec, workDir);
    return;
  }
  const r = runBounded(exePath, [], { cwd: workDir, env: { ...process.env } });
  assert.equal(
    r.status,
    spec.wantExit,
    `${spec.id}: expected exit ${spec.wantExit}, got ${r.status} (stderr=${r.stderr.toString()})`
  );
  if (spec.wantStdout !== undefined) {
    assert.equal(normLf(r.stdout.toString('utf8')), normLf(spec.wantStdout), `${spec.id}: stdout mismatch`);
  }
  if (spec.wantStderr !== undefined) {
    assert.equal(normLf(r.stderr.toString('utf8')), normLf(spec.wantStderr), `${spec.id}: stderr mismatch`);
  }
}

function runEmitBundle(bundleDir, selectedTarget) {
  const startAll = Date.now();
  const targets = selectedTarget ? [selectedTarget] : [...VALID_TARGETS];
  const workloads = buildEventLoopWorkloads();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4ev-emit-'));

  try {
    fs.mkdirSync(bundleDir, { recursive: true });
    const compilers = bootstrapStage4Compilers(tmp, targets);
    const targetEntries = {};

    for (const tgt of targets) {
      const ext = objectExtFor(tgt);
      const items = [];
      for (const w of workloads) {
        const relObj = path.posix.join(tgt, `${w.id}${ext}`);
        const absObj = path.join(bundleDir, relObj);
        const buf = compileWorkloadObject(compilers, tgt, w, absObj);
        const { meta, mode } = validateAndOfflineCheck(tgt, w, absObj, buf);
        items.push({
          id: w.id,
          label: w.label,
          mode: w.mode,
          objectPath: relObj,
          objectBytes: buf.length,
          textBytes: meta.textSize,
          relocations: meta.relocations,
          sha256: sha256(buf),
          wantExit: w.wantExit,
          wantStdout: w.wantStdout,
          wantStderr: w.wantStderr,
          offlineMode: mode,
        });
      }
      targetEntries[tgt] = items;
    }

    const manifest = {
      schema: 'runelle.stage4-eventloop-bundle.v1',
      timestamp: new Date().toISOString(),
      hostPlatform: process.platform,
      hostArch: process.arch,
      targets,
      workloadsPerTarget: workloads.length,
      entries: targetEntries,
    };
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

    return {
      schema: 'runelle.stage4-eventloop-cross-verify.v1',
      mode: 'emit-bundle',
      bundleDir,
      targets,
      workloadsPerTarget: workloads.length,
      totalObjects: targets.length * workloads.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      entries: targetEntries,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function runVerifyBundle(bundleDir, target, compileOnly) {
  const startAll = Date.now();
  const manifestPath = path.join(bundleDir, 'manifest.json');
  assert(fs.existsSync(manifestPath), `Missing bundle manifest: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schema, 'runelle.stage4-eventloop-bundle.v1');
  const items = manifest.entries[target];
  assert(Array.isArray(items) && items.length > 0, `Bundle has no objects for target '${target}'`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4ev-verify-${target}-`));
  try {
    let runtime = null;
    if (!compileOnly) {
      runtime = compileRuntimesNative(target, workDir);
    }

    const results = [];
    for (const item of items) {
      const t0 = Date.now();
      const absObj = path.join(bundleDir, item.objectPath);
      assert(fs.existsSync(absObj), `Missing bundled object: ${absObj}`);
      const buf = fs.readFileSync(absObj);
      assert.equal(sha256(buf), item.sha256, `SHA-256 mismatch for ${item.objectPath}`);

      const { meta, mode } = validateAndOfflineCheck(target, item, absObj, buf);
      let execMode = mode;
      if (!compileOnly) {
        const exePath = linkNative(target, workDir, runtime, absObj, `s4ev_${item.id}`);
        await executeAndAssertWorkload(exePath, item, workDir);
        execMode = 'native-hardware';
      }

      results.push({
        id: item.id,
        label: item.label,
        format: meta.format,
        objectBytes: buf.length,
        textBytes: meta.textSize,
        relocations: meta.relocations,
        wantExit: item.wantExit,
        executionMode: execMode,
        durationMs: Date.now() - t0,
        passed: true,
      });
    }

    return {
      schema: 'runelle.stage4-eventloop-cross-verify.v1',
      mode: 'verify-bundle',
      hostPlatform: process.platform,
      hostArch: process.arch,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: runtime ? runtime.compiler : null,
      extraCompilersChecked: runtime ? runtime.extraCompilersChecked : [],
      totalWorkloads: results.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: results,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function runDirectTarget(target, compileOnly) {
  const startAll = Date.now();
  const workloads = buildEventLoopWorkloads();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4ev-cross-${target}-`));

  try {
    const compilers = bootstrapStage4Compilers(workDir, [target]);
    let runtime = null;
    if (!compileOnly) {
      runtime = compileRuntimesNative(target, workDir);
    }

    const ext = objectExtFor(target);
    const results = [];
    for (const w of workloads) {
      const t0 = Date.now();
      const objPath = path.join(workDir, `${w.id}${ext}`);
      const buf = compileWorkloadObject(compilers, target, w, objPath);
      const { meta, mode } = validateAndOfflineCheck(target, w, objPath, buf);

      let execMode = mode;
      if (!compileOnly) {
        const exePath = linkNative(target, workDir, runtime, objPath, `s4ev_${w.id}`);
        await executeAndAssertWorkload(exePath, w, workDir);
        execMode = 'native-hardware';
      }

      results.push({
        id: w.id,
        label: w.label,
        format: meta.format,
        objectBytes: buf.length,
        textBytes: meta.textSize,
        relocations: meta.relocations,
        wantExit: w.wantExit,
        executionMode: execMode,
        durationMs: Date.now() - t0,
        passed: true,
      });
    }

    return {
      schema: 'runelle.stage4-eventloop-cross-verify.v1',
      mode: 'direct',
      hostPlatform: process.platform,
      hostArch: process.arch,
      target,
      compileOnly,
      nativeExecuted: !compileOnly,
      compiler: runtime ? runtime.compiler : null,
      extraCompilersChecked: runtime ? runtime.extraCompilersChecked : [],
      totalWorkloads: results.length,
      totalDurationMs: Date.now() - startAll,
      passed: true,
      workloads: results,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  let report;
  if (opts.emitBundle) {
    report = runEmitBundle(opts.emitBundle, opts.target);
  } else if (opts.verifyBundle) {
    report = await runVerifyBundle(opts.verifyBundle, opts.target, opts.compileOnly);
  } else {
    report = await runDirectTarget(opts.target, opts.compileOnly);
  }

  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify(report, null, 2) + '\n');
  }

  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.mode === 'emit-bundle') {
    for (const tgt of report.targets) {
      const items = report.entries[tgt];
      console.log(
        `[EMIT PASS] ${tgt.padEnd(12)} | objects=${items.length} | ` +
        `totalBytes=${items.reduce((a, b) => a + b.objectBytes, 0)}`
      );
    }
    console.log(
      `\nSTAGE4-EVENTLOOP-BUNDLE EMITTED: dir=${report.bundleDir} targets=${report.targets.join(',')} ` +
      `objects=${report.totalObjects} duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  } else {
    for (const w of report.workloads) {
      console.log(
        `[PASS] ${w.id.padEnd(22)} | ${w.format.padEnd(13)} | ` +
        `obj=${String(w.objectBytes).padStart(6)}B | .text=${String(w.textBytes).padStart(5)}B | ` +
        `relocs=${String(w.relocations).padStart(3)} | exit=${w.wantExit} | mode=${w.executionMode}`
      );
    }
    const extra = report.extraCompilersChecked && report.extraCompilersChecked.length
      ? ` strictCc=${report.extraCompilersChecked.join(',')}`
      : '';
    console.log(
      `\nSTAGE4-EVENTLOOP-CROSS-VERIFY PASS: target=${report.target} host=${report.hostPlatform}/${report.hostArch} ` +
      `nativeExecuted=${report.nativeExecuted}${extra} workloads=${report.totalWorkloads}/${report.totalWorkloads} ` +
      `duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  }
  return 0;
}

if (require.main === module) {
  main().then(
    code => {
      process.exitCode = code;
    },
    err => {
      console.error('STAGE4-EVENTLOOP-CROSS-VERIFY FAIL:', err?.message || String(err));
      process.exitCode = 1;
    }
  );
}

module.exports = {
  buildEventLoopWorkloads,
  parseArgs,
  runEmitBundle,
  runVerifyBundle,
  runDirectTarget,
};
