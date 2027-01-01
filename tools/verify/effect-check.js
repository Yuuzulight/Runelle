#!/usr/bin/env node
'use strict';

// Runelle Stage-4 Static Typed Capability & Effect Verifier
//
// Zero external dependencies. Supports both Standard (`program`, `module`,
// `fn`, `extern fn`, `struct`, `enum`, `const`, `let`, `export`, `import`)
// and Spell (`system`, `domain`, `art`, `extern art`, `form`, `aspect`,
// `rune`, `bind`, `grant`, `access`, `geis`, `invoke`) Stage-4 syntax,
// including multi-file `--lib` graphs and imported stdlib modules.
//
// Comment-pragma annotations (100% compatible with rc4_3 / rc4opt_3):
//   //@pure                         (zero capabilities allowed; alias: //@still)
//   //@needs fs, net, clock, ...    (declare allowed capabilities; alias: //@invokes)
//   //@fails overflow, div0, ...    (declare allowed fault classes; alias: //@faults)
//
// Usage:
//   node tools/verify/effect-check.js [--lib <mod.runelle> ...] [--stdlib-dir <dir>]
//     [--no-auto-stdlib] [--json] <entry.runelle> [...]

const fs = require('node:fs');
const path = require('node:path');

const SCHEMA_VERSION = 1;

const VALID_CAPABILITIES = Object.freeze([
  'clock',
  'env',
  'fs',
  'heap',
  'io',
  'media',
  'net',
  'proc',
  'thread',
]);

const VALID_CAPABILITY_SET = new Set(VALID_CAPABILITIES);

const VALID_FAULTS = Object.freeze([
  'abort',
  'bounds',
  'div0',
  'geis',
  'io',
  'overflow',
]);

const VALID_FAULT_SET = new Set(VALID_FAULTS);

const PURE_BUILTINS = new Set([
  'eq', 'lt', 'not', 'band', 'bor', 'bxor', 'shl', 'shr',
]);

const OVERFLOW_BUILTINS = new Set(['add', 'sub', 'mul']);
const DIV0_BUILTINS = new Set(['div', 'rem', 'mod']);

const RUNTIME_BUILTIN_MAP = Object.freeze({
  read: 'runelle_read',
  write: 'runelle_write',
  get: 'runelle_get',
  put: 'runelle_put',
  abort: 'runelle_abort',
});

