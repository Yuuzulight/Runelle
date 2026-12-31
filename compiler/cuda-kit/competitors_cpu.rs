// Standalone checked Rust CPU competitor benchmark matching all 7 Runelle CUDA-kit kernels.
// Build: rustc -C opt-level=3 -C overflow-checks=on compiler/cuda-kit/competitors_cpu.rs -o competitors_cpu_rs
//
// Strict contracts preserved:
// - i32: checked_add / checked_mul (zero wraparound), exact status + fault_index
// - f32: IEEE 754 binary32 strict non-FMA RN (black_box barriers prevent contraction),
//        NaN/Inf reject, -0.0 -> +0.0 canonicalization, subnormal preservation (no FTZ)
// - Replay hashes match kit_bench.cu FNV-1a 64-bit output bit-for-bit.

use std::env;
use std::fs;
use std::hint::black_box;
use std::process;
use std::time::Instant;

const MATMUL_TILE: usize = 16;
const F32_POS_ZERO: u32 = 0x0000_0000;
const F32_NEG_ZERO: u32 = 0x8000_0000;
const F32_EXP_MASK: u32 = 0x7f80_0000;
const F32_FRAC_MASK: u32 = 0x007f_ffff;

const STATUS_OK: i32 = 1;
const STATUS_OVERFLOW: i32 = 2;
const STATUS_FLOAT_NAN: i32 = 3;
const STATUS_FLOAT_INF: i32 = 4;

#[derive(Clone, Copy)]
struct LaneI32 {
    value: i32,
    status: i32,
    fault_index: i32,
}

#[derive(Clone, Copy)]
struct LaneF32 {
    bits: u32,
    status: i32,
    fault_index: i32,
}

struct Lcg(u32);

impl Lcg {
    #[inline]
    fn next_u32(&mut self) -> u32 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        self.0
    }
}

#[inline]
fn fnv1a_step(mut h: u64, v: u32) -> u64 {
    h ^= v as u64;
    h = h.wrapping_mul(1099511628211);
    h
}

fn hash_i32(lanes: &[LaneI32]) -> u64 {
    let mut h: u64 = 14695981039346656037;
    for l in lanes {
        h = fnv1a_step(h, l.value as u32);
        h = fnv1a_step(h, l.status as u32);
        h = fnv1a_step(h, l.fault_index as u32);
    }
    h
}

fn hash_f32(lanes: &[LaneF32]) -> u64 {
    let mut h: u64 = 14695981039346656037;
    for l in lanes {
        h = fnv1a_step(h, l.bits);
        h = fnv1a_step(h, l.status as u32);
        h = fnv1a_step(h, l.fault_index as u32);
    }
    h
}

#[inline]
fn check_canon_f32(bits: u32) -> Result<u32, i32> {
    if (bits & F32_EXP_MASK) == F32_EXP_MASK {
        return Err(if (bits & F32_FRAC_MASK) != 0 {
            STATUS_FLOAT_NAN
        } else {
            STATUS_FLOAT_INF
        });
    }
    Ok(if bits == F32_NEG_ZERO {
        F32_POS_ZERO
    } else {
        bits
    })
}

#[inline]
fn checked_mul_f32(a_raw: u32, b_raw: u32) -> Result<u32, i32> {
    let a = f32::from_bits(check_canon_f32(a_raw)?);
    let b = f32::from_bits(check_canon_f32(b_raw)?);
    // black_box enforces strict separate IEEE binary32 multiply rounding (non-FMA).
    let prod = black_box(black_box(a) * black_box(b));
    check_canon_f32(prod.to_bits())
}

#[inline]
fn checked_add_f32(a_raw: u32, b_raw: u32) -> Result<u32, i32> {
    let a = f32::from_bits(check_canon_f32(a_raw)?);
    let b = f32::from_bits(check_canon_f32(b_raw)?);
    let sum = black_box(black_box(a) + black_box(b));
    check_canon_f32(sum.to_bits())
}

fn run_add_i32(a: &[i32], b: &[i32], out: &mut [LaneI32]) {
    for i in 0..a.len() {
        out[i] = match a[i].checked_add(b[i]) {
            Some(v) => LaneI32 {
                value: v,
                status: STATUS_OK,
                fault_index: -1,
            },
            None => LaneI32 {
                value: 0,
                status: STATUS_OVERFLOW,
                fault_index: i as i32,
            },
        };
    }
}

