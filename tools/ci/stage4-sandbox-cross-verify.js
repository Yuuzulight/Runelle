#!/usr/bin/env node
'use strict';

// Cross-OS verification runner for Runelle Stage-4 Sandbox, Telemetry, URL Policy & UTF-8:
//   - bootstrap/linux/x64/stage4/runtime-stage4-sandbox.c
//   - bootstrap/linux/x64/stage4/runtime-stage4-portable.c
//   - stdlib/stage4/sandbox.runelle
//   - stdlib/stage4/url_policy.runelle
//   - stdlib/stage4/utf8.runelle
//
// Targets:
//   - linux-x64   : ELF64 x86-64 (rc4_3)
//   - win64-coff  : Windows x64 PE/COFF .obj (rc4_win64)
//   - arm64-macho : macOS Apple Silicon Mach-O .o (rc4_arm64 --format macho)
//   - arm64-elf   : Linux ARM64 ELF64 AArch64 .o (rc4_arm64 --format elf)
//
// Modes:
//   node tools/ci/stage4-sandbox-cross-verify.js --target linux-x64
//   node tools/ci/stage4-sandbox-cross-verify.js --target win64-coff|arm64-macho|arm64-elf --compile-only
//   node tools/ci/stage4-sandbox-cross-verify.js --emit-bundle <dir> [--target <t>]
//   node tools/ci/stage4-sandbox-cross-verify.js --verify-bundle <dir> [--target <t>] [--compile-only]

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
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
const RT_SANDBOX_C = path.join(STAGE4_DIR, 'runtime-stage4-sandbox.c');
const VALID_TARGET_SET = new Set(VALID_TARGETS);

const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const normLf = s => String(s).replace(/\r\n/g, '\n');

function hasCommand(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return !r.error && r.status === 0;
}