const EXACT_EXTERN_EFFECTS = Object.freeze({
  // Filesystem capability
  r4_file_read: { caps: ['fs'], faults: ['io'] },
  r4_file_write: { caps: ['fs'], faults: ['io'] },
  r4_file_exists: { caps: ['fs'], faults: ['io'] },
  r4_mkdir: { caps: ['fs'], faults: ['io'] },
  r4_rmdir: { caps: ['fs'], faults: ['io'] },
  r4_unlink: { caps: ['fs'], faults: ['io'] },

  // Network capability
  r4_tcp_listen: { caps: ['net'], faults: ['io'] },
  r4_tcp_local_port: { caps: ['net'], faults: ['io'] },
  r4_tcp_accept: { caps: ['net'], faults: ['io'] },
  r4_tcp_connect_loopback: { caps: ['net'], faults: ['io'] },
  r4_tcp_send: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_tcp_recv: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_tcp_close: { caps: ['net'], faults: ['io'] },

  // Clock / timing capability
  r4_clock_ms: { caps: ['clock'], faults: [] },
  r4_sleep_ms: { caps: ['clock'], faults: ['bounds'] },

  // Environment / process arguments capability
  r4_argc: { caps: ['env'], faults: [] },
  r4_argv: { caps: ['env'], faults: ['bounds'] },
  r4_env: { caps: ['env'], faults: ['bounds'] },

  // Standard stream I/O capability
  r4_print_h: { caps: ['io'], faults: ['io', 'bounds'] },
  r4_eprint_h: { caps: ['io'], faults: ['io', 'bounds'] },
  r4_read: { caps: ['io'], faults: ['io'] },
  r4_write: { caps: ['io'], faults: ['io', 'bounds'] },
  runelle_read: { caps: ['io'], faults: ['io'] },
  runelle_write: { caps: ['io'], faults: ['io', 'bounds'] },

  // Media / audio / framebuffer capability
  r4_wav_write_pcm16: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_fb_create: { caps: ['media'], faults: ['bounds'] },
  r4_fb_set_pixel: { caps: ['media'], faults: ['bounds'] },
  r4_fb_get_pixel: { caps: ['media'], faults: ['bounds'] },
  r4_fb_fill_rect: { caps: ['media'], faults: ['bounds'] },
  r4_fb_write_ppm: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_sdl_available: { caps: ['media'], faults: [] },

  // Process control capability
  runelle_abort: { caps: ['proc'], faults: ['abort'] },

  // Managed heap & cell backing capability
  r4_alloc: { caps: ['heap'], faults: ['bounds'] },
  r4_realloc: { caps: ['heap'], faults: ['bounds'] },
  r4_free: { caps: ['heap'], faults: ['bounds'] },
  r4_str_lit: { caps: ['heap'], faults: ['bounds'] },
  r4_len: { caps: ['heap'], faults: ['bounds'] },
  r4_get8: { caps: ['heap'], faults: ['bounds'] },
  r4_set8: { caps: ['heap'], faults: ['bounds'] },
  r4_get32: { caps: ['heap'], faults: ['bounds'] },
  r4_set32: { caps: ['heap'], faults: ['bounds'] },
  r4_copy: { caps: ['heap'], faults: ['bounds'] },
  r4_get: { caps: ['heap'], faults: ['bounds'] },
  r4_put: { caps: ['heap'], faults: ['bounds'] },
  runelle_get: { caps: ['heap'], faults: ['bounds'] },
  runelle_put: { caps: ['heap'], faults: ['bounds'] },

  // Concurrency / OS threading capability (runtime-stage4-concurrency.c)
  r4_thread_is_worker: { caps: ['thread'], faults: [] },
  r4_thread_task_id: { caps: ['thread'], faults: [] },
  r4_thread_task_arg: { caps: ['thread'], faults: [] },
  r4_thread_spawn: { caps: ['thread'], faults: ['io'] },
  r4_thread_join: { caps: ['thread'], faults: ['bounds'] },
  r4_thread_cpu_count: { caps: ['thread'], faults: [] },
  r4_thread_yield: { caps: ['thread'], faults: [] },
  r4_atomic_new: { caps: ['thread'], faults: ['bounds'] },
  r4_atomic_load: { caps: ['thread'], faults: ['bounds'] },
  r4_atomic_store: { caps: ['thread'], faults: ['bounds'] },
  r4_atomic_add: { caps: ['thread'], faults: ['bounds', 'overflow'] },
  r4_atomic_cas: { caps: ['thread'], faults: ['bounds'] },
  r4_atomic_free: { caps: ['thread'], faults: ['bounds'] },
  r4_mutex_new: { caps: ['thread'], faults: ['bounds'] },
  r4_mutex_lock: { caps: ['thread'], faults: ['bounds'] },
  r4_mutex_unlock: { caps: ['thread'], faults: ['bounds'] },
  r4_mutex_free: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_new: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_send: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_try_send: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_recv_into: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_try_recv_into: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_recv: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_close: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_len: { caps: ['thread'], faults: ['bounds'] },
  r4_chan_free: { caps: ['thread'], faults: ['bounds'] },
  r4_pool_new: { caps: ['thread'], faults: ['bounds'] },
  r4_pool_submit: { caps: ['thread'], faults: ['bounds'] },
  r4_pool_wait_all: { caps: ['thread'], faults: ['bounds'] },
  r4_pool_result: { caps: ['thread'], faults: ['bounds'] },
  r4_pool_free: { caps: ['thread'], faults: ['bounds'] },

  // Process execution & cleanup capability (runtime-stage4-cli.c)
  r4_proc_run: { caps: ['proc'], faults: ['io', 'bounds'] },
  r4_proc_unlink: { caps: ['fs'], faults: ['io', 'bounds'] },

  // Portable non-blocking event loop & timers (runtime-stage4-eventloop.c)
  r4_ev_new: { caps: ['net'], faults: ['io'] },
  r4_ev_free: { caps: ['net'], faults: ['bounds'] },
  r4_ev_tcp_listen: { caps: ['net'], faults: ['io'] },
  r4_ev_tcp_local_port: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_tcp_accept: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_tcp_connect: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_watch: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_unwatch: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_poll: { caps: ['clock', 'net'], faults: ['io', 'bounds'] },
  r4_ev_event_count: { caps: ['net'], faults: ['bounds'] },
  r4_ev_event_fd: { caps: ['net'], faults: ['bounds'] },
  r4_ev_event_kind: { caps: ['net'], faults: ['bounds'] },
  r4_ev_event_tag: { caps: ['net'], faults: ['bounds'] },
  r4_ev_read: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_write: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_close: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_timer_add: { caps: ['clock'], faults: ['bounds'] },
  r4_ev_timer_cancel: { caps: ['clock'], faults: ['bounds'] },
  r4_ev_now_ms: { caps: ['clock'], faults: [] },

  // Checked IEEE-754 f64 handle arithmetic (runtime-stage4-fast.c / runtime-stage4-agent.c)
  r4_f64_new: { caps: ['heap'], faults: ['bounds'] },
  r4_f64_from_i32: { caps: ['heap'], faults: ['bounds'] },
  r4_f64_to_i32: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_f64_get: { caps: ['heap'], faults: ['bounds'] },
  r4_f64_set: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_f64_add: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_f64_sub: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_f64_mul: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_f64_div: { caps: ['heap'], faults: ['bounds', 'div0', 'overflow'] },
  r4_f64_sqrt: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_f64_lt: { caps: ['heap'], faults: ['bounds'] },
  r4_f64_eq: { caps: ['heap'], faults: ['bounds'] },
  r4_f64_free: { caps: ['heap'], faults: ['bounds'] },

  // Dynamic CUDA Driver API offload (runtime-stage4-cuda.c)
  r4_cuda_available: { caps: ['media'], faults: [] },
  r4_cuda_device_name: { caps: ['media'], faults: ['bounds'] },
  r4_cuda_compute_cap: { caps: ['media'], faults: ['bounds'] },
  r4_cuda_init: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_shutdown: { caps: ['media'], faults: ['io'] },
  r4_cuda_alloc: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_free: { caps: ['media'], faults: ['bounds'] },
  r4_cuda_htod: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_dtoh: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_load_ptx: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_unload_mod: { caps: ['media'], faults: ['bounds'] },
  r4_cuda_launch_q8_matvec: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_launch_rmsnorm: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_launch_softmax: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_sync: { caps: ['media'], faults: ['io'] },

  // Cross-platform 2D framebuffer GUI & PCM audio (runtime-stage4-gui.c)
  r4_gui_open: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_gui_close: { caps: ['media'], faults: ['bounds'] },
  r4_gui_clear: { caps: ['media'], faults: ['bounds'] },
  r4_gui_set_pixel: { caps: ['media'], faults: ['bounds'] },
  r4_gui_get_pixel: { caps: ['media'], faults: ['bounds'] },
  r4_gui_fill_rect: { caps: ['media'], faults: ['bounds'] },
  r4_gui_draw_line: { caps: ['media'], faults: ['bounds'] },
  r4_gui_present: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_gui_poll_event: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_gui_event_type: { caps: ['media'], faults: ['bounds'] },
  r4_gui_event_key: { caps: ['media'], faults: ['bounds'] },
  r4_gui_event_x: { caps: ['media'], faults: ['bounds'] },
  r4_gui_event_y: { caps: ['media'], faults: ['bounds'] },
  r4_gui_save_ppm: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_gui_frame_hash: { caps: ['media'], faults: ['bounds'] },
  r4_audio_open: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_audio_push_i16: { caps: ['media'], faults: ['bounds'] },
  r4_audio_push_buf: { caps: ['media'], faults: ['bounds'] },
  r4_audio_flush_wav: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_audio_sample_count: { caps: ['media'], faults: ['bounds'] },
  r4_audio_close: { caps: ['media'], faults: ['bounds'] },

  // Wave 16: sys64 — checked i64/u64, IEEE-754 f32/f16/bf16/fwht256, arena, mmap, fd (runtime-stage4-sys64.c)
  r4_i64_new: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_from_i32: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_lo: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_hi: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_add: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_i64_sub: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_i64_mul: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_i64_div: { caps: ['heap'], faults: ['bounds', 'div0', 'overflow'] },
  r4_i64_rem: { caps: ['heap'], faults: ['bounds', 'div0', 'overflow'] },
  r4_i64_cmp: { caps: ['heap'], faults: ['bounds'] },
  r4_u64_cmp: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_and: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_or: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_xor: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_shl: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_shr: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_sar: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_to_hex: { caps: ['heap'], faults: ['bounds'] },
  r4_i64_free: { caps: ['heap'], faults: ['bounds'] },
  r4_f32_add_bits: { caps: ['heap'], faults: ['overflow'] },
  r4_f32_sub_bits: { caps: ['heap'], faults: ['overflow'] },
  r4_f32_mul_bits: { caps: ['heap'], faults: ['overflow'] },
  r4_f32_div_bits: { caps: ['heap'], faults: ['div0', 'overflow'] },
  r4_f32_sqrt_bits: { caps: ['heap'], faults: ['overflow'] },
  r4_f16_to_f32_bits: { caps: ['heap'], faults: ['bounds'] },
  r4_bf16_to_f32_bits: { caps: ['heap'], faults: ['bounds'] },
  r4_f32_to_bf16_bits: { caps: ['heap'], faults: ['bounds'] },
  r4_f32_dot: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_f32_axpy: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_f32_fwht256: { caps: ['heap'], faults: ['bounds', 'overflow'] },
  r4_mmap_open_ro: { caps: ['fs'], faults: ['io', 'bounds'] },
  r4_mmap_size_lo: { caps: ['fs'], faults: ['bounds'] },
  r4_mmap_size_hi: { caps: ['fs'], faults: ['bounds'] },
  r4_mmap_read: { caps: ['fs', 'heap'], faults: ['io', 'bounds'] },
  r4_mmap_get8: { caps: ['fs'], faults: ['bounds'] },
  r4_mmap_get32: { caps: ['fs'], faults: ['bounds'] },
  r4_mmap_close: { caps: ['fs'], faults: ['bounds'] },
  r4_fd_open: { caps: ['fs'], faults: ['io', 'bounds'] },
  r4_fd_size_lo: { caps: ['fs'], faults: ['bounds'] },
  r4_fd_size_hi: { caps: ['fs'], faults: ['bounds'] },
  r4_fd_pread: { caps: ['fs', 'heap'], faults: ['io', 'bounds'] },
  r4_fd_pwrite: { caps: ['fs', 'heap'], faults: ['io', 'bounds'] },
  r4_fd_close: { caps: ['fs'], faults: ['bounds'] },
  r4_arena_new: { caps: ['heap'], faults: ['bounds'] },
  r4_arena_size_lo: { caps: ['heap'], faults: ['bounds'] },
  r4_arena_size_hi: { caps: ['heap'], faults: ['bounds'] },
  r4_arena_read: { caps: ['heap'], faults: ['bounds'] },
  r4_arena_write: { caps: ['heap'], faults: ['bounds'] },
  r4_arena_free: { caps: ['heap'], faults: ['bounds'] },

  // Wave 16: durable — CSPRNG, fsync/dir_sync, flock, atomic rename, unix clock (runtime-stage4-durable.c)
  r4_rand_bytes: { caps: ['env', 'heap'], faults: ['io', 'bounds'] },
  r4_fsync: { caps: ['fs'], faults: ['io', 'bounds'] },
  r4_dir_sync: { caps: ['fs'], faults: ['io', 'bounds'] },
  r4_flock_try: { caps: ['fs'], faults: ['io', 'bounds'] },
  r4_flock_unlock: { caps: ['fs'], faults: ['bounds'] },
  r4_rename_atomic: { caps: ['fs'], faults: ['io', 'bounds'] },
  r4_time_unix_ms_lo: { caps: ['clock'], faults: [] },
  r4_time_unix_ms_hi: { caps: ['clock'], faults: [] },

  // Wave 16: CUDA async streams, pinned RAM & graphs (runtime-stage4-cuda.c)
  r4_cuda_stream_create: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_stream_sync: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_stream_destroy: { caps: ['media'], faults: ['bounds'] },
  r4_cuda_host_alloc_pinned: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_host_free_pinned: { caps: ['media'], faults: ['bounds'] },
  r4_cuda_htod_async: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_dtoh_async: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_graph_begin_capture: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_graph_end_launch: { caps: ['media'], faults: ['io', 'bounds'] },
  r4_cuda_graph_free: { caps: ['media'], faults: ['bounds'] },

  // Wave 16: event-loop UDP & GUI window flags / BGRA readback
  r4_ev_udp_bind: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_udp_local_port: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_udp_send: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_udp_recv: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_ev_udp_close: { caps: ['net'], faults: ['io', 'bounds'] },
  r4_gui_set_flags: { caps: ['media'], faults: ['bounds'] },
  r4_gui_copy_bgra: { caps: ['media'], faults: ['bounds'] },

  // Wave 16: sandboxed process tree & host sys telemetry (runtime-stage4-sandbox.c)
  r4_sb_run: { caps: ['proc', 'fs', 'clock', 'heap'], faults: ['io', 'bounds'] },
  r4_sys_list_dir: { caps: ['fs', 'heap'], faults: ['io', 'bounds'] },
  r4_sys_stat_size: { caps: ['fs'], faults: ['io', 'bounds'] },
  r4_sys_is_dir: { caps: ['fs'], faults: ['io', 'bounds'] },
  r4_sys_cpu_count: { caps: ['env'], faults: [] },
  r4_sys_mem_total_mb: { caps: ['env'], faults: [] },
  r4_sys_mem_avail_mb: { caps: ['env'], faults: [] },
  r4_sys_pid: { caps: ['env'], faults: [] },
  r4_sys_os_id: { caps: ['env'], faults: [] },
  r4_sys_arch_id: { caps: ['env'], faults: [] },

  // Stage-6 / Runelle 2.0 virtual heap, strings, stdio, OS, and MT concurrency (runtime-stage6-vheap.c)
  r6_alloc: { caps: ['heap'], faults: ['bounds'] },
  r6_realloc: { caps: ['heap'], faults: ['bounds'] },
  r6_free: { caps: ['heap'], faults: ['bounds'] },
  r6_len: { caps: ['heap'], faults: ['bounds'] },
  r6_copy: { caps: ['heap'], faults: ['bounds'] },
  r6_get8: { caps: ['heap'], faults: ['bounds'] },
  r6_set8: { caps: ['heap'], faults: ['bounds'] },
  r6_get32: { caps: ['heap'], faults: ['bounds'] },
  r6_set32: { caps: ['heap'], faults: ['bounds'] },
  r6_get64: { caps: ['heap'], faults: ['bounds'] },
  r6_set64: { caps: ['heap'], faults: ['bounds'] },
  r6_getf32: { caps: ['heap'], faults: ['bounds'] },
  r6_setf32: { caps: ['heap'], faults: ['bounds'] },
  r6_getf64: { caps: ['heap'], faults: ['bounds'] },
  r6_setf64: { caps: ['heap'], faults: ['bounds'] },
  r6_tether_enter: { caps: ['heap'], faults: ['bounds'] },
  r6_tether_ptr: { caps: ['heap'], faults: ['bounds'] },
  r6_tether_exit: { caps: ['heap'], faults: ['bounds'] },
  r6_region_enter: { caps: ['heap'], faults: [] },
  r6_region_alloc: { caps: ['heap'], faults: ['bounds'] },
  r6_region_alloc_u64: { caps: ['heap'], faults: ['bounds'] },
  r6_region_exit: { caps: ['heap'], faults: ['bounds'] },
  r6_vheap_live_bytes: { caps: ['heap'], faults: [] },
  r6_vheap_live_handles: { caps: ['heap'], faults: [] },
  r6_vheap_alloc_count: { caps: ['heap'], faults: [] },
  r6_root_set: { caps: ['heap'], faults: ['bounds'] },
  r6_root_get: { caps: ['heap'], faults: [] },
  r6_sget: { caps: ['heap'], faults: ['bounds'] },
  r6_sput: { caps: ['heap'], faults: ['bounds'] },
  r6_svc_push: { caps: [], faults: ['bounds'] },
  r6_svc_pop: { caps: [], faults: ['bounds'] },
  r6_svc_get: { caps: [], faults: ['bounds'] },
  r6_str_from_ro: { caps: ['heap'], faults: ['bounds'] },
  r6_str_eq: { caps: ['heap'], faults: ['bounds'] },
  r6_str_concat: { caps: ['heap'], faults: ['bounds'] },
  r6_print_str: { caps: ['io'], faults: ['io', 'bounds'] },
  r6_eprint_str: { caps: ['io'], faults: ['io', 'bounds'] },
  r6_read_byte: { caps: ['io'], faults: ['io'] },
  r6_write_byte: { caps: ['io'], faults: ['io'] },
  r6_write_handle: { caps: ['io'], faults: ['io', 'bounds'] },
  r6_print_u64: { caps: ['io'], faults: ['io'] },
  r6_print_i64: { caps: ['io'], faults: ['io'] },
  r6_f64_to_bits: { caps: [], faults: [] },
  r6_bits_to_f64: { caps: [], faults: [] },
  r6_argc: { caps: ['env'], faults: [] },
  r6_argv: { caps: ['env'], faults: ['bounds'] },
  r6_env: { caps: ['env'], faults: ['bounds'] },
  r6_file_read: { caps: ['fs'], faults: ['io', 'bounds'] },
  r6_file_write: { caps: ['fs'], faults: ['io', 'bounds'] },
  r6_file_exists: { caps: ['fs'], faults: ['io', 'bounds'] },
  r6_mkdir: { caps: ['fs'], faults: ['io', 'bounds'] },
  r6_file_mtime_ns: { caps: ['fs'], faults: ['io', 'bounds'] },
  r6_clock_ns: { caps: ['clock'], faults: [] },
  r6_sleep_ms: { caps: ['clock'], faults: ['bounds'] },
  r6_spawn_wait: { caps: ['proc'], faults: ['io', 'bounds'] },
  r6_abort: { caps: ['proc'], faults: ['abort'] },
  r6_thread_spawn: { caps: ['thread'], faults: ['io'] },
  r6_thread_join: { caps: ['thread'], faults: ['bounds'] },
  r6_thread_id: { caps: ['thread'], faults: [] },
  r6_cpu_count: { caps: ['thread'], faults: [] },
  r6_yield: { caps: ['thread'], faults: [] },
  r6_atomic_new: { caps: ['thread'], faults: ['bounds'] },
  r6_atomic_free: { caps: ['thread'], faults: ['bounds'] },
  r6_atomic_load: { caps: ['thread'], faults: ['bounds'] },
  r6_atomic_store: { caps: ['thread'], faults: ['bounds'] },
  r6_atomic_add: { caps: ['thread'], faults: ['bounds', 'overflow'] },
  r6_atomic_cas: { caps: ['thread'], faults: ['bounds'] },
  r6_mutex_new: { caps: ['thread'], faults: ['bounds'] },
  r6_mutex_lock: { caps: ['thread'], faults: ['bounds'] },
  r6_mutex_unlock: { caps: ['thread'], faults: ['bounds'] },
  r6_mutex_free: { caps: ['thread'], faults: ['bounds'] },
  r6_chan_new: { caps: ['thread'], faults: ['bounds'] },
  r6_chan_send: { caps: ['thread'], faults: ['bounds'] },
  r6_chan_recv: { caps: ['thread'], faults: ['bounds'] },
  r6_chan_recv_ok: { caps: ['thread'], faults: ['bounds'] },
  r6_chan_close: { caps: ['thread'], faults: ['bounds'] },
  r6_chan_free: { caps: ['thread'], faults: ['bounds'] },
});