fn run_add_i32_vec4(a: &[i32], b: &[i32], out: &mut [LaneI32]) {
    let mut i = 0;
    let n = a.len();
    while i + 4 <= n {
        let xs = [a[i], a[i + 1], a[i + 2], a[i + 3]];
        let ys = [b[i], b[i + 1], b[i + 2], b[i + 3]];
        for lane in 0..4 {
            let idx = i + lane;
            out[idx] = match xs[lane].checked_add(ys[lane]) {
                Some(v) => LaneI32 {
                    value: v,
                    status: STATUS_OK,
                    fault_index: -1,
                },
                None => LaneI32 {
                    value: 0,
                    status: STATUS_OVERFLOW,
                    fault_index: idx as i32,
                },
            };
        }
        i += 4;
    }
    while i < n {
        out[i] = match a[i].checked_add(b[i]) {
            Some(v) => LaneI32 {
                value: v,
                status: STATUS_OK,
                fault_index: -1,
            },
            None => LaneI32 {
                value: 0,
                status: STATUS_OVERFLOW,
                fault_index: i as i32,
            },
        };
        i += 1;
    }
}

fn run_row_sum_i32(rows: usize, cols: usize, data: &[i32], out: &mut [LaneI32]) {
    for r in 0..rows {
        let base = r * cols;
        let mut acc: i32 = 0;
        let mut status = STATUS_OK;
        let mut fault_col: i32 = -1;
        for c in 0..cols {
            match acc.checked_add(data[base + c]) {
                Some(next) => acc = next,
                None => {
                    status = STATUS_OVERFLOW;
                    fault_col = c as i32;
                    break;
                }
            }
        }
        out[r] = LaneI32 {
            value: if status == STATUS_OK { acc } else { 0 },
            status,
            fault_index: fault_col,
        };
    }
}

fn run_dot_f32_batch(num_dots: usize, len: usize, a: &[u32], b: &[u32], out: &mut [LaneF32]) {
    for d in 0..num_dots {
        let base = d * len;
        let mut fault: Option<(i32, i32)> = None;
        for i in 0..len {
            if let Err(st) = check_canon_f32(a[base + i]) {
                fault = Some((st, (i + 1) as i32));
                break;
            }
            if let Err(st) = check_canon_f32(b[base + i]) {
                fault = Some((st, (i + 1) as i32));
                break;
            }
        }
        if let Some((st, row)) = fault {
            out[d] = LaneF32 {
                bits: 0,
                status: st,
                fault_index: row,
            };
            continue;
        }
        let mut acc = F32_POS_ZERO;
        for i in 0..len {
            let prod = match checked_mul_f32(a[base + i], b[base + i]) {
                Ok(p) => p,
                Err(st) => {
                    fault = Some((st, (i + 1) as i32));
                    break;
                }
            };
            acc = match checked_add_f32(acc, prod) {
                Ok(next) => next,
                Err(st) => {
                    fault = Some((st, (i + 1) as i32));
                    break;
                }
            };
        }
        out[d] = match fault {
            Some((st, row)) => LaneF32 {
                bits: 0,
                status: st,
                fault_index: row,
            },
            None => LaneF32 {
                bits: acc,
                status: STATUS_OK,
                fault_index: -1,
            },
        };
    }
}

fn run_matmul_i32(batches: usize, m: usize, k: usize, n: usize, a: &[i32], b: &[i32], out: &mut [LaneI32]) {
    let mut out_idx = 0;
    for batch in 0..batches {
        let a_batch = batch * m * k;
        let b_batch = batch * k * n;
        for i in 0..m {
            for j in 0..n {
                let mut acc: i32 = 0;
                let mut status = STATUS_OK;
                let mut fk: i32 = -1;
                for p in 0..k {
                    let prod = match a[a_batch + i * k + p].checked_mul(b[b_batch + p * n + j]) {
                        Some(v) => v,
                        None => {
                            status = STATUS_OVERFLOW;
                            fk = p as i32;
                            break;
                        }
                    };
                    acc = match acc.checked_add(prod) {
                        Some(v) => v,
                        None => {
                            status = STATUS_OVERFLOW;
                            fk = p as i32;
                            break;
                        }
                    };
                }
                out[out_idx] = LaneI32 {
                    value: if status == STATUS_OK { acc } else { 0 },
                    status,
                    fault_index: fk,
                };
                out_idx += 1;
            }
        }
    }
}