function runBounded(exe, args = [], opts = {}) {
  const { input, cwd, env, timeout = 30000 } = opts;
  if (process.platform === 'linux' && fs.existsSync('/usr/bin/setpriv') && fs.existsSync('/usr/bin/prlimit')) {
    const r = spawnSync('/usr/bin/setpriv', [
      '--no-new-privs', '/usr/bin/prlimit', '--cpu=20', '--', exe, ...args,
    ], {
      cwd,
      env,
      input,
      maxBuffer: 32 << 20,
      timeout,
    });
    if (r.error) throw r.error;
    return r;
  }
  const r = spawnSync(exe, args, {
    cwd,
    env,
    input,
    maxBuffer: 32 << 20,
    timeout,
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
        'Usage: node tools/ci/stage4-sandbox-cross-verify.js ' +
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

function buildSandboxWorkloads() {
  return [
    {
      id: 'sb_telemetry_fs',
      label: 'Telemetry sanity, OS/arch IDs, sorted list_dir, stat_size, is_dir, exec error',
      libs: ['sandbox', 'mem', 'io', 'str'],
      mode: 'standard',
      wantExit: 0,
      wantStdout: 'SB_TELEMETRY_FS_OK\n',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  geis sys_cpu_count() >= 1
  geis sys_mem_total_mb() >= 1
  geis sys_mem_avail_mb() >= 0
  geis sys_pid() > 0
  let os_id = sys_os_id()
  let arch_id = sys_arch_id()
  geis os_id >= 1 && os_id <= 3
  geis arch_id >= 1 && arch_id <= 2

  let listing = sys_list_dir("sb_walk_fixture")
  geis listing > 0
  geis str_eq(listing, "alpha.txt\\nmid\\nzeta.txt") == 1
  free(listing)

  geis sys_list_dir("sb_walk_fixture/missing_dir") == -1
  geis sys_stat_size("sb_walk_fixture/zeta.txt") == 5
  geis sys_stat_size("sb_walk_fixture/alpha.txt") == 2
  geis sys_stat_size("sb_walk_fixture/missing_file") == -1
  geis sys_is_dir("sb_walk_fixture/mid") == 1
  geis sys_is_dir("sb_walk_fixture/alpha.txt") == 0
  geis sys_is_dir("sb_walk_fixture/missing_file") == -1

  // Nonexistent binary returns SB_ERR_EXEC (-1)
  let args = sb_nul_new()
  let env = sb_nul_new()
  let lim = sb_limits_new(2000, 0, 1024)
  let out_h = alloc(0)
  let err_h = alloc(0)
  let rc = sb_run("/nonexistent_runelle_sb_bin", args, env, "", lim, out_h, err_h)
  geis rc == SB_ERR_EXEC
  geis len(out_h) == 0 && len(err_h) == 0

  free(out_h)
  free(err_h)
  sb_limits_free(lim)
  sb_nul_free(env)
  sb_nul_free(args)
  io_println("SB_TELEMETRY_FS_OK")
  return 0
}
`,
    },
    {
      id: 'sb_env_isolation',
      label: 'Clean env isolates host SECRET_TOKEN while passing explicit FOO=BAR + cwd',
      libs: ['sandbox', 'mem', 'io', 'str'],
      mode: 'env-secret',
      wantExit: 0,
      wantStdout: 'SB_ENV_ISOLATION_OK\n',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let is_win = if sys_os_id() == SYS_OS_WINDOWS { 1 } else { 0 }
  let cmd = if is_win == 1 { "C:\\\\Windows\\\\System32\\\\cmd.exe" } else { "/bin/sh" }
  let mut args = sb_nul_new()
  if is_win == 1 {
    args = sb_nul_push(args, "/c")
    args = sb_nul_push(args, "echo FOO=%FOO% SEC=%SECRET_TOKEN%")
  } else {
    args = sb_nul_push(args, "-c")
    args = sb_nul_push(args, "printf 'FOO=%s SEC=%s' \\"$FOO\\" \\"$SECRET_TOKEN\\"")
  }
  let mut env = sb_nul_new()
  env = sb_nul_push_kv(env, "FOO", "RUNELLE_OK")
  let lim = sb_limits_new(5000, 0, 4096)
  let out_h = alloc(0)
  let err_h = alloc(0)
  let rc = sb_run(cmd, args, env, "sb_walk_fixture", lim, out_h, err_h)
  geis rc == 0
  geis str_find(out_h, "FOO=RUNELLE_OK") >= 0
  geis str_find(out_h, "TOP_SECRET_LEAK") == -1

  // Also test completely empty env block
  let empty_env = sb_nul_new()
  let rc2 = sb_run(cmd, args, empty_env, "", lim, out_h, err_h)
  geis rc2 == 0
  geis str_find(out_h, "RUNELLE_OK") == -1
  geis str_find(out_h, "TOP_SECRET_LEAK") == -1

  free(out_h)
  free(err_h)
  sb_limits_free(lim)
  sb_nul_free(empty_env)
  sb_nul_free(env)
  sb_nul_free(args)
  io_println("SB_ENV_ISOLATION_OK")
  return 0
}
`,
    },
    {
      id: 'sb_timeout_reap',
      label: 'Timeout kills child and backgrounded sleeper grandchild -> SB_ERR_TIMEOUT (-2)',
      libs: ['sandbox', 'mem', 'io', 'str'],
      mode: 'standard',
      wantExit: 0,
      wantStdout: 'SB_TIMEOUT_REAP_OK\n',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let is_win = if sys_os_id() == SYS_OS_WINDOWS { 1 } else { 0 }
  let cmd = if is_win == 1 { "C:\\\\Windows\\\\System32\\\\cmd.exe" } else { "/bin/sh" }
  let mut args = sb_nul_new()
  if is_win == 1 {
    args = sb_nul_push(args, "/c")
    args = sb_nul_push(args, "C:\\\\Windows\\\\System32\\\\ping.exe -n 30 127.0.0.1 >nul")
  } else {
    args = sb_nul_push(args, "-c")
    args = sb_nul_push(args, "sleep 30 & wait")
  }
  let mut env = sb_nul_new()
  if is_win == 1 {
    env = sb_nul_push_kv(env, "SystemRoot", "C:\\\\Windows")
  }
  let lim = sb_limits_new(180, 0, 4096)
  let out_h = alloc(0)
  let err_h = alloc(0)
  let rc = sb_run(cmd, args, env, "", lim, out_h, err_h)
  geis rc == SB_ERR_TIMEOUT

  free(out_h)
  free(err_h)
  sb_limits_free(lim)
  sb_nul_free(env)
  sb_nul_free(args)
  io_println("SB_TIMEOUT_REAP_OK")
  return 0
}
`,
    },
    {
      id: 'sb_output_cap',
      label: 'Combined stdout+stderr cap enforced -> SB_ERR_OUTPUT_CAP (-3)',
      libs: ['sandbox', 'mem', 'io', 'str'],
      mode: 'standard',
      wantExit: 0,
      wantStdout: 'SB_OUTPUT_CAP_OK\n',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let is_win = if sys_os_id() == SYS_OS_WINDOWS { 1 } else { 0 }
  let cmd = if is_win == 1 { "C:\\\\Windows\\\\System32\\\\cmd.exe" } else { "/bin/sh" }
  let mut args = sb_nul_new()
  if is_win == 1 {
    args = sb_nul_push(args, "/c")
    args = sb_nul_push(args, "for /l %i in (1,1,40) do @echo AAAAAAAAAAAAAAAA")
  } else {
    args = sb_nul_push(args, "-c")
    args = sb_nul_push(args, "i=0; while [ $i -lt 40 ]; do echo AAAAAAAAAAAAAAAA; echo BBBBBBBBBBBBBBBB >&2; i=$((i+1)); done")
  }
  let env = sb_nul_new()
  let lim = sb_limits_new(5000, 0, 64)
  let out_h = alloc(0)
  let err_h = alloc(0)
  let rc = sb_run(cmd, args, env, "", lim, out_h, err_h)
  geis rc == SB_ERR_OUTPUT_CAP
  geis len(out_h) + len(err_h) <= 64

  free(out_h)
  free(err_h)
  sb_limits_free(lim)
  sb_nul_free(env)
  sb_nul_free(args)
  io_println("SB_OUTPUT_CAP_OK")
  return 0
}
`,
    },
    {
      id: 'sb_trap_neg_limit',
      label: 'Negative timeout_ms inside limits_h traps exit 2',
      libs: ['sandbox', 'mem'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let lim = alloc(12)
  set32(lim, 0, -1)
  set32(lim, 1, 0)
  set32(lim, 2, 0)
  let args = sb_nul_new()
  let env = sb_nul_new()
  let out_h = alloc(0)
  let err_h = alloc(0)
  return sb_run("/bin/sh", args, env, "", lim, out_h, err_h)
}
`,
    },
    {
      id: 'sb_trap_bad_limits',
      label: 'Wrong limits_h byte length (!= 12) traps exit 2',
      libs: ['sandbox', 'mem'],
      mode: 'standard',
      wantExit: 2,
      wantStdout: '',
      wantStderr: '',
      src: `
program
fn main() -> Int {
  let lim = alloc(8)
  let args = sb_nul_new()
  let env = sb_nul_new()
  let out_h = alloc(0)
  let err_h = alloc(0)
  return sb_run("/bin/sh", args, env, "", lim, out_h, err_h)
}
`,
    },
    {
      id: 'url_policy_suite',
      label: '35+ WHATWG URL normalization, SSRF/obfuscated-IP/IPv6 bypass, origin allowlist & bearer checks',
      libs: ['url_policy', 'mem', 'io', 'str'],
      mode: 'standard',
      wantExit: 0,
      wantStdout: 'URL_POLICY_SUITE_OK\n',
      wantStderr: '',
      src: `
program
fn eq_and_free(got: Int, want: Int) -> Int {
  let ok = str_eq(got, want)
  free(got)
  return ok
}

fn main() -> Int {
  // Valid URL normalization: lowercase scheme/host, strip :443, dot-segment + %2e%2e
  let u1 = url_parse("HTTPS://API.Example.COM:443/v1/./a/b/%2e%2e/c?k=1#frag")
  geis url_is_err(u1) == 0
  geis eq_and_free(url_scheme(u1), "https") == 1
  geis eq_and_free(url_host(u1), "api.example.com") == 1
  geis url_port(u1) == 0
  geis eq_and_free(url_origin(u1), "https://api.example.com") == 1
  geis eq_and_free(url_path(u1), "/v1/a/c") == 1
  geis eq_and_free(url_query(u1), "k=1") == 1
  geis eq_and_free(url_fragment(u1), "frag") == 1
  url_free(u1)

  // Default HTTP port :80 stripped, non-default :8080 kept
  let u2 = url_parse("HTTP://EXAMPLE.COM:80/a/../..")
  geis url_is_err(u2) == 0
  geis url_port(u2) == 0
  geis eq_and_free(url_origin(u2), "http://example.com") == 1
  geis eq_and_free(url_path(u2), "/") == 1
  url_free(u2)

  let u3 = url_parse("http://EXAMPLE.COM:8080/a/b/..")
  geis url_is_err(u3) == 0
  geis url_port(u3) == 8080
  geis eq_and_free(url_origin(u3), "http://example.com:8080") == 1
  geis eq_and_free(url_path(u3), "/a/") == 1
  url_free(u3)

  // IPv6 URL parsing
  let u4 = url_parse("http://[2001:DB8::1]:8080/x")
  geis url_is_err(u4) == 0
  geis eq_and_free(url_host(u4), "[2001:db8::1]") == 1
  geis eq_and_free(url_origin(u4), "http://[2001:db8::1]:8080") == 1
  url_free(u4)

  // Malformed / bypass URL rejections
  let b1 = url_parse("")
  geis url_is_err(b1) == 1
  url_free(b1)
  let b2 = url_parse("https://example.com/has space")
  geis url_is_err(b2) == 1
  url_free(b2)
  let b3 = url_parse("https://example.com\\x0a/crlf")
  geis url_is_err(b3) == 1
  url_free(b3)
  let b4 = url_parse("https://evil.com\\\\@example.com/")
  geis url_is_err(b4) == 1
  url_free(b4)
  let b5 = url_parse("https://allowed.com@evil.com/")
  geis url_is_err(b5) == 1
  url_free(b5)
  let b6 = url_parse("https://user:pass@127.0.0.1/")
  geis url_is_err(b6) == 1
  url_free(b6)
  let b7 = url_parse("http://[fe80::1%25eth0]/")
  geis url_is_err(b7) == 1
  url_free(b7)
  let b8 = url_parse("http://example.com:99999/")
  geis url_is_err(b8) == 1
  url_free(b8)
  let b9 = url_parse("http://example.com:0/")
  geis url_is_err(b9) == 1
  url_free(b9)
  let b10 = url_parse("http://127.0.0.%31/")
  geis url_is_err(b10) == 1
  url_free(b10)
  let b11 = url_parse("javascript:alert(1)")
  geis url_is_err(b11) == 1
  url_free(b11)
  let b12 = url_parse("data:text/html,<script>")
  geis url_is_err(b12) == 1
  url_free(b12)

  // Strict SSRF firewall (allow_private = 0)
  let pol = policy_new(0)
  // Blocked schemes
  geis policy_check_url(pol, "file:///etc/passwd") == 0
  geis policy_check_url(pol, "javascript:alert(1)") == 0
  geis policy_check_url(pol, "data:text/plain,hi") == 0
  geis policy_check_url(pol, "ftp://example.com/file") == 0
  geis policy_check_url(pol, "gopher://127.0.0.1/") == 0

  // Blocked hostnames & metadata suffixes
  geis policy_check_url(pol, "http://localhost/admin") == 0
  geis policy_check_url(pol, "http://LOCALHOST./admin") == 0
  geis policy_check_url(pol, "http://sub.localhost/") == 0
  geis policy_check_url(pol, "http://printer.local/") == 0
  geis policy_check_url(pol, "http://metadata.google.internal/computeMetadata/v1/") == 0

  // Blocked IPv4 private/loopback/link-local/unspecified/CGNAT ranges
  geis policy_check_url(pol, "http://127.0.0.1/") == 0
  geis policy_check_url(pol, "http://127.255.255.254/") == 0
  geis policy_check_url(pol, "http://10.0.0.1/") == 0
  geis policy_check_url(pol, "http://172.16.0.1/") == 0
  geis policy_check_url(pol, "http://172.31.255.255/") == 0
  geis policy_check_url(pol, "http://192.168.1.1/") == 0
  geis policy_check_url(pol, "http://169.254.169.254/latest/meta-data/") == 0
  geis policy_check_url(pol, "http://0.0.0.0/") == 0
  geis policy_check_url(pol, "http://100.64.0.1/") == 0
  geis policy_check_url(pol, "http://100.127.255.254/") == 0

  // Blocked obfuscated IPv4 (decimal, hex, octal, short inet_aton) & trailing dot
  geis policy_check_url(pol, "http://2130706433/") == 0
  geis policy_check_url(pol, "http://0x7f000001/") == 0
  geis policy_check_url(pol, "http://0177.0.0.1/") == 0
  geis policy_check_url(pol, "http://127.1/") == 0
  geis policy_check_url(pol, "http://0x7f.1/") == 0
  geis policy_check_url(pol, "http://017700000001/") == 0
  geis policy_check_url(pol, "http://2852039166/") == 0
  geis policy_check_url(pol, "http://127.0.0.1./") == 0
  geis policy_check_url(pol, "http://0/") == 0
  geis policy_check_url(pol, "http://08.0.0.1/") == 0

  // Blocked IPv6 loopback, ULA, link-local, unspecified, IPv4-mapped
  geis policy_check_url(pol, "http://[::1]/") == 0
  geis policy_check_url(pol, "http://[0:0:0:0:0:0:0:1]/") == 0
  geis policy_check_url(pol, "http://[::]/") == 0
  geis policy_check_url(pol, "http://[fc00::1]/") == 0
  geis policy_check_url(pol, "http://[fd12:3456::1]/") == 0
  geis policy_check_url(pol, "http://[fe80::1]/") == 0
  geis policy_check_url(pol, "http://[::ffff:127.0.0.1]/") == 0
  geis policy_check_url(pol, "http://[::ffff:7f00:1]/") == 0
  geis policy_check_url(pol, "http://[::ffff:169.254.169.254]/") == 0
  geis policy_check_url(pol, "http://[::127.0.0.1]/") == 0
  geis policy_check_url(pol, "http://[64:ff9b::127.0.0.1]/") == 0

  // Allowed public URLs & boundary public IPs
  geis policy_check_url(pol, "https://example.com/api") == 1
  geis policy_check_url(pol, "https://93.184.216.34/") == 1
  geis policy_check_url(pol, "https://172.32.0.1/") == 1
  geis policy_check_url(pol, "https://192.169.0.1/") == 1
  geis policy_check_url(pol, "https://100.63.255.255/") == 1
  geis policy_check_url(pol, "https://100.128.0.1/") == 1
  geis policy_check_url(pol, "https://[2001:db8::1]/") == 1

  // Origin allowlist exact matching (no suffix or port bypass)
  geis policy_allow_origin(pol, "HTTPS://API.EXAMPLE.COM:443") == 0
  geis policy_check_url(pol, "https://api.example.com/v1/items") == 1
  geis policy_check_url(pol, "https://api.example.com.evil.com/v1") == 0
  geis policy_check_url(pol, "https://api.example.com:8443/v1") == 0
  geis policy_check_url(pol, "http://api.example.com/v1") == 0
  geis policy_check_url(pol, "https://example.com/v1") == 0
  policy_free(pol)

  // allow_private = 1 permits loopback http while still rejecting file:/javascript:
  let p_priv = policy_new(1)
  geis policy_allow_origin(p_priv, "http://127.0.0.1:8080") == 0
  geis policy_check_url(p_priv, "http://127.0.0.1:8080/health") == 1
  geis policy_check_url(p_priv, "http://127.0.0.1:9090/health") == 0
  geis policy_check_url(p_priv, "file:///etc/passwd") == 0
  policy_free(p_priv)

  // Constant-time Bearer token check
  geis policy_check_bearer("secret-tok-42", "Bearer secret-tok-42") == 1
  geis policy_check_bearer("secret-tok-42", "Bearer secret-tok-43") == 0
  geis policy_check_bearer("secret-tok-42", "Bearer secret-tok-4") == 0
  geis policy_check_bearer("secret-tok-42", "Bearer secret-tok-420") == 0
  geis policy_check_bearer("secret-tok-42", "bearer secret-tok-42") == 0
  geis policy_check_bearer("secret-tok-42", "Basic secret-tok-42") == 0
  geis policy_check_bearer("secret-tok-42", "short") == 0
  geis policy_check_bearer("", "Bearer ") == 0

  io_println("URL_POLICY_SUITE_OK")
  return 0
}
`,
    },
    {
      id: 'utf8_suite',
      label: 'Strict RFC 3629 UTF-8 validation, decode/encode, case fold, truncate & word-wrap',
      libs: ['utf8', 'mem', 'io', 'str'],
      mode: 'standard',
      wantExit: 0,
      wantStdout: 'UTF8_SUITE_OK\n',
      wantStderr: '',
      src: `
program
fn eq_and_free(got: Int, want: Int) -> Int {
  let ok = str_eq(got, want)
  free(got)
  return ok
}

fn main() -> Int {
  // Valid UTF-8 scalars across 1, 2, 3, and 4 bytes
  geis utf8_is_valid("") == 1
  geis utf8_char_count("") == 0
  geis utf8_is_valid("hello") == 1
  geis utf8_char_count("hello") == 5
  geis utf8_is_valid("h\\xc3\\xa9llo") == 1
  geis utf8_char_count("h\\xc3\\xa9llo") == 5
  geis utf8_is_valid("\\xe2\\x82\\xac\\xf0\\x9f\\x8e\\x89") == 1
  geis utf8_char_count("\\xe2\\x82\\xac\\xf0\\x9f\\x8e\\x89") == 2

  // Invalid UTF-8: overlongs, surrogates, >U+10FFFF, stray continuations, truncated
  geis utf8_is_valid("\\xc0\\xaf") == 0
  geis utf8_is_valid("\\xc1\\xbf") == 0
  geis utf8_is_valid("\\xe0\\x80\\xaf") == 0
  geis utf8_is_valid("\\xf0\\x80\\x80\\xaf") == 0
  geis utf8_is_valid("\\xed\\xa0\\x80") == 0
  geis utf8_is_valid("\\xed\\xbf\\xbf") == 0
  geis utf8_is_valid("\\xf4\\x90\\x80\\x80") == 0
  geis utf8_is_valid("\\xf5\\x80\\x80\\x80") == 0
  geis utf8_is_valid("\\x80") == 0
  geis utf8_is_valid("\\xc3") == 0
  geis utf8_is_valid("\\xe2\\x82") == 0
  geis utf8_is_valid("\\xf0\\x9f\\x8e") == 0
  geis utf8_char_count("\\xed\\xa0\\x80") == -1

  // Decode & seq_len
  let multi = "A\\xc3\\xa9\\xe2\\x82\\xac\\xf0\\x9f\\x8e\\x89"
  geis utf8_decode_at(multi, 0) == 65
  geis utf8_seq_len(multi, 0) == 1
  geis utf8_decode_at(multi, 1) == 233
  geis utf8_seq_len(multi, 1) == 2
  geis utf8_decode_at(multi, 3) == 8364
  geis utf8_seq_len(multi, 3) == 3
  geis utf8_decode_at(multi, 6) == 127881
  geis utf8_seq_len(multi, 6) == 4
  geis utf8_decode_at(multi, 7) == -1
  geis utf8_decode_at(multi, 10) == -1

  // Encode round-trip + surrogate/range rejections
  geis eq_and_free(utf8_encode_cp(65), "A") == 1
  geis eq_and_free(utf8_encode_cp(233), "\\xc3\\xa9") == 1
  geis eq_and_free(utf8_encode_cp(8364), "\\xe2\\x82\\xac") == 1
  geis eq_and_free(utf8_encode_cp(127881), "\\xf0\\x9f\\x8e\\x89") == 1
  geis utf8_encode_cp(55296) == -1
  geis utf8_encode_cp(57343) == -1
  geis utf8_encode_cp(1114112) == -1
  geis utf8_encode_cp(-1) == -1

  // Boundary scalars: U+007F, U+0080, U+07FF, U+0800, U+D7FF, U+E000, U+FFFF, U+10000, U+10FFFF
  let e_max = utf8_encode_cp(1114111)
  geis utf8_is_valid(e_max) == 1
  geis utf8_decode_at(e_max, 0) == 1114111
  free(e_max)
  let e_d7ff = utf8_encode_cp(55295)
  geis utf8_is_valid(e_d7ff) == 1
  geis utf8_decode_at(e_d7ff, 0) == 55295
  free(e_d7ff)
  let e_e000 = utf8_encode_cp(57344)
  geis utf8_is_valid(e_e000) == 1
  geis utf8_decode_at(e_e000, 0) == 57344
  free(e_e000)

  // ASCII lower & case-fold equality
  geis eq_and_free(utf8_to_lower_ascii("HeLLo-\\xc3\\xa9"), "hello-\\xc3\\xa9") == 1
  geis utf8_case_fold_eq("Content-Type", "content-type") == 1
  geis utf8_case_fold_eq("abc", "abd") == 0

  // Boundary-safe byte truncation (never splits multi-byte scalar)
  geis eq_and_free(utf8_truncate_bytes(multi, 0), "") == 1
  geis eq_and_free(utf8_truncate_bytes(multi, 2), "A") == 1
  geis eq_and_free(utf8_truncate_bytes(multi, 3), "A\\xc3\\xa9") == 1
  geis eq_and_free(utf8_truncate_bytes(multi, 5), "A\\xc3\\xa9") == 1
  geis eq_and_free(utf8_truncate_bytes(multi, 6), "A\\xc3\\xa9\\xe2\\x82\\xac") == 1
  geis eq_and_free(utf8_truncate_bytes(multi, 9), "A\\xc3\\xa9\\xe2\\x82\\xac") == 1
  geis eq_and_free(utf8_truncate_bytes(multi, 10), multi) == 1
  geis eq_and_free(utf8_truncate_bytes("ok\\xed\\xa0\\x80tail", 10), "ok") == 1

  // Word wrapping edge cases
  geis eq_and_free(utf8_wrap_lines("", 10), "") == 1
  geis eq_and_free(utf8_wrap_lines("hello world", 5), "hello\\nworld") == 1
  geis eq_and_free(utf8_wrap_lines("hello   world", 7), "hello\\nworld") == 1
  geis eq_and_free(utf8_wrap_lines("abcdefg", 3), "abc\\ndef\\ng") == 1
  geis eq_and_free(utf8_wrap_lines("h\\xc3\\xa9llo w\\xc3\\xb6rld", 5), "h\\xc3\\xa9llo\\nw\\xc3\\xb6rld") == 1
  geis eq_and_free(utf8_wrap_lines("\\xf0\\x9f\\x8e\\x89\\xf0\\x9f\\x8e\\x8a\\xf0\\x9f\\x8e\\x88\\xf0\\x9f\\x8e\\x81", 2), "\\xf0\\x9f\\x8e\\x89\\xf0\\x9f\\x8e\\x8a\\n\\xf0\\x9f\\x8e\\x88\\xf0\\x9f\\x8e\\x81") == 1
  geis eq_and_free(utf8_wrap_lines("a\\r\\nb\\n\\nc", 10), "a\\nb\\n\\nc") == 1
  geis eq_and_free(utf8_wrap_lines("   ", 5), "") == 1

  io_println("UTF8_SUITE_OK")
  return 0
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
  const rtSbCopy = path.join(workDir, 'runtime-stage4-sandbox.c');
  fs.copyFileSync(RT_PORTABLE_C, rtPortCopy);
  fs.copyFileSync(RT_SANDBOX_C, rtSbCopy);

  if (target === 'win64-coff') {
    let res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W3', '/O2', '/c', 'runtime-stage4-portable.c', '/Foruntime-stage4-portable.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC portable runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    res = spawnSync('cl.exe', [
      '/nologo', '/std:c11', '/W4', '/WX', '/O2', '/c', 'runtime-stage4-sandbox.c', '/Foruntime-stage4-sandbox.obj',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC sandbox runtime compile failed: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return {
      rtPortObj: path.join(workDir, 'runtime-stage4-portable.obj'),
      rtSbObj: path.join(workDir, 'runtime-stage4-sandbox.obj'),
      compiler: 'cl.exe',
      extraCompilersChecked: [],
    };
  }

  const cc = target === 'arm64-macho' ? 'clang' : 'cc';
  const rtPortObj = path.join(workDir, 'runtime-stage4-portable.o');
  const rtSbObj = path.join(workDir, 'runtime-stage4-sandbox.o');
  for (const [src, obj] of [[rtPortCopy, rtPortObj], [rtSbCopy, rtSbObj]]) {
    const res = spawnSync(cc, [
      '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', src, '-o', obj,
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`${cc} compile failed for ${path.basename(src)}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
  }

  const extraCompilersChecked = [];
  if (target === 'linux-x64' || target === 'arm64-elf') {
    for (const altCc of ['gcc', 'clang']) {
      if (!hasCommand(altCc)) continue;
      const altObj = path.join(workDir, `runtime-stage4-sandbox.${altCc}.o`);
      const res = spawnSync(altCc, [
        '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic', '-c', rtSbCopy, '-o', altObj,
      ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
      if (res.error || res.status !== 0) {
        throw new Error(`${altCc} strict C11 compile failed for runtime-stage4-sandbox.c: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
      }
      extraCompilersChecked.push(altCc);
    }
  }

  return { rtPortObj, rtSbObj, compiler: cc, extraCompilersChecked };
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
      '/nologo', `/Fe${exeName}`, runtime.rtPortObj, runtime.rtSbObj, objPath,
      'ws2_32.lib', '/link', '/INCREMENTAL:NO',
    ], { cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    if (res.error || res.status !== 0) {
      throw new Error(`MSVC link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return path.join(workDir, exeName);
  }

  if (target === 'arm64-macho') {
    const exePath = path.join(workDir, exeBase);
    const res = spawnSync('clang', [runtime.rtPortObj, runtime.rtSbObj, objPath, '-o', exePath], {
      cwd: workDir, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    if (res.error || res.status !== 0) {
      throw new Error(`Apple clang link failed for ${objPath}: ${res.error ? res.error.message : (res.stderr || res.stdout)}`);
    }
    return exePath;
  }

  const exePath = path.join(workDir, exeBase);
  const res = spawnSync('cc', [runtime.rtPortObj, runtime.rtSbObj, objPath, '-Wl,-z,noexecstack', '-o', exePath], {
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

function prepareFixtureDir(workDir) {
  const fx = path.join(workDir, 'sb_walk_fixture');
  fs.rmSync(fx, { recursive: true, force: true });
  fs.mkdirSync(path.join(fx, 'mid'), { recursive: true });
  fs.writeFileSync(path.join(fx, 'zeta.txt'), '12345');
  fs.writeFileSync(path.join(fx, 'alpha.txt'), 'hi');
}

function executeAndAssertWorkload(exePath, spec, workDir) {
  prepareFixtureDir(workDir);
  const env = spec.mode === 'env-secret'
    ? { ...process.env, SECRET_TOKEN: 'TOP_SECRET_LEAK' }
    : { ...process.env };
  const t0 = Date.now();
  const r = runBounded(exePath, [], { cwd: workDir, env, timeout: 15000 });
  const elapsedMs = Date.now() - t0;
  assert.equal(
    r.status,
    spec.wantExit,
    `${spec.id}: expected exit ${spec.wantExit}, got ${r.status} (stdout=${r.stdout.toString()}, stderr=${r.stderr.toString()})`
  );
  if (spec.id === 'sb_timeout_reap') {
    assert.ok(elapsedMs < 5000, `sb_timeout_reap took too long (${elapsedMs}ms) — grandchild may have leaked`);
  }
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
  const workloads = buildSandboxWorkloads();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-s4sb-emit-'));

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
      schema: 'runelle.stage4-sandbox-bundle.v1',
      timestamp: new Date().toISOString(),
      hostPlatform: process.platform,
      hostArch: process.arch,
      targets,
      workloadsPerTarget: workloads.length,
      entries: targetEntries,
    };
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

    return {
      schema: 'runelle.stage4-sandbox-cross-verify.v1',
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

function runVerifyBundle(bundleDir, target, compileOnly) {
  const startAll = Date.now();
  const manifestPath = path.join(bundleDir, 'manifest.json');
  assert(fs.existsSync(manifestPath), `Missing bundle manifest: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schema, 'runelle.stage4-sandbox-bundle.v1');
  const items = manifest.entries[target];
  assert(Array.isArray(items) && items.length > 0, `Bundle has no objects for target '${target}'`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4sb-verify-${target}-`));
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
        const exePath = linkNative(target, workDir, runtime, absObj, `s4sb_${item.id}`);
        executeAndAssertWorkload(exePath, item, workDir);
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
      schema: 'runelle.stage4-sandbox-cross-verify.v1',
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

function runDirectTarget(target, compileOnly) {
  const startAll = Date.now();
  const workloads = buildSandboxWorkloads();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `runelle-s4sb-cross-${target}-`));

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
        const exePath = linkNative(target, workDir, runtime, objPath, `s4sb_${w.id}`);
        executeAndAssertWorkload(exePath, w, workDir);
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
      schema: 'runelle.stage4-sandbox-cross-verify.v1',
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

function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  let report;
  if (opts.emitBundle) {
    report = runEmitBundle(opts.emitBundle, opts.target);
  } else if (opts.verifyBundle) {
    report = runVerifyBundle(opts.verifyBundle, opts.target, opts.compileOnly);
  } else {
    report = runDirectTarget(opts.target, opts.compileOnly);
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
      `\nSTAGE4-SANDBOX-BUNDLE EMITTED: dir=${report.bundleDir} targets=${report.targets.join(',')} ` +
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
      `\nSTAGE4-SANDBOX-CROSS-VERIFY PASS: target=${report.target} host=${report.hostPlatform}/${report.hostArch} ` +
      `nativeExecuted=${report.nativeExecuted}${extra} workloads=${report.totalWorkloads}/${report.totalWorkloads} ` +
      `duration=${(report.totalDurationMs / 1000).toFixed(2)}s`
    );
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error('STAGE4-SANDBOX-CROSS-VERIFY FAIL:', err?.message || String(err));
    process.exitCode = 1;
  }
}

module.exports = {
  buildSandboxWorkloads,
  parseArgs,
  runEmitBundle,
  runVerifyBundle,
  runDirectTarget,
};