const PREFIX_EXTERN_EFFECTS = Object.freeze([
  ['r4_file_', { caps: ['fs'], faults: ['io'] }],
  ['r4_fs_', { caps: ['fs'], faults: ['io'] }],
  ['r4_dir_', { caps: ['fs'], faults: ['io'] }],
  ['r4_mmap_', { caps: ['fs'], faults: ['io', 'bounds'] }],
  ['r4_fd_', { caps: ['fs'], faults: ['io', 'bounds'] }],
  ['r4_flock_', { caps: ['fs'], faults: ['io', 'bounds'] }],
  ['r4_rename_', { caps: ['fs'], faults: ['io', 'bounds'] }],
  ['r4_tcp_', { caps: ['net'], faults: ['io'] }],
  ['r4_net_', { caps: ['net'], faults: ['io'] }],
  ['r4_tls_', { caps: ['net'], faults: ['io'] }],
  ['r4_udp_', { caps: ['net'], faults: ['io'] }],
  ['r4_http_', { caps: ['net'], faults: ['io'] }],
  ['r4_dns_', { caps: ['net'], faults: ['io'] }],
  ['r4_poll_', { caps: ['net'], faults: ['io'] }],
  ['r4_ev_', { caps: ['net'], faults: ['io', 'bounds'] }],
  ['r4_clock_', { caps: ['clock'], faults: [] }],
  ['r4_sleep_', { caps: ['clock'], faults: ['bounds'] }],
  ['r4_time_', { caps: ['clock'], faults: [] }],
  ['r4_env_', { caps: ['env'], faults: ['bounds'] }],
  ['r4_rand_', { caps: ['env', 'heap'], faults: ['io', 'bounds'] }],
  ['r4_sys_', { caps: ['env'], faults: [] }],
  ['r4_io_', { caps: ['io'], faults: ['io'] }],
  ['r4_print_', { caps: ['io'], faults: ['io'] }],
  ['r4_eprint_', { caps: ['io'], faults: ['io'] }],
  ['r4_stdin_', { caps: ['io'], faults: ['io'] }],
  ['r4_stdout_', { caps: ['io'], faults: ['io'] }],
  ['r4_stderr_', { caps: ['io'], faults: ['io'] }],
  ['r4_wav_', { caps: ['media'], faults: ['io', 'bounds'] }],
  ['r4_fb_', { caps: ['media'], faults: ['bounds'] }],
  ['r4_sdl_', { caps: ['media'], faults: [] }],
  ['r4_media_', { caps: ['media'], faults: ['bounds'] }],
  ['r4_cuda_', { caps: ['media'], faults: ['io', 'bounds'] }],
  ['r4_gui_', { caps: ['media'], faults: ['io', 'bounds'] }],
  ['r4_audio_', { caps: ['media'], faults: ['io', 'bounds'] }],
  ['r4_gfx_', { caps: ['media'], faults: ['bounds'] }],
  ['r4_proc_', { caps: ['proc'], faults: ['io'] }],
  ['r4_exec_', { caps: ['proc'], faults: ['io'] }],
  ['r4_spawn_', { caps: ['proc'], faults: ['io'] }],
  ['r4_sb_', { caps: ['proc', 'fs', 'clock', 'heap'], faults: ['io', 'bounds'] }],
  ['r4_thread_', { caps: ['thread'], faults: ['bounds'] }],
  ['r4_atomic_', { caps: ['thread'], faults: ['bounds'] }],
  ['r4_mutex_', { caps: ['thread'], faults: ['bounds'] }],
  ['r4_chan_', { caps: ['thread'], faults: ['bounds'] }],
  ['r4_pool_', { caps: ['thread'], faults: ['bounds'] }],
  ['r4_heap_', { caps: ['heap'], faults: ['bounds'] }],
  ['r4_mem_', { caps: ['heap'], faults: ['bounds'] }],
  ['r4_arena_', { caps: ['heap'], faults: ['bounds'] }],
  ['r4_i64_', { caps: ['heap'], faults: ['bounds', 'overflow', 'div0'] }],
  ['r4_u64_', { caps: ['heap'], faults: ['bounds'] }],
  ['r4_f32_', { caps: ['heap'], faults: ['bounds', 'overflow', 'div0'] }],
  ['r4_f16_', { caps: ['heap'], faults: ['bounds'] }],
  ['r4_bf16_', { caps: ['heap'], faults: ['bounds'] }],
  ['r4_f64_', { caps: ['heap'], faults: ['bounds', 'overflow', 'div0'] }],
  ['r4_vsys_', { caps: ['heap'], faults: ['bounds'] }],
  ['r6_file_', { caps: ['fs'], faults: ['io', 'bounds'] }],
  ['r6_clock_', { caps: ['clock'], faults: [] }],
  ['r6_sleep_', { caps: ['clock'], faults: ['bounds'] }],
  ['r6_env_', { caps: ['env'], faults: ['bounds'] }],
  ['r6_print_', { caps: ['io'], faults: ['io', 'bounds'] }],
  ['r6_eprint_', { caps: ['io'], faults: ['io', 'bounds'] }],
  ['r6_spawn_', { caps: ['proc'], faults: ['io', 'bounds'] }],
  ['r6_thread_', { caps: ['thread'], faults: ['bounds'] }],
  ['r6_atomic_', { caps: ['thread'], faults: ['bounds'] }],
  ['r6_mutex_', { caps: ['thread'], faults: ['bounds'] }],
  ['r6_chan_', { caps: ['thread'], faults: ['bounds'] }],
  ['r6_vheap_', { caps: ['heap'], faults: [] }],
  ['r6_region_', { caps: ['heap'], faults: ['bounds'] }],
  ['r6_tether_', { caps: ['heap'], faults: ['bounds'] }],
  ['r6_str_', { caps: ['heap'], faults: ['bounds'] }],
]);