fn run_matmul_i32_tiled(batches: usize, m: usize, k: usize, n: usize, a: &[i32], b: &[i32], out: &mut [LaneI32]) {
    let grid_x = n.div_ceil(MATMUL_TILE);
    let grid_y = m.div_ceil(MATMUL_TILE);
    let num_tiles = k.div_ceil(MATMUL_TILE);
    let mut as_tile = [[0i32; MATMUL_TILE]; MATMUL_TILE];
    let mut bs_tile = [[0i32; MATMUL_TILE]; MATMUL_TILE];
    let mut acc = [[0i32; MATMUL_TILE]; MATMUL_TILE];
    let mut status = [[STATUS_OK; MATMUL_TILE]; MATMUL_TILE];
    let mut fault_k = [[-1i32; MATMUL_TILE]; MATMUL_TILE];

    for batch in 0..batches {
        let a_batch = batch * m * k;
        let b_batch = batch * k * n;
        for by in 0..grid_y {
            for bx in 0..grid_x {
                for ty in 0..MATMUL_TILE {
                    for tx in 0..MATMUL_TILE {
                        acc[ty][tx] = 0;
                        status[ty][tx] = STATUS_OK;
                        fault_k[ty][tx] = -1;
                    }
                }
                for t in 0..num_tiles {
                    let k_base = t * MATMUL_TILE;
                    for ty in 0..MATMUL_TILE {
                        let row = by * MATMUL_TILE + ty;
                        let b_row = k_base + ty;
                        for tx in 0..MATMUL_TILE {
                            let a_col = k_base + tx;
                            let col = bx * MATMUL_TILE + tx;
                            as_tile[ty][tx] = if row < m && a_col < k {
                                a[a_batch + row * k + a_col]
                            } else {
                                0
                            };
                            bs_tile[ty][tx] = if b_row < k && col < n {
                                b[b_batch + b_row * n + col]
                            } else {
                                0
                            };
                        }
                    }
                    let tile_k = (k - k_base).min(MATMUL_TILE);
                    for ty in 0..MATMUL_TILE {
                        let row = by * MATMUL_TILE + ty;
                        if row >= m {
                            continue;
                        }
                        for tx in 0..MATMUL_TILE {
                            let col = bx * MATMUL_TILE + tx;
                            if col >= n || status[ty][tx] != STATUS_OK {
                                continue;
                            }
                            let mut cur = acc[ty][tx];
                            for p in 0..tile_k {
                                let prod = match as_tile[ty][p].checked_mul(bs_tile[p][tx]) {
                                    Some(v) => v,
                                    None => {
                                        status[ty][tx] = STATUS_OVERFLOW;
                                        fault_k[ty][tx] = (k_base + p) as i32;
                                        break;
                                    }
                                };
                                cur = match cur.checked_add(prod) {
                                    Some(v) => v,
                                    None => {
                                        status[ty][tx] = STATUS_OVERFLOW;
                                        fault_k[ty][tx] = (k_base + p) as i32;
                                        break;
                                    }
                                };
                            }
                            acc[ty][tx] = cur;
                        }
                    }
                }
                for ty in 0..MATMUL_TILE {
                    let row = by * MATMUL_TILE + ty;
                    if row >= m {
                        continue;
                    }
                    for tx in 0..MATMUL_TILE {
                        let col = bx * MATMUL_TILE + tx;
                        if col >= n {
                            continue;
                        }
                        let idx = batch * m * n + row * n + col;
                        out[idx] = LaneI32 {
                            value: if status[ty][tx] == STATUS_OK {
                                acc[ty][tx]
                            } else {
                                0
                            },
                            status: status[ty][tx],
                            fault_index: fault_k[ty][tx],
                        };
                    }
                }
            }
        }
    }
}

fn run_matmul_f32(batches: usize, m: usize, k: usize, n: usize, a: &[u32], b: &[u32], out: &mut [LaneF32]) {
    let mut out_idx = 0;
    for batch in 0..batches {
        let a_batch = batch * m * k;
        let b_batch = batch * k * n;
        for row in 0..m {
            for col in 0..n {
                let mut fault: Option<(i32, i32)> = None;
                for p in 0..k {
                    if let Err(st) = check_canon_f32(a[a_batch + row * k + p]) {
                        fault = Some((st, p as i32));
                        break;
                    }
                    if let Err(st) = check_canon_f32(b[b_batch + p * n + col]) {
                        fault = Some((st, p as i32));
                        break;
                    }
                }
                if let Some((st, fk)) = fault {
                    out[out_idx] = LaneF32 {
                        bits: 0,
                        status: st,
                        fault_index: fk,
                    };
                    out_idx += 1;
                    continue;
                }
                let mut acc = F32_POS_ZERO;
                for p in 0..k {
                    let prod = match checked_mul_f32(a[a_batch + row * k + p], b[b_batch + p * n + col]) {
                        Ok(v) => v,
                        Err(st) => {
                            fault = Some((st, p as i32));
                            break;
                        }
                    };
                    acc = match checked_add_f32(acc, prod) {
                        Ok(v) => v,
                        Err(st) => {
                            fault = Some((st, p as i32));
                            break;
                        }
                    };
                }
                out[out_idx] = match fault {
                    Some((st, fk)) => LaneF32 {
                        bits: 0,
                        status: st,
                        fault_index: fk,
                    },
                    None => LaneF32 {
                        bits: acc,
                        status: STATUS_OK,
                        fault_index: -1,
                    },
                };
                out_idx += 1;
            }
        }
    }
}

fn run_matmul_f32_tiled(batches: usize, m: usize, k: usize, n: usize, a: &[u32], b: &[u32], out: &mut [LaneF32]) {
    const TILE: usize = 16;
    for batch in 0..batches {
        let a_batch = batch * m * k;
        let b_batch = batch * k * n;
        let mut r0 = 0;
        while r0 < m {
            let r_len = (m - r0).min(TILE);
            let mut c0 = 0;
            while c0 < n {
                let c_len = (n - c0).min(TILE);
                let mut acc = [[F32_POS_ZERO; TILE]; TILE];
                let mut in_fault: [[Option<(i32, i32)>; TILE]; TILE] = [[None; TILE]; TILE];
                let mut ar_fault: [[Option<(i32, i32)>; TILE]; TILE] = [[None; TILE]; TILE];
                let mut p0 = 0;
                while p0 < k {
                    let p_end = (p0 + TILE).min(k);
                    for tr in 0..r_len {
                        let row = r0 + tr;
                        for tc in 0..c_len {
                            if in_fault[tr][tc].is_some() {
                                continue;
                            }
                            let col = c0 + tc;
                            for p in p0..p_end {
                                let av = match check_canon_f32(a[a_batch + row * k + p]) {
                                    Ok(v) => v,
                                    Err(st) => {
                                        in_fault[tr][tc] = Some((st, p as i32));
                                        break;
                                    }
                                };
                                let bv = match check_canon_f32(b[b_batch + p * n + col]) {
                                    Ok(v) => v,
                                    Err(st) => {
                                        in_fault[tr][tc] = Some((st, p as i32));
                                        break;
                                    }
                                };
                                if ar_fault[tr][tc].is_none() {
                                    match checked_mul_f32(av, bv) {
                                        Err(st) => ar_fault[tr][tc] = Some((st, p as i32)),
                                        Ok(prod) => match checked_add_f32(acc[tr][tc], prod) {
                                            Err(st) => ar_fault[tr][tc] = Some((st, p as i32)),
                                            Ok(next) => acc[tr][tc] = next,
                                        },
                                    }
                                }
                            }
                        }
                    }
                    p0 += TILE;
                }
                for tr in 0..r_len {
                    let row = r0 + tr;
                    for tc in 0..c_len {
                        let col = c0 + tc;
                        let idx = batch * m * n + row * n + col;
                        out[idx] = if let Some((st, fk)) = in_fault[tr][tc] {
                            LaneF32 { bits: 0, status: st, fault_index: fk }
                        } else if let Some((st, fk)) = ar_fault[tr][tc] {
                            LaneF32 { bits: 0, status: st, fault_index: fk }
                        } else {
                            LaneF32 { bits: acc[tr][tc], status: STATUS_OK, fault_index: -1 }
                        };
                    }
                }
                c0 += TILE;
            }
            r0 += TILE;
        }
    }
}