const CONTROL_KEYWORDS = new Set([
  'if', 'else', 'while', 'break', 'continue', 'return', 'geis', 'match',
  'let', 'bind', 'mut', 'set', 'true', 'false', 'fn', 'art', 'extern',
  'export', 'grant', 'import', 'access', 'module', 'domain', 'program',
  'system', 'const', 'rune', 'struct', 'form', 'enum', 'aspect', 'invoke',
]);

function classifyExternSymbol(name, declaredExtern = null) {
  if (declaredExtern && (declaredExtern.pure || declaredExtern.declaredCapabilities !== null)) {
    const caps = declaredExtern.pure ? [] : [...declaredExtern.declaredCapabilities];
    const faults = declaredExtern.declaredFaults !== null
      ? [...declaredExtern.declaredFaults]
      : [];
    return { caps, faults, known: true, fromAnnotation: true };
  }
  if (Object.prototype.hasOwnProperty.call(EXACT_EXTERN_EFFECTS, name)) {
    const entry = EXACT_EXTERN_EFFECTS[name];
    return { caps: [...entry.caps], faults: [...entry.faults], known: true, fromAnnotation: false };
  }
  for (const [prefix, entry] of PREFIX_EXTERN_EFFECTS) {
    if (name.startsWith(prefix)) {
      return { caps: [...entry.caps], faults: [...entry.faults], known: true, fromAnnotation: false };
    }
  }
  return { caps: ['unknown'], faults: ['io'], known: false, fromAnnotation: false };
}

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function isHexDigit(ch) {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

function tokenize(source, filePath) {
  const tokens = [];
  const errors = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const n = source.length;

  const advance = () => {
    const ch = source[i++];
    if (ch === '\n') {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
    return ch;
  };

  while (i < n) {
    const ch = source[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }

    // Line comment (capture pragmas)
    if (ch === '/' && i + 1 < n && source[i + 1] === '/') {
      const startLine = line;
      const startCol = col;
      let raw = '';
      while (i < n && source[i] !== '\n') {
        raw += advance();
      }
      if (/^\/\/\s*@/.test(raw)) {
        tokens.push({ kind: 'pragma', value: raw, line: startLine, col: startCol });
      }
      continue;
    }

    // Block comment
    if (ch === '/' && i + 1 < n && source[i + 1] === '*') {
      const startLine = line;
      const startCol = col;
      advance();
      advance();
      let closed = false;
      while (i < n) {
        if (source[i] === '*' && i + 1 < n && source[i + 1] === '/') {
          advance();
          advance();
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) {
        errors.push({
          file: filePath,
          line: startLine,
          col: startCol,
          message: 'Unterminated block comment',
        });
      }
      continue;
    }

    // String literal
    if (ch === '"') {
      const startLine = line;
      const startCol = col;
      advance();
      let val = '';
      let closed = false;
      while (i < n) {
        const c = advance();
        if (c === '"') {
          closed = true;
          break;
        }
        if (c === '\\') {
          if (i >= n) break;
          const esc = advance();
          val += '\\' + esc;
        } else {
          val += c;
        }
      }
      if (!closed) {
        errors.push({
          file: filePath,
          line: startLine,
          col: startCol,
          message: 'Unterminated string literal',
        });
      }
      tokens.push({ kind: 'string', value: val, line: startLine, col: startCol });
      continue;
    }

    // Char literal
    if (ch === '\'') {
      const startLine = line;
      const startCol = col;
      advance();
      let val = '';
      if (i < n && source[i] === '\\') {
        val += advance();
        if (i < n) val += advance();
      } else if (i < n) {
        val += advance();
      }
      if (i < n && source[i] === '\'') {
        advance();
      } else {
        errors.push({
          file: filePath,
          line: startLine,
          col: startCol,
          message: 'Unterminated char literal',
        });
      }
      tokens.push({ kind: 'char', value: val, line: startLine, col: startCol });
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      const startLine = line;
      const startCol = col;
      let val = '';
      while (i < n && isIdentPart(source[i])) {
        val += advance();
      }
      tokens.push({ kind: 'ident', value: val, line: startLine, col: startCol });
      continue;
    }

    // Number literal (hex or decimal)
    if (isDigit(ch)) {
      const startLine = line;
      const startCol = col;
      let val = '';
      if (ch === '0' && i + 1 < n && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        val += advance();
        val += advance();
        while (i < n && isHexDigit(source[i])) {
          val += advance();
        }
      } else {
        while (i < n && isDigit(source[i])) {
          val += advance();
        }
      }
      tokens.push({ kind: 'number', value: val, line: startLine, col: startCol });
      continue;
    }

    // Two-character operators
    const startLine = line;
    const startCol = col;
    const two = i + 1 < n ? ch + source[i + 1] : '';
    if (
      two === '->' || two === '=>' || two === '::' || two === '==' ||
      two === '!=' || two === '<=' || two === '>=' || two === '&&' ||
      two === '||' || two === '<<' || two === '>>'
    ) {
      advance();
      advance();
      tokens.push({ kind: 'punct', value: two, line: startLine, col: startCol });
      continue;
    }

    // Single-character punctuation
    advance();
    tokens.push({ kind: 'punct', value: ch, line: startLine, col: startCol });
  }

  tokens.push({ kind: 'eof', value: '', line, col });
  return { tokens, errors };
}

function emptyAnnotationState() {
  return {
    pure: false,
    pureLine: null,
    declaredCapabilities: null,
    declaredFaults: null,
    lines: [],
  };
}

function hasAnnotation(ann) {
  return ann.pure || ann.declaredCapabilities !== null || ann.declaredFaults !== null;
}

function parsePragmaToken(tok, ann, filePath, errors) {
  const m = /^\/\/\s*@([a-zA-Z_][a-zA-Z0-9_-]*)(.*)$/.exec(tok.value);
  if (!m) {
    errors.push({
      file: filePath,
      line: tok.line,
      col: tok.col,
      message: `Malformed annotation pragma: ${tok.value}`,
    });
    return;
  }

  const tag = m[1].toLowerCase();
  // Strip any inline trailing comment starting with `//` or `#`
  const restRaw = m[2].replace(/(\/\/|#).*$/, '').trim();
  const items = restRaw.length > 0
    ? restRaw.split(/[,\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
    : [];

  if (tag === 'pure' || tag === 'still') {
    if (items.length > 0) {
      errors.push({
        file: filePath,
        line: tok.line,
        col: tok.col,
        message: `//@${tag} does not accept arguments (got: ${items.join(', ')})`,
      });
      return;
    }
    if (ann.declaredCapabilities !== null && ann.declaredCapabilities.size > 0) {
      errors.push({
        file: filePath,
        line: tok.line,
        col: tok.col,
        message: `Contradictory annotation: //@${tag} cannot be combined with non-empty //@needs or //@invokes`,
      });
      return;
    }
    ann.pure = true;
    ann.pureLine = tok.line;
    ann.lines.push(tok.line);
    return;
  }

  if (tag === 'needs' || tag === 'invokes') {
    if (items.length === 0) {
      errors.push({
        file: filePath,
        line: tok.line,
        col: tok.col,
        message: `//@${tag} requires at least one capability name (or 'none')`,
      });
      return;
    }
    if (ann.declaredCapabilities === null) {
      ann.declaredCapabilities = new Set();
    }
    for (const item of items) {
      if (item === 'none') {
        if (items.length > 1) {
          errors.push({
            file: filePath,
            line: tok.line,
            col: tok.col,
            message: `//@${tag} 'none' cannot be combined with other capabilities`,
          });
        }
        continue;
      }
      if (!VALID_CAPABILITY_SET.has(item)) {
        errors.push({
          file: filePath,
          line: tok.line,
          col: tok.col,
          message: `Unknown capability '${item}' in //@${tag} (valid: ${VALID_CAPABILITIES.join(', ')})`,
        });
        continue;
      }
      if (ann.pure) {
        errors.push({
          file: filePath,
          line: tok.line,
          col: tok.col,
          message: `Contradictory annotation: //@${tag} '${item}' cannot be combined with //@pure`,
        });
        continue;
      }
      ann.declaredCapabilities.add(item);
    }
    ann.lines.push(tok.line);
    return;
  }

  if (tag === 'fails' || tag === 'faults') {
    if (items.length === 0) {
      errors.push({
        file: filePath,
        line: tok.line,
        col: tok.col,
        message: `//@${tag} requires at least one fault name (or 'none')`,
      });
      return;
    }
    if (ann.declaredFaults === null) {
      ann.declaredFaults = new Set();
    }
    for (const item of items) {
      if (item === 'none') {
        if (items.length > 1) {
          errors.push({
            file: filePath,
            line: tok.line,
            col: tok.col,
            message: `//@${tag} 'none' cannot be combined with other faults`,
          });
        }
        continue;
      }
      if (!VALID_FAULT_SET.has(item)) {
        errors.push({
          file: filePath,
          line: tok.line,
          col: tok.col,
          message: `Unknown fault '${item}' in //@${tag} (valid: ${VALID_FAULTS.join(', ')})`,
        });
        continue;
      }
      ann.declaredFaults.add(item);
    }
    ann.lines.push(tok.line);
    return;
  }

  errors.push({
    file: filePath,
    line: tok.line,
    col: tok.col,
    message: `Unknown annotation directive '//@${tag}' (expected @pure, @still, @needs, @invokes, @fails, or @faults)`,
  });
}

function parseFile(filePath, source) {
  const { tokens, errors } = tokenize(source, filePath);
  const functions = [];
  const externs = [];
  const imports = [];
  const modulesDeclared = [];
  const structs = new Set();
  const enums = new Map(); // enumName -> Set(variantName)
  const enumVariants = new Set();
  const moduleCeilings = new Map(); // modKey -> { pure, declaredCapabilities, declaredFaults, file, line }

  let pos = 0;
  let currentMod = null;
  let pendingAnn = emptyAnnotationState();

  const peek = (offset = 0) => tokens[Math.min(pos + offset, tokens.length - 1)];
  const next = () => tokens[Math.min(pos++, tokens.length - 1)];

  const skipType = () => {
    if (peek().kind !== 'ident') return;
    next();
    if (peek().kind === 'punct' && (peek().value === '.' || peek().value === '::')) {
      next();
      if (peek().kind === 'ident') next();
    }
    if (peek().kind === 'punct' && peek().value === '<') {
      next();
      let depth = 1;
      while (depth > 0 && peek().kind !== 'eof') {
        const t = next();
        if (t.kind === 'punct' && t.value === '<') depth += 1;
        else if (t.kind === 'punct' && t.value === '>') depth -= 1;
      }
    }
  };

  const skipBalanced = (openVal, closeVal) => {
    if (!(peek().kind === 'punct' && peek().value === openVal)) return [];
    const body = [];
    const openTok = next();
    body.push(openTok);
    let depth = 1;
    while (depth > 0 && peek().kind !== 'eof') {
      const t = next();
      body.push(t);
      if (t.kind === 'punct' && t.value === openVal) depth += 1;
      else if (t.kind === 'punct' && t.value === closeVal) depth -= 1;
    }
    return body;
  };

  const consumeParams = () => {
    const params = [];
    if (!(peek().kind === 'punct' && peek().value === '(')) return params;
    next();
    while (peek().kind !== 'eof' && !(peek().kind === 'punct' && peek().value === ')')) {
      if (peek().kind === 'pragma') {
        next();
        continue;
      }
      if (peek().kind === 'ident') {
        params.push(next().value);
        if (peek().kind === 'punct' && peek().value === ':') {
          next();
          skipType();
        }
      } else {
        next();
      }
      if (peek().kind === 'punct' && peek().value === ',') next();
    }
    if (peek().kind === 'punct' && peek().value === ')') next();
    return params;
  };

  const finalizeAnn = ann => ({
    pure: ann.pure,
    pureLine: ann.pureLine,
    declaredCapabilities: ann.declaredCapabilities !== null
      ? [...ann.declaredCapabilities].sort()
      : null,
    declaredFaults: ann.declaredFaults !== null
      ? [...ann.declaredFaults].sort()
      : null,
    annotationLines: [...ann.lines],
  });

  while (peek().kind !== 'eof') {
    const t = peek();

    if (t.kind === 'pragma') {
      parsePragmaToken(next(), pendingAnn, filePath, errors);
      continue;
    }

    if (t.kind === 'punct' && t.value === ';') {
      next();
      continue;
    }

    if (t.kind === 'ident' && (t.value === 'program' || t.value === 'system')) {
      next();
      currentMod = null;
      if (hasAnnotation(pendingAnn)) {
        moduleCeilings.set('__program__', {
          ...finalizeAnn(pendingAnn),
          file: filePath,
          line: t.line,
        });
        pendingAnn = emptyAnnotationState();
      }
      if (peek().kind === 'punct' && peek().value === ';') next();
      continue;
    }

    if (t.kind === 'ident' && (t.value === 'module' || t.value === 'domain')) {
      next();
      if (peek().kind === 'ident') {
        currentMod = next().value;
        modulesDeclared.push(currentMod);
        if (hasAnnotation(pendingAnn)) {
          moduleCeilings.set(currentMod, {
            ...finalizeAnn(pendingAnn),
            file: filePath,
            line: t.line,
          });
          pendingAnn = emptyAnnotationState();
        }
      }
      if (peek().kind === 'punct' && peek().value === ';') next();
      continue;
    }

    if (t.kind === 'ident' && (t.value === 'import' || t.value === 'access')) {
      const kw = next();
      if (peek().kind === 'ident') {
        const modName = next().value;
        let symName = null;
        if (peek().kind === 'punct' && (peek().value === '.' || peek().value === '::')) {
          next();
          if (peek().kind === 'ident') {
            symName = next().value;
          }
        }
        imports.push({
          file: filePath,
          line: kw.line,
          callerMod: currentMod,
          modName,
          symName,
          syntax: kw.value === 'access' ? 'spell' : 'standard',
        });
      }
      if (peek().kind === 'punct' && peek().value === ';') next();
      continue;
    }

    // Optional export / grant prefix
    let exported = false;
    let exportSpell = false;
    if (t.kind === 'ident' && (t.value === 'export' || t.value === 'grant')) {
      exported = true;
      exportSpell = t.value === 'grant';
      next();
      while (peek().kind === 'pragma') {
        parsePragmaToken(next(), pendingAnn, filePath, errors);
      }
    }

    const cur = peek();

    // extern fn / extern art
    if (cur.kind === 'ident' && cur.value === 'extern') {
      const extKw = next();
      let isSpell = exportSpell;
      if (peek().kind === 'ident' && (peek().value === 'fn' || peek().value === 'art')) {
        if (peek().value === 'art') isSpell = true;
        next();
      }
      if (peek().kind === 'ident') {
        const nameTok = next();
        const params = consumeParams();
        if (peek().kind === 'punct' && peek().value === '->') {
          next();
          skipType();
        }
        if (peek().kind === 'punct' && peek().value === ';') next();
        const ann = finalizeAnn(pendingAnn);
        pendingAnn = emptyAnnotationState();
        externs.push({
          name: nameTok.value,
          module: currentMod,
          file: filePath,
          line: nameTok.line,
          col: nameTok.col,
          paramCount: params.length,
          syntax: isSpell ? 'spell' : 'standard',
          ...ann,
        });
      } else {
        errors.push({
          file: filePath,
          line: extKw.line,
          col: extKw.col,
          message: 'Expected identifier after extern declaration',
        });
        pendingAnn = emptyAnnotationState();
      }
      continue;
    }

    // fn / art
    if (cur.kind === 'ident' && (cur.value === 'fn' || cur.value === 'art')) {
      const fnKw = next();
      const isSpell = exportSpell || fnKw.value === 'art';
      if (peek().kind === 'ident') {
        const nameTok = next();
        const params = consumeParams();
        if (peek().kind === 'punct' && peek().value === '->') {
          next();
          skipType();
        }
        const bodyTokens = skipBalanced('{', '}');
        const ann = finalizeAnn(pendingAnn);
        pendingAnn = emptyAnnotationState();
        functions.push({
          name: nameTok.value,
          module: currentMod,
          id: currentMod ? `${currentMod}::${nameTok.value}` : nameTok.value,
          file: filePath,
          line: nameTok.line,
          col: nameTok.col,
          params,
          exported,
          syntax: isSpell ? 'spell' : 'standard',
          bodyTokens,
          ...ann,
        });
      } else {
        errors.push({
          file: filePath,
          line: fnKw.line,
          col: fnKw.col,
          message: `Expected function name after '${fnKw.value}'`,
        });
        pendingAnn = emptyAnnotationState();
      }
      continue;
    }

    // const / rune
    if (cur.kind === 'ident' && (cur.value === 'const' || cur.value === 'rune')) {
      if (hasAnnotation(pendingAnn)) {
        errors.push({
          file: filePath,
          line: cur.line,
          col: cur.col,
          message: `Capability/fault annotations cannot attach to '${cur.value}' declarations`,
        });
        pendingAnn = emptyAnnotationState();
      }
      next();
      if (peek().kind === 'ident') next();
      if (peek().kind === 'punct' && peek().value === ':') {
        next();
        skipType();
      }
      if (peek().kind === 'punct' && peek().value === '=') {
        next();
        let parenDepth = 0;
        while (peek().kind !== 'eof') {
          const ct = peek();
          if (ct.kind === 'punct' && ct.value === '(') {
            parenDepth += 1;
            next();
            continue;
          }
          if (ct.kind === 'punct' && ct.value === ')') {
            if (parenDepth > 0) parenDepth -= 1;
            next();
            continue;
          }
          if (parenDepth === 0) {
            if (ct.kind === 'punct' && ct.value === ';') {
              next();
              break;
            }
            if (ct.kind === 'pragma') break;
            if (
              ct.kind === 'ident' &&
              (
                ct.value === 'fn' || ct.value === 'art' || ct.value === 'extern' ||
                ct.value === 'export' || ct.value === 'grant' || ct.value === 'const' ||
                ct.value === 'rune' || ct.value === 'struct' || ct.value === 'form' ||
                ct.value === 'enum' || ct.value === 'aspect' || ct.value === 'module' ||
                ct.value === 'domain' || ct.value === 'program' || ct.value === 'system' ||
                ct.value === 'import' || ct.value === 'access'
              )
            ) {
              break;
            }
          }
          next();
        }
      }
      continue;
    }

    // struct / form
    if (cur.kind === 'ident' && (cur.value === 'struct' || cur.value === 'form')) {
      if (hasAnnotation(pendingAnn)) {
        errors.push({
          file: filePath,
          line: cur.line,
          col: cur.col,
          message: `Capability/fault annotations cannot attach to '${cur.value}' declarations`,
        });
        pendingAnn = emptyAnnotationState();
      }
      next();
      if (peek().kind === 'ident') {
        structs.add(next().value);
      }
      if (peek().kind === 'punct' && peek().value === '{') {
        skipBalanced('{', '}');
      } else if (peek().kind === 'punct' && peek().value === '(') {
        skipBalanced('(', ')');
      }
      if (peek().kind === 'punct' && peek().value === ';') next();
      continue;
    }

    // enum / aspect
    if (cur.kind === 'ident' && (cur.value === 'enum' || cur.value === 'aspect')) {
      if (hasAnnotation(pendingAnn)) {
        errors.push({
          file: filePath,
          line: cur.line,
          col: cur.col,
          message: `Capability/fault annotations cannot attach to '${cur.value}' declarations`,
        });
        pendingAnn = emptyAnnotationState();
      }
      next();
      let enumName = null;
      if (peek().kind === 'ident') {
        enumName = next().value;
      }
      const variants = new Set();
      if (peek().kind === 'punct' && peek().value === '{') {
        next();
        while (peek().kind !== 'eof' && !(peek().kind === 'punct' && peek().value === '}')) {
          if (peek().kind === 'ident') {
            const vname = next().value;
            variants.add(vname);
            enumVariants.add(vname);
            if (peek().kind === 'punct' && peek().value === '(') {
              skipBalanced('(', ')');
            }
          } else {
            next();
          }
          if (peek().kind === 'punct' && (peek().value === ',' || peek().value === ';')) next();
        }
        if (peek().kind === 'punct' && peek().value === '}') next();
      }
      if (enumName) enums.set(enumName, variants);
      if (peek().kind === 'punct' && peek().value === ';') next();
      continue;
    }

    // Unrecognized token at top level; advance safely
    next();
  }

  if (hasAnnotation(pendingAnn)) {
    const line = pendingAnn.lines[0] || 1;
    errors.push({
      file: filePath,
      line,
      col: 1,
      message: 'Dangling capability/fault annotation at end of file without a following declaration',
    });
  }

  return {
    file: filePath,
    functions,
    externs,
    imports,
    modulesDeclared,
    structs,
    enums,
    enumVariants,
    moduleCeilings,
    errors,
  };
}

function isValueEndingToken(tok) {
  if (!tok) return false;
  if (tok.kind === 'number' || tok.kind === 'string' || tok.kind === 'char') return true;
  if (tok.kind === 'ident') {
    return !CONTROL_KEYWORDS.has(tok.value) || tok.value === 'true' || tok.value === 'false';
  }
  if (tok.kind === 'punct') {
    return tok.value === ')' || tok.value === '}' || tok.value === ']';
  }
  return false;
}

function analyzeFunctionBody(fn, allStructs, allEnums, allEnumVariants) {
  const toks = fn.bodyTokens;
  const calls = [];
  const directFaults = new Map(); // fault -> { line, reason }
  const recordFault = (fault, line, reason) => {
    if (!directFaults.has(fault)) {
      directFaults.set(fault, { line, reason });
    }
  };

  const locals = new Set(fn.params);

  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    const prev = i > 0 ? toks[i - 1] : null;
    const nextTok = i + 1 < toks.length ? toks[i + 1] : null;

    // Track local declarations (`let [mut] x`, `bind [mut] x`)
    if (t.kind === 'ident' && (t.value === 'let' || t.value === 'bind')) {
      let j = i + 1;
      if (j < toks.length && toks[j].kind === 'ident' && toks[j].value === 'mut') j += 1;
      if (j < toks.length && toks[j].kind === 'ident') {
        locals.add(toks[j].value);
      }
      i += 1;
      continue;
    }

    // Track `geis` contract assertions
    if (t.kind === 'ident' && t.value === 'geis') {
      recordFault('geis', t.line, 'geis contract assertion');
      i += 1;
      continue;
    }

    // Track `match` exhaustiveness (non-wildcard match can trap exit 2)
    if (t.kind === 'ident' && t.value === 'match') {
      let j = i + 1;
      while (j < toks.length && !(toks[j].kind === 'punct' && toks[j].value === '{')) {
        j += 1;
      }
      if (j < toks.length && toks[j].kind === 'punct' && toks[j].value === '{') {
        let depth = 1;
        let k = j + 1;
        let hasWildcard = false;
        while (k < toks.length && depth > 0) {
          const mt = toks[k];
          if (mt.kind === 'punct' && mt.value === '{') depth += 1;
          else if (mt.kind === 'punct' && mt.value === '}') depth -= 1;
          else if (
            depth === 1 &&
            mt.kind === 'ident' &&
            mt.value === '_' &&
            k + 1 < toks.length &&
            toks[k + 1].kind === 'punct' &&
            toks[k + 1].value === '=>'
          ) {
            hasWildcard = true;
          }
          k += 1;
        }
        if (!hasWildcard) {
          recordFault('bounds', t.line, 'match without wildcard arm');
        }
      }
      i += 1;
      continue;
    }

    // Track checked arithmetic faults
    if (t.kind === 'punct') {
      if (t.value === '+' || t.value === '*') {
        recordFault('overflow', t.line, `checked '${t.value}' operator`);
      } else if (t.value === '-') {
        const isBinary = isValueEndingToken(prev);
        const isNegLiteral = !isBinary && nextTok && nextTok.kind === 'number';
        if (!isNegLiteral) {
          recordFault('overflow', t.line, isBinary ? "checked '-' operator" : "checked unary '-' operator");
        }
      } else if (t.value === '/' || t.value === '%') {
        recordFault('div0', t.line, `checked '${t.value}' operator`);
      }
      i += 1;
      continue;
    }

    // Skip `invoke` prefix (spell syntax call marker)
    if (t.kind === 'ident' && t.value === 'invoke') {
      i += 1;
      continue;
    }

    // Qualified call: `mod::fn(` or `mod.fn(`
    if (
      t.kind === 'ident' &&
      !CONTROL_KEYWORDS.has(t.value) &&
      i + 3 < toks.length &&
      toks[i + 1].kind === 'punct' &&
      (toks[i + 1].value === '::' || toks[i + 1].value === '.') &&
      toks[i + 2].kind === 'ident' &&
      toks[i + 3].kind === 'punct' &&
      toks[i + 3].value === '('
    ) {
      const qualifier = t.value;
      const targetName = toks[i + 2].value;
      const isEnumCtor = allEnums.has(qualifier) && allEnums.get(qualifier).has(targetName);
      if (!isEnumCtor) {
        calls.push({
          qualifier,
          name: targetName,
          rawName: `${qualifier}${toks[i + 1].value}${targetName}`,
          file: fn.file,
          line: t.line,
          col: t.col,
        });
      }
      i += 3;
      continue;
    }

    // Unqualified call: `name(`
    if (
      t.kind === 'ident' &&
      !CONTROL_KEYWORDS.has(t.value) &&
      nextTok &&
      nextTok.kind === 'punct' &&
      nextTok.value === '('
    ) {
      // Ensure this is not the field segment of an already-handled `a.b(`
      if (prev && prev.kind === 'punct' && (prev.value === '.' || prev.value === '::')) {
        i += 1;
        continue;
      }
      const name = t.value;
      if (PURE_BUILTINS.has(name)) {
        i += 1;
        continue;
      }
      if (OVERFLOW_BUILTINS.has(name)) {
        recordFault('overflow', t.line, `checked '${name}()' builtin`);
        i += 1;
        continue;
      }
      if (DIV0_BUILTINS.has(name)) {
        recordFault('div0', t.line, `checked '${name}()' builtin`);
        i += 1;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(RUNTIME_BUILTIN_MAP, name)) {
        calls.push({
          qualifier: null,
          name: RUNTIME_BUILTIN_MAP[name],
          rawName: name,
          builtin: true,
          file: fn.file,
          line: t.line,
          col: t.col,
        });
        i += 1;
        continue;
      }
      if (!allStructs.has(name) && !allEnumVariants.has(name) && !locals.has(name)) {
        calls.push({
          qualifier: null,
          name,
          rawName: name,
          file: fn.file,
          line: t.line,
          col: t.col,
        });
      }
    }

    i += 1;
  }

  return { calls, directFaults };
}

function analyzeSources(sourceEntries) {
  const parsedFiles = [];
  const parseErrors = [];
  const allStructs = new Set();
  const allEnums = new Map();
  const allEnumVariants = new Set();
  const allExterns = new Map(); // name -> externDecl
  const allFunctions = [];
  const fnByModName = new Map(); // `${mod}::${name}` -> fn
  const fnByName = new Map(); // name -> [fn, ...]
  const importsByFile = new Map(); // file -> Map(localSym -> { modName, symName })
  const moduleCeilings = new Map();

  for (const entry of sourceEntries) {
    const parsed = parseFile(entry.file, entry.source);
    parsedFiles.push(parsed);
    parseErrors.push(...parsed.errors);

    for (const s of parsed.structs) allStructs.add(s);
    for (const [ename, vars] of parsed.enums.entries()) {
      if (!allEnums.has(ename)) allEnums.set(ename, new Set());
      const dst = allEnums.get(ename);
      for (const v of vars) dst.add(v);
    }
    for (const v of parsed.enumVariants) allEnumVariants.add(v);
    for (const [mk, ceil] of parsed.moduleCeilings.entries()) {
      moduleCeilings.set(mk, ceil);
    }

    for (const ext of parsed.externs) {
      const prev = allExterns.get(ext.name);
      if (!prev || ext.pure || ext.declaredCapabilities !== null || ext.declaredFaults !== null) {
        allExterns.set(ext.name, ext);
      }
    }

    const impMap = new Map();
    for (const imp of parsed.imports) {
      if (imp.symName) {
        impMap.set(imp.symName, { modName: imp.modName, symName: imp.symName });
      }
    }
    importsByFile.set(entry.file, impMap);

    for (const fn of parsed.functions) {
      const idx = allFunctions.length;
      fn.index = idx;
      allFunctions.push(fn);
      const key = `${fn.module || ''}::${fn.name}`;
      fnByModName.set(key, fn);
      if (!fnByName.has(fn.name)) fnByName.set(fn.name, []);
      fnByName.get(fn.name).push(fn);
    }
  }

  // Analyze bodies and build call graph
  for (const fn of allFunctions) {
    const { calls, directFaults } = analyzeFunctionBody(fn, allStructs, allEnums, allEnumVariants);
    fn.rawCalls = calls;
    fn.directFaultReasons = directFaults;
    fn.directCaps = new Map(); // cap -> { symbol, line }
    fn.directFaults = new Map(); // fault -> { symbol, line, reason }
    for (const [fault, info] of directFaults.entries()) {
      fn.directFaults.set(fault, { symbol: info.reason, line: info.line });
    }
    fn.fnEdges = []; // { targetFn, line, rawName }
    fn.externEdges = []; // { externName, line, rawName, effect }
    fn.unresolvedCalls = [];

    const fileImports = importsByFile.get(fn.file) || new Map();

    const resolveCall = call => {
      if (call.builtin) {
        const eff = classifyExternSymbol(call.name, allExterns.get(call.name));
        return { kind: 'extern', name: call.name, effect: eff };
      }

      if (call.qualifier !== null) {
        const exact = fnByModName.get(`${call.qualifier}::${call.name}`);
        if (exact) return { kind: 'fn', fn: exact };
        return { kind: 'unresolved' };
      }

      // Match runellec4.runelle resolution order: extern -> import -> same module -> any module
      if (allExterns.has(call.name)) {
        const eff = classifyExternSymbol(call.name, allExterns.get(call.name));
        return { kind: 'extern', name: call.name, effect: eff };
      }

      if (fileImports.has(call.name)) {
        const imp = fileImports.get(call.name);
        const exact = fnByModName.get(`${imp.modName}::${imp.symName}`);
        if (exact) return { kind: 'fn', fn: exact };
      }

      const sameMod = fnByModName.get(`${fn.module || ''}::${call.name}`);
      if (sameMod) return { kind: 'fn', fn: sameMod };

      const anyList = fnByName.get(call.name);
      if (anyList && anyList.length > 0) {
        return { kind: 'fn', fn: anyList[0] };
      }

      if (call.name.startsWith('r4_') || call.name.startsWith('runelle_')) {
        const eff = classifyExternSymbol(call.name, null);
        return { kind: 'extern', name: call.name, effect: eff };
      }

      return { kind: 'unresolved' };
    };

    for (const call of calls) {
      const resolved = resolveCall(call);
      if (resolved.kind === 'fn') {
        fn.fnEdges.push({
          targetFn: resolved.fn,
          line: call.line,
          rawName: call.rawName,
        });
      } else if (resolved.kind === 'extern') {
        fn.externEdges.push({
          externName: resolved.name,
          line: call.line,
          rawName: call.rawName,
          effect: resolved.effect,
        });
        for (const cap of resolved.effect.caps) {
          if (!fn.directCaps.has(cap)) {
            fn.directCaps.set(cap, { symbol: resolved.name, line: call.line });
          }
        }
        for (const fault of resolved.effect.faults) {
          if (!fn.directFaults.has(fault)) {
            fn.directFaults.set(fault, { symbol: resolved.name, line: call.line });
          }
        }
      } else {
        fn.unresolvedCalls.push({
          name: call.rawName,
          file: call.file,
          line: call.line,
        });
      }
    }
  }

  // Compute transitive closure for capabilities and faults (fixed-point)
  for (const fn of allFunctions) {
    fn.inferredCapSet = new Set(fn.directCaps.keys());
    fn.inferredFaultSet = new Set(fn.directFaults.keys());
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const fn of allFunctions) {
      for (const edge of fn.fnEdges) {
        for (const cap of edge.targetFn.inferredCapSet) {
          if (!fn.inferredCapSet.has(cap)) {
            fn.inferredCapSet.add(cap);
            changed = true;
          }
        }
        for (const fault of edge.targetFn.inferredFaultSet) {
          if (!fn.inferredFaultSet.has(fault)) {
            fn.inferredFaultSet.add(fault);
            changed = true;
          }
        }
      }
    }
  }

  // Shortest call chain BFS for a missing capability or fault
  function findShortestChain(startFn, kind, targetItem) {
    const queue = [{ fn: startFn, chain: [] }];
    const visited = new Set([startFn.index]);

    while (queue.length > 0) {
      const { fn, chain } = queue.shift();
      const stepSelf = {
        function: fn.id,
        file: fn.file,
        line: fn.line,
      };

      const directMap = kind === 'capability' ? fn.directCaps : fn.directFaults;
      if (directMap.has(targetItem)) {
        const hit = directMap.get(targetItem);
        const fullChain = [
          ...chain,
          { ...stepSelf, callSiteLine: hit.line },
          { symbol: hit.symbol, file: fn.file, line: hit.line, leaf: true },
        ];
        return {
          symbol: hit.symbol,
          leafFile: fn.file,
          leafLine: hit.line,
          chain: fullChain,
          chainText: fullChain.map(node => (node.leaf ? node.symbol : node.function)).join(' -> '),
        };
      }

      for (const edge of fn.fnEdges) {
        const nextFn = edge.targetFn;
        const nextHas = kind === 'capability'
          ? nextFn.inferredCapSet.has(targetItem)
          : nextFn.inferredFaultSet.has(targetItem);
        if (!nextHas || visited.has(nextFn.index)) continue;
        visited.add(nextFn.index);
        queue.push({
          fn: nextFn,
          chain: [...chain, { ...stepSelf, callSiteLine: edge.line }],
        });
      }
    }

    return {
      symbol: targetItem,
      leafFile: startFn.file,
      leafLine: startFn.line,
      chain: [{ function: startFn.id, file: startFn.file, line: startFn.line }],
      chainText: startFn.id,
    };
  }

  // Validate capability & fault contracts
  const violations = [];

  for (const fn of allFunctions) {
    const modCeiling = moduleCeilings.get(fn.module || '__program__') || null;
    const effectivePure = fn.pure || (fn.declaredCapabilities === null && modCeiling && modCeiling.pure);
    const effectiveDeclaredCaps = fn.declaredCapabilities !== null
      ? fn.declaredCapabilities
      : (modCeiling && modCeiling.declaredCapabilities !== null ? modCeiling.declaredCapabilities : null);
    const effectiveDeclaredFaults = fn.declaredFaults !== null
      ? fn.declaredFaults
      : (modCeiling && modCeiling.declaredFaults !== null ? modCeiling.declaredFaults : null);

    const inferredCapsSorted = [...fn.inferredCapSet].sort();
    const inferredFaultsSorted = [...fn.inferredFaultSet].sort();

    if (effectivePure) {
      for (const cap of inferredCapsSorted) {
        const trace = findShortestChain(fn, 'capability', cap);
        violations.push({
          kind: 'pure_violation',
          severity: 'error',
          file: fn.file,
          line: fn.line,
          col: fn.col,
          function: fn.id,
          missingCapability: cap,
          declared: [],
          inferred: inferredCapsSorted,
          symbol: trace.symbol,
          leafFile: trace.leafFile,
          leafLine: trace.leafLine,
          callChain: trace.chain,
          callChainText: trace.chainText,
          message: `Pure function '${fn.id}' transitively invokes forbidden capability '${cap}' via ${trace.chainText}`,
        });
      }
    } else if (effectiveDeclaredCaps !== null) {
      const allowed = new Set(effectiveDeclaredCaps);
      for (const cap of inferredCapsSorted) {
        if (!allowed.has(cap)) {
          const trace = findShortestChain(fn, 'capability', cap);
          violations.push({
            kind: 'undeclared_capability',
            severity: 'error',
            file: fn.file,
            line: fn.line,
            col: fn.col,
            function: fn.id,
            missingCapability: cap,
            declared: effectiveDeclaredCaps,
            inferred: inferredCapsSorted,
            symbol: trace.symbol,
            leafFile: trace.leafFile,
            leafLine: trace.leafLine,
            callChain: trace.chain,
            callChainText: trace.chainText,
            message: `Function '${fn.id}' uses undeclared capability '${cap}' (declared: [${effectiveDeclaredCaps.join(', ')}]) via ${trace.chainText}`,
          });
        }
      }
    }

    if (effectiveDeclaredFaults !== null) {
      const allowedFaults = new Set(effectiveDeclaredFaults);
      for (const fault of inferredFaultsSorted) {
        if (!allowedFaults.has(fault)) {
          const trace = findShortestChain(fn, 'fault', fault);
          violations.push({
            kind: 'undeclared_fault',
            severity: 'error',
            file: fn.file,
            line: fn.line,
            col: fn.col,
            function: fn.id,
            missingFault: fault,
            declared: effectiveDeclaredFaults,
            inferred: inferredFaultsSorted,
            symbol: trace.symbol,
            leafFile: trace.leafFile,
            leafLine: trace.leafLine,
            callChain: trace.chain,
            callChainText: trace.chainText,
            message: `Function '${fn.id}' may trigger undeclared fault '${fault}' (declared: [${effectiveDeclaredFaults.join(', ')}]) via ${trace.chainText}`,
          });
        }
      }
    }
  }

  // Deterministic ordering
  const functionReports = allFunctions
    .map(fn => {
      const directCaps = [...fn.directCaps.keys()].sort();
      const inferredCaps = [...fn.inferredCapSet].sort();
      const directFaults = [...fn.directFaults.keys()].sort();
      const inferredFaults = [...fn.inferredFaultSet].sort();
      const uniqueCalls = [...new Set([
        ...fn.fnEdges.map(e => e.targetFn.id),
        ...fn.externEdges.map(e => e.externName),
      ])].sort();
      return {
        id: fn.id,
        name: fn.name,
        module: fn.module,
        file: fn.file,
        line: fn.line,
        syntax: fn.syntax,
        exported: fn.exported,
        pure: fn.pure,
        declaredCapabilities: fn.pure ? [] : fn.declaredCapabilities,
        directCapabilities: directCaps,
        inferredCapabilities: inferredCaps,
        declaredFaults: fn.declaredFaults,
        directFaults,
        inferredFaults,
        calls: uniqueCalls,
        unresolvedCalls: fn.unresolvedCalls,
      };
    })
    .sort((a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.id.localeCompare(b.id)
    );

  violations.sort((a, b) =>
    a.file.localeCompare(b.file) ||
    a.line - b.line ||
    a.function.localeCompare(b.function) ||
    (a.missingCapability || a.missingFault || '').localeCompare(b.missingCapability || b.missingFault || '')
  );

  const capabilitiesUsed = [...new Set(
    functionReports.flatMap(f => f.inferredCapabilities)
  )].sort();

  const faultsObserved = [...new Set(
    functionReports.flatMap(f => f.inferredFaults)
  )].sort();

  const annotatedFunctions = functionReports.filter(
    f => f.pure || f.declaredCapabilities !== null || f.declaredFaults !== null
  ).length;
  const pureFunctions = functionReports.filter(f => f.pure).length;

  const ok = parseErrors.length === 0 && violations.length === 0;

  return {
    ok,
    schemaVersion: SCHEMA_VERSION,
    files: sourceEntries.map(e => e.file),
    capabilitiesCatalog: [...VALID_CAPABILITIES],
    faultsCatalog: [...VALID_FAULTS],
    summary: {
      filesAnalyzed: sourceEntries.length,
      functionsTotal: functionReports.length,
      externsTotal: allExterns.size,
      annotatedFunctions,
      pureFunctions,
      parseErrorsCount: parseErrors.length,
      violationsCount: violations.length,
      capabilitiesUsed,
      faultsObserved,
    },
    parseErrors,
    functions: functionReports,
    violations,
  };
}

function defaultStdlibDir() {
  const candidate = path.resolve(__dirname, '..', '..', 'stdlib', 'stage4');
  return fs.existsSync(candidate) ? candidate : null;
}

function loadFilesWithImports(explicitFiles, opts = {}) {
  const stdlibDir = opts.stdlibDir !== undefined ? opts.stdlibDir : defaultStdlibDir();
  const autoStdlib = opts.autoStdlib !== false;

  const loadedSet = new Set();
  const sourceEntries = [];
  const declaredModules = new Set();

  const addFile = rawPath => {
    const abs = path.resolve(rawPath);
    if (loadedSet.has(abs)) return null;
    if (!fs.existsSync(abs)) {
      throw new Error(`File not found: ${rawPath}`);
    }
    const source = fs.readFileSync(abs, 'utf8');
    loadedSet.add(abs);
    const entry = { file: rawPath, absPath: abs, source };
    sourceEntries.push(entry);
    return entry;
  };

  for (const f of explicitFiles) {
    addFile(f);
  }

  // Discover declared modules and auto-resolve imported stdlib modules if enabled
  if (autoStdlib && stdlibDir && fs.existsSync(stdlibDir)) {
    const queue = [...sourceEntries];
    const discoveredImports = [];

    for (const entry of sourceEntries) {
      const p = parseFile(entry.file, entry.source);
      for (const m of p.modulesDeclared) declaredModules.add(m);
      for (const imp of p.imports) discoveredImports.push(imp.modName);
    }

    let idx = 0;
    while (idx < discoveredImports.length) {
      const modName = discoveredImports[idx++];
      if (declaredModules.has(modName)) continue;
      const candidate = path.join(stdlibDir, `${modName}.runelle`);
      if (fs.existsSync(candidate)) {
        const relDisplay = path.relative(process.cwd(), candidate) || candidate;
        const added = addFile(relDisplay);
        declaredModules.add(modName);
        if (added) {
          const p = parseFile(added.file, added.source);
          for (const m of p.modulesDeclared) declaredModules.add(m);
          for (const imp of p.imports) discoveredImports.push(imp.modName);
          queue.push(added);
        }
      }
    }
  }

  return sourceEntries.map(({ file, source }) => ({ file, source }));
}

function analyzeFiles(fileList, opts = {}) {
  const entries = loadFilesWithImports(fileList, opts);
  return analyzeSources(entries);
}

function formatHumanReport(report) {
  const lines = [];
  if (report.parseErrors.length > 0) {
    for (const err of report.parseErrors) {
      lines.push(`error[annotation]: ${err.file}:${err.line}:${err.col}: ${err.message}`);
    }
  }
  if (report.violations.length > 0) {
    for (const v of report.violations) {
      const code = v.kind === 'pure_violation'
        ? 'E_PURE'
        : (v.kind === 'undeclared_capability' ? 'E_CAP' : 'E_FAULT');
      lines.push(`error[${code}]: ${v.file}:${v.line}:${v.col}: ${v.message}`);
      lines.push(`  call chain: ${v.callChainText}`);
      lines.push(`  declared:   [${v.declared.join(', ')}]`);
      lines.push(`  inferred:   [${v.inferred.join(', ')}]`);
    }
  }
  const s = report.summary;
  const status = report.ok ? 'PASS' : 'FAIL';
  lines.push(
    `effect-check ${status}: files=${s.filesAnalyzed} functions=${s.functionsTotal} ` +
    `annotated=${s.annotatedFunctions} pure=${s.pureFunctions} ` +
    `violations=${s.violationsCount} parseErrors=${s.parseErrorsCount} ` +
    `caps=[${s.capabilitiesUsed.join(',')}]`
  );
  return lines.join('\n') + '\n';
}

function parseCliArgs(argv) {
  const libs = [];
  const entries = [];
  let json = false;
  let stdlibDir = undefined;
  let autoStdlib = true;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--no-auto-stdlib') {
      autoStdlib = false;
    } else if (arg === '--lib') {
      if (i + 1 >= argv.length) throw new Error('Missing path after --lib');
      libs.push(argv[++i]);
    } else if (arg === '--stdlib-dir') {
      if (i + 1 >= argv.length) throw new Error('Missing directory after --stdlib-dir');
      stdlibDir = path.resolve(argv[++i]);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      entries.push(arg);
    }
  }

  return { libs, entries, json, stdlibDir, autoStdlib, help };
}

function printUsage(stream) {
  stream.write(
    'Usage: node tools/verify/effect-check.js [options] <file.runelle> [...]\n' +
    '\n' +
    'Options:\n' +
    '  --lib <file.runelle>   Include Stage-4 library file in call graph (repeatable)\n' +
    '  --stdlib-dir <dir>     Directory for auto-resolving imported stdlib modules\n' +
    '  --no-auto-stdlib       Disable automatic stdlib module resolution\n' +
    '  --json                 Emit deterministic JSON audit & diagnostics to stdout\n' +
    '  -h, --help             Show this help message\n' +
    '\n' +
    'Annotations:\n' +
    '  //@pure                         Zero capabilities allowed (spell alias: //@still)\n' +
    '  //@needs fs, net, clock, ...    Allowed capabilities (spell alias: //@invokes)\n' +
    '  //@fails overflow, div0, ...    Allowed faults (spell alias: //@faults)\n'
  );
}

function main(argv) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(`effect-check: ${err.message}\n`);
    printUsage(process.stderr);
    return 2;
  }

  if (opts.help) {
    printUsage(process.stdout);
    return 0;
  }

  const allFiles = [...opts.libs, ...opts.entries];
  if (allFiles.length === 0) {
    process.stderr.write('effect-check: no input .runelle files provided\n');
    printUsage(process.stderr);
    return 2;
  }

  let report;
  try {
    report = analyzeFiles(allFiles, {
      stdlibDir: opts.stdlibDir,
      autoStdlib: opts.autoStdlib,
    });
  } catch (err) {
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, error: err.message }, null, 2) + '\n');
    } else {
      process.stderr.write(`effect-check: ${err.message}\n`);
    }
    return 2;
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else if (report.ok) {
    process.stdout.write(formatHumanReport(report));
  } else {
    process.stderr.write(formatHumanReport(report));
  }

  if (report.parseErrors.length > 0) return 2;
  if (report.violations.length > 0) return 1;
  return 0;
}

module.exports = {
  SCHEMA_VERSION,
  VALID_CAPABILITIES,
  VALID_FAULTS,
  EXACT_EXTERN_EFFECTS,
  PREFIX_EXTERN_EFFECTS,
  classifyExternSymbol,
  tokenize,
  parseFile,
  analyzeSources,
  analyzeFiles,
  formatHumanReport,
  main,
};

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