fn self_check() -> bool {
    if i32::MAX.checked_add(1).is_some() {
        return false;
    }
    if i32::MIN.checked_add(-1).is_some() {
        return false;
    }
    if i32::MIN.checked_mul(-1).is_some() {
        return false;
    }
    // Subnormal preservation (no FTZ)
    if checked_mul_f32(0x0000_0003, 0x3f00_0000) != Ok(0x0000_0002) {
        return false;
    }
    // -0.0 -> +0.0 canonicalization
    if check_canon_f32(0x8000_0000) != Ok(0x0000_0000) {
        return false;
    }
    // NaN / Inf reject
    if check_canon_f32(0x7fc0_1234) != Err(STATUS_FLOAT_NAN) {
        return false;
    }
    if check_canon_f32(0x7f80_0000) != Err(STATUS_FLOAT_INF) {
        return false;
    }
    // Non-fused FMA counterexample
    let a = [0xbf80_0000u32, 0x3f80_0001u32];
    let b = [0x3f80_0000u32, 0x3f7f_fffeu32];
    let mut out = [LaneF32 {
        bits: 0xdead_beef,
        status: 0,
        fault_index: -99,
    }];
    run_dot_f32_batch(1, 2, &a, &b, &mut out);
    out[0].status == STATUS_OK && out[0].bits == 0x0000_0000
}

fn get_peak_rss_kb() -> i64 {
    if let Ok(text) = fs::read_to_string("/proc/self/status") {
        for line in text.lines() {
            if let Some(rest) = line.strip_prefix("VmHWM:") {
                if let Some(tok) = rest.split_whitespace().next() {
                    if let Ok(kb) = tok.parse::<i64>() {
                        return kb;
                    }
                }
            }
        }
    }
    -1
}

struct CompResult {
    kernel: &'static str,
    shape: &'static str,
    elements: usize,
    replay_hash: u64,
    cold_ms: f64,
    warm_ms: Vec<f64>,
}

fn fmt_doubles(vals: &[f64]) -> String {
    let mut s = String::from("[");
    for (i, v) in vals.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        s.push_str(&format!("{:.6}", v));
    }
    s.push(']');
    s
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut mode = String::from("quick");
    let mut trials: usize = 6;
    let mut seed: u32 = 20261230;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mode" if i + 1 < args.len() => {
                i += 1;
                mode = args[i].clone();
                match mode.as_str() {
                    "quick" => trials = 6,
                    "confirm" => trials = 15,
                    _ => {
                        eprintln!("Invalid --mode");
                        process::exit(1);
                    }
                }
            }
            "--trials" if i + 1 < args.len() => {
                i += 1;
                trials = args[i].parse::<usize>().unwrap_or(0);
                if trials == 0 || trials > 200 {
                    eprintln!("Invalid --trials");
                    process::exit(1);
                }
            }
            "--seed" if i + 1 < args.len() => {
                i += 1;
                seed = args[i].parse::<u32>().unwrap_or_else(|_| {
                    eprintln!("Invalid --seed");
                    process::exit(1);
                });
            }
            other => {
                eprintln!("Unknown arg: {}", other);
                process::exit(1);
            }
        }
        i += 1;
    }

    if !self_check() {
        eprintln!("competitors_cpu.rs self-check failed");
        process::exit(1);
    }

    let mut results: Vec<CompResult> = Vec::with_capacity(7);

    // 1 & 2. add_i32 & add_i32_vec4
    {
        const COUNT: usize = 65536;
        let mut rng = Lcg(seed ^ 0x1111);
        let mut a = Vec::with_capacity(COUNT);
        let mut b = Vec::with_capacity(COUNT);
        for _ in 0..COUNT {
            a.push((rng.next_u32() % 1_000_000) as i32 - 500_000);
            b.push((rng.next_u32() % 1_000_000) as i32 - 500_000);
        }
        let mut out = vec![
            LaneI32 {
                value: 0,
                status: 0,
                fault_index: -1
            };
            COUNT
        ];
        for vec4 in [false, true] {
            let t0 = Instant::now();
            if vec4 {
                run_add_i32_vec4(&a, &b, &mut out);
            } else {
                run_add_i32(&a, &b, &mut out);
            }
            let cold_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let replay_hash = hash_i32(&out);
            let mut warm_ms = Vec::with_capacity(trials);
            for _ in 0..trials {
                let c0 = Instant::now();
                if vec4 {
                    run_add_i32_vec4(black_box(&a), black_box(&b), black_box(&mut out));
                } else {
                    run_add_i32(black_box(&a), black_box(&b), black_box(&mut out));
                }
                warm_ms.push(c0.elapsed().as_secs_f64() * 1000.0);
            }
            results.push(CompResult {
                kernel: if vec4 { "add_i32_vec4" } else { "add_i32" },
                shape: "[65536]",
                elements: COUNT,
                replay_hash,
                cold_ms,
                warm_ms,
            });
        }
    }

    // 3. row_sum_i32
    {
        const ROWS: usize = 512;
        const COLS: usize = 256;
        let mut rng = Lcg(seed ^ 0x2222);
        let mut data = Vec::with_capacity(ROWS * COLS);
        for _ in 0..(ROWS * COLS) {
            data.push((rng.next_u32() % 2001) as i32 - 1000);
        }
        let mut out = vec![
            LaneI32 {
                value: 0,
                status: 0,
                fault_index: -1
            };
            ROWS
        ];
        let t0 = Instant::now();
        run_row_sum_i32(ROWS, COLS, &data, &mut out);
        let cold_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let replay_hash = hash_i32(&out);
        let mut warm_ms = Vec::with_capacity(trials);
        for _ in 0..trials {
            let c0 = Instant::now();
            run_row_sum_i32(ROWS, COLS, black_box(&data), black_box(&mut out));
            warm_ms.push(c0.elapsed().as_secs_f64() * 1000.0);
        }
        results.push(CompResult {
            kernel: "row_sum_i32",
            shape: "[512,256]",
            elements: ROWS * COLS,
            replay_hash,
            cold_ms,
            warm_ms,
        });
    }

    // 4. dot_f32_batch
    {
        const NUM_DOTS: usize = 512;
        const LEN: usize = 256;
        let mut rng = Lcg(seed ^ 0x3333);
        let mut a = Vec::with_capacity(NUM_DOTS * LEN);
        let mut b = Vec::with_capacity(NUM_DOTS * LEN);
        for _ in 0..(NUM_DOTS * LEN) {
            let m1 = rng.next_u32();
            let e1 = rng.next_u32();
            a.push((m1 & 0x807f_ffff) | ((120 + (e1 % 12)) << 23));
            let m2 = rng.next_u32();
            let e2 = rng.next_u32();
            b.push((m2 & 0x807f_ffff) | ((120 + (e2 % 12)) << 23));
        }
        let mut out = vec![
            LaneF32 {
                bits: 0,
                status: 0,
                fault_index: -1
            };
            NUM_DOTS
        ];
        let t0 = Instant::now();
        run_dot_f32_batch(NUM_DOTS, LEN, &a, &b, &mut out);
        let cold_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let replay_hash = hash_f32(&out);
        let mut warm_ms = Vec::with_capacity(trials);
        for _ in 0..trials {
            let c0 = Instant::now();
            run_dot_f32_batch(NUM_DOTS, LEN, black_box(&a), black_box(&b), black_box(&mut out));
            warm_ms.push(c0.elapsed().as_secs_f64() * 1000.0);
        }
        results.push(CompResult {
            kernel: "dot_f32_batch",
            shape: "[512,256]",
            elements: NUM_DOTS * LEN,
            replay_hash,
            cold_ms,
            warm_ms,
        });
    }

    // 5 & 6. matmul_i32 & matmul_i32_tiled
    {
        const B: usize = 4;
        const M: usize = 32;
        const K: usize = 64;
        const N: usize = 32;
        const TOTAL: usize = B * M * N;
        let mut rng = Lcg(seed ^ 0x4444);
        let mut a = Vec::with_capacity(B * M * K);
        let mut b = Vec::with_capacity(B * K * N);
        for _ in 0..(B * M * K) {
            a.push((rng.next_u32() % 201) as i32 - 100);
        }
        for _ in 0..(B * K * N) {
            b.push((rng.next_u32() % 201) as i32 - 100);
        }
        let mut out = vec![
            LaneI32 {
                value: 0,
                status: 0,
                fault_index: -1
            };
            TOTAL
        ];
        for tiled in [false, true] {
            let t0 = Instant::now();
            if tiled {
                run_matmul_i32_tiled(B, M, K, N, &a, &b, &mut out);
            } else {
                run_matmul_i32(B, M, K, N, &a, &b, &mut out);
            }
            let cold_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let replay_hash = hash_i32(&out);
            let mut warm_ms = Vec::with_capacity(trials);
            for _ in 0..trials {
                let c0 = Instant::now();
                if tiled {
                    run_matmul_i32_tiled(B, M, K, N, black_box(&a), black_box(&b), black_box(&mut out));
                } else {
                    run_matmul_i32(B, M, K, N, black_box(&a), black_box(&b), black_box(&mut out));
                }
                warm_ms.push(c0.elapsed().as_secs_f64() * 1000.0);
            }
            results.push(CompResult {
                kernel: if tiled {
                    "matmul_i32_tiled"
                } else {
                    "matmul_i32"
                },
                shape: "[4,32,64]x[4,64,32]",
                elements: TOTAL,
                replay_hash,
                cold_ms,
                warm_ms,
            });
        }
    }

    // 7 & 8. matmul_f32 & matmul_f32_tiled
    {
        const B: usize = 4;
        const M: usize = 32;
        const K: usize = 64;
        const N: usize = 32;
        const TOTAL: usize = B * M * N;
        let mut rng = Lcg(seed ^ 0x5555);
        let mut a = Vec::with_capacity(B * M * K);
        let mut b = Vec::with_capacity(B * K * N);
        for _ in 0..(B * M * K) {
            let m1 = rng.next_u32();
            let e1 = rng.next_u32();
            a.push((m1 & 0x807f_ffff) | ((120 + (e1 % 12)) << 23));
        }
        for _ in 0..(B * K * N) {
            let m2 = rng.next_u32();
            let e2 = rng.next_u32();
            b.push((m2 & 0x807f_ffff) | ((120 + (e2 % 12)) << 23));
        }
        let mut out = vec![
            LaneF32 {
                bits: 0,
                status: 0,
                fault_index: -1
            };
            TOTAL
        ];
        for tiled in [false, true] {
            let t0 = Instant::now();
            if tiled {
                run_matmul_f32_tiled(B, M, K, N, &a, &b, &mut out);
            } else {
                run_matmul_f32(B, M, K, N, &a, &b, &mut out);
            }
            let cold_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let replay_hash = hash_f32(&out);
            let mut warm_ms = Vec::with_capacity(trials);
            for _ in 0..trials {
                let c0 = Instant::now();
                if tiled {
                    run_matmul_f32_tiled(B, M, K, N, black_box(&a), black_box(&b), black_box(&mut out));
                } else {
                    run_matmul_f32(B, M, K, N, black_box(&a), black_box(&b), black_box(&mut out));
                }
                warm_ms.push(c0.elapsed().as_secs_f64() * 1000.0);
            }
            results.push(CompResult {
                kernel: if tiled {
                    "matmul_f32_tiled"
                } else {
                    "matmul_f32"
                },
                shape: "[4,32,64]x[4,64,32]",
                elements: TOTAL,
                replay_hash,
                cold_ms,
                warm_ms,
            });
        }
    }

    println!("{{");
    println!("  \"competitor\":\"cpu-rust\",");
    println!("  \"compiler\":\"rustc\",");
    println!("  \"flags\":\"-C opt-level=3 -C overflow-checks=on\",");
    println!("  \"mode\":\"{}\",", mode);
    println!("  \"trials\":{},", trials);
    println!("  \"seed\":{},", seed);
    println!("  \"selfCheckPassed\":true,");
    println!("  \"peakRssKb\":{},", get_peak_rss_kb());
    println!("  \"benchmarks\":[");
    for (idx, r) in results.iter().enumerate() {
        let comma = if idx + 1 < results.len() { "," } else { "" };
        println!(
            "    {{\"kernel\":\"{}\",\"shape\":\"{}\",\"elements\":{},\"replayHash\":\"{:016x}\",\"coldMs\":{:.6},\"warmMs\":{}}}{}",
            r.kernel,
            r.shape,
            r.elements,
            r.replay_hash,
            r.cold_ms,
            fmt_doubles(&r.warm_ms),
            comma
        );
    }
    println!("  ]");
    println!("}}");
}
