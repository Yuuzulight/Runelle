use std::env;
use std::ffi::c_void;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::ptr;
use std::slice;
use std::time::Instant;

const MAX_FUEL: u32 = 10000;
const MAX_REPEAT: i32 = 10000;
const FAULT_OVERFLOW: i64 = 2147483648;
const FAULT_DIVISION: i64 = 2147483649;
const FAULT_LIMIT: i64 = 2147483650;
const FAULT_BOUNDS: i64 = 2147483651;

// Linux x86_64 mmap / mprotect constants for hardware PROT_READ frame storage.
const PROT_READ: i32 = 0x1;
const PROT_WRITE: i32 = 0x2;
const MAP_PRIVATE: i32 = 0x02;
const MAP_ANONYMOUS: i32 = 0x20;
const MAP_FAILED: *mut c_void = !0usize as *mut c_void;

unsafe extern "C" {
    fn mmap(addr: *mut c_void, len: usize, prot: i32, flags: i32, fd: i32, off: isize) -> *mut c_void;
    fn mprotect(addr: *mut c_void, len: usize, prot: i32) -> i32;
    fn munmap(addr: *mut c_void, len: usize) -> i32;
}

#[derive(Clone, Copy)]
struct Observation {
    result: i64,
    remaining: u64,
}

struct Ctx<'a> {
    fuel: u32,
    frame: &'a [u8; 264],
    len: i32,
}

#[inline(always)]
fn charge(c: &mut Ctx<'_>, n: u32) -> Result<(), i64> {
    if c.fuel < n {
        c.fuel = 0;
        return Err(FAULT_LIMIT);
    }
    c.fuel -= n;
    Ok(())
}

#[inline(always)]
fn c_add(a: i32, b: i32) -> Result<i32, i64> {
    a.checked_add(b).ok_or(FAULT_OVERFLOW)
}

#[inline(always)]
fn c_sub(a: i32, b: i32) -> Result<i32, i64> {
    a.checked_sub(b).ok_or(FAULT_OVERFLOW)
}

#[inline(always)]
fn c_mul(a: i32, b: i32) -> Result<i32, i64> {
    a.checked_mul(b).ok_or(FAULT_OVERFLOW)
}

#[inline(always)]
fn c_div(a: i32, b: i32) -> Result<i32, i64> {
    if b == 0 {
        return Err(FAULT_DIVISION);
    }
    if b == -1 && a == i32::MIN {
        return Err(FAULT_OVERFLOW);
    }
    Ok(a / b)
}

#[inline(always)]
fn c_byte(c: &Ctx<'_>, idx: i32) -> Result<i32, i64> {
    if idx < 0 || idx >= c.len {
        return Err(FAULT_BOUNDS);
    }
    Ok(c.frame[8 + idx as usize] as i32)
}

// ========================================================================
// Workload 1: Equivalent checked Rust for stdlib/csv.runelle (12 frames)
// ========================================================================

fn csv_init_fn(c: &mut Ctx<'_>) -> Result<i32, i64> {
    charge(c, 1)?;
    Ok(0)
}

fn csv_plain(c: &mut Ctx<'_>, s: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == 44 { charge(c, 1)?; return Ok(0); }
    charge(c, 4)?;
    if b == 13 { charge(c, 1)?; return Ok(4); }
    charge(c, 4)?;
    if b == 34 {
        charge(c, 4)?;
        if s == 0 { charge(c, 1)?; return Ok(2); }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 4)?;
    if b < 32 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if b < 127 { charge(c, 1)?; return Ok(1); }
    charge(c, 1)?;
    Ok(-1)
}

fn csv_quoted(c: &mut Ctx<'_>, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == 34 { charge(c, 1)?; return Ok(3); }
    charge(c, 4)?;
    if b < 32 {
        charge(c, 4)?;
        if b == 13 { charge(c, 1)?; return Ok(2); }
        charge(c, 4)?;
        if b == 10 { charge(c, 1)?; return Ok(2); }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 4)?;
    if b < 127 { charge(c, 1)?; return Ok(2); }
    charge(c, 1)?;
    Ok(-1)
}

fn csv_after_quote(c: &mut Ctx<'_>, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == 34 { charge(c, 1)?; return Ok(2); }
    charge(c, 4)?;
    if b == 44 { charge(c, 1)?; return Ok(0); }
    charge(c, 4)?;
    if b == 13 { charge(c, 1)?; return Ok(4); }
    charge(c, 1)?;
    Ok(-1)
}

fn csv_step_fn(c: &mut Ctx<'_>, s: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if s < 0 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if s < 2 { charge(c, 3)?; return csv_plain(c, s, b); }
    charge(c, 4)?;
    if s == 2 { charge(c, 2)?; return csv_quoted(c, b); }
    charge(c, 4)?;
    if s == 3 { charge(c, 2)?; return csv_after_quote(c, b); }
    charge(c, 4)?;
    if s == 4 {
        charge(c, 4)?;
        if b == 10 { charge(c, 1)?; return Ok(0); }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 1)?;
    Ok(-1)
}

fn csv_finish_fn(c: &mut Ctx<'_>, s: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if s == 0 { charge(c, 1)?; return Ok(1); }
    charge(c, 4)?;
    if s == 1 { charge(c, 1)?; return Ok(1); }
    charge(c, 3)?;
    Ok(if s == 3 { 1 } else { 0 })
}

fn csv_field_break_fn(c: &mut Ctx<'_>, s: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == 44 {
        charge(c, 4)?;
        if s == 0 { charge(c, 1)?; return Ok(1); }
        charge(c, 4)?;
        if s == 1 { charge(c, 1)?; return Ok(1); }
        charge(c, 3)?;
        return Ok(if s == 3 { 1 } else { 0 });
    }
    charge(c, 1)?;
    Ok(0)
}

fn csv_record_break_fn(c: &mut Ctx<'_>, s: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if s == 4 {
        charge(c, 3)?;
        return Ok(if b == 10 { 1 } else { 0 });
    }
    charge(c, 1)?;
    Ok(0)
}

fn csv_pack(c: &mut Ctx<'_>, st: i32, breaks: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    let m = c_mul(st, 1000)?;
    charge(c, 1)?;
    c_add(m, breaks)
}

fn csv_entry_step(c: &mut Ctx<'_>, acc: i32, i: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if acc < 0 { charge(c, 1)?; return Ok(acc); }
    charge(c, 6)?;
    let st1 = c_div(acc, 1000)?;
    charge(c, 3)?;
    let b1 = c_byte(c, i)?;
    let ns1 = csv_step_fn(c, st1, b1)?;
    charge(c, 1)?;
    if ns1 < 0 { charge(c, 1)?; return Ok(-1); }

    charge(c, 5)?;
    let st2 = c_div(acc, 1000)?;
    charge(c, 3)?;
    let b2 = c_byte(c, i)?;
    let ns2 = csv_step_fn(c, st2, b2)?;

    charge(c, 7)?;
    let st3 = c_div(acc, 1000)?;
    charge(c, 1)?;
    let m3 = c_mul(st3, 1000)?;
    let rem3 = c_sub(acc, m3)?;

    charge(c, 5)?;
    let st4 = c_div(acc, 1000)?;
    charge(c, 3)?;
    let b4 = c_byte(c, i)?;
    let fb = csv_field_break_fn(c, st4, b4)?;

    let delta = if fb != 0 {
        charge(c, 1)?;
        1
    } else {
        charge(c, 5)?;
        let st5 = c_div(acc, 1000)?;
        charge(c, 3)?;
        let b5 = c_byte(c, i)?;
        let rb = csv_record_break_fn(c, st5, b5)?;
        charge(c, 1)?;
        if rb != 0 { 10 } else { 0 }
    };
    let nb = c_add(rem3, delta)?;
    csv_pack(c, ns2, nb)
}

fn csv_entry_finish(c: &mut Ctx<'_>, final_state: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if final_state < 0 { charge(c, 1)?; return Ok(-1); }
    charge(c, 5)?;
    let st1 = c_div(final_state, 1000)?;
    let ok = csv_finish_fn(c, st1)?;
    if ok != 0 {
        charge(c, 6)?;
        let st2 = c_div(final_state, 1000)?;
        charge(c, 1)?;
        let m2 = c_mul(st2, 1000)?;
        return c_sub(final_state, m2);
    }
    charge(c, 1)?;
    Ok(-2)
}

fn run_csv(fuel: u32, frame: &[u8; 264]) -> Observation {
    if fuel > MAX_FUEL {
        return Observation { result: FAULT_LIMIT, remaining: 0 };
    }
    let len = i32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]);
    let mut ctx = Ctx { fuel, frame, len };
    let r = (|| -> Result<i32, i64> {
        charge(&mut ctx, 6)?;
        let s0 = csv_init_fn(&mut ctx)?;
        charge(&mut ctx, 1)?;
        let mut acc = csv_pack(&mut ctx, s0, 0)?;
        if len < 0 || len > MAX_REPEAT {
            return Err(FAULT_LIMIT);
        }
        for i in 0..len {
            acc = csv_entry_step(&mut ctx, acc, i)?;
        }
        csv_entry_finish(&mut ctx, acc)
    })();
    match r {
        Ok(v) => Observation { result: v as i64, remaining: ctx.fuel as u64 },
        Err(code) => Observation { result: code, remaining: ctx.fuel as u64 },
    }
}

// ========================================================================
// Workload 2: Equivalent checked Rust for stdlib/utf8.runelle (6 frames)
// ========================================================================

fn utf8_init_fn(c: &mut Ctx<'_>) -> Result<i32, i64> {
    charge(c, 1)?;
    Ok(0)
}

fn utf8_lead(c: &mut Ctx<'_>, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b < 128 {
        charge(c, 4)?;
        if b < 0 { charge(c, 1)?; return Ok(-1); }
        charge(c, 1)?;
        return Ok(0);
    }
    charge(c, 4)?;
    if b < 194 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if b < 224 { charge(c, 1)?; return Ok(1); }
    charge(c, 4)?;
    if b < 240 {
        charge(c, 4)?;
        if b == 224 { charge(c, 1)?; return Ok(4); }
        charge(c, 4)?;
        if b == 237 { charge(c, 1)?; return Ok(5); }
        charge(c, 1)?;
        return Ok(2);
    }
    charge(c, 4)?;
    if b < 245 {
        charge(c, 4)?;
        if b == 240 { charge(c, 1)?; return Ok(6); }
        charge(c, 4)?;
        if b == 244 { charge(c, 1)?; return Ok(7); }
        charge(c, 1)?;
        return Ok(3);
    }
    charge(c, 1)?;
    Ok(-1)
}

fn utf8_step_fn(c: &mut Ctx<'_>, s: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if s == 0 { charge(c, 2)?; return utf8_lead(c, b); }
    charge(c, 4)?;
    if s < 1 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if b < 128 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if 191 < b { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if s < 4 { charge(c, 3)?; return c_sub(s, 1); }
    charge(c, 4)?;
    if s == 4 {
        charge(c, 4)?;
        if b < 160 { charge(c, 1)?; return Ok(-1); }
        charge(c, 1)?;
        return Ok(1);
    }
    charge(c, 4)?;
    if s == 5 {
        charge(c, 4)?;
        if 159 < b { charge(c, 1)?; return Ok(-1); }
        charge(c, 1)?;
        return Ok(1);
    }
    charge(c, 4)?;
    if s == 6 {
        charge(c, 4)?;
        if b < 144 { charge(c, 1)?; return Ok(-1); }
        charge(c, 1)?;
        return Ok(2);
    }
    charge(c, 4)?;
    if s == 7 {
        charge(c, 4)?;
        if 143 < b { charge(c, 1)?; return Ok(-1); }
        charge(c, 1)?;
        return Ok(2);
    }
    charge(c, 1)?;
    Ok(-1)
}

fn utf8_finish_fn(c: &mut Ctx<'_>, s: i32) -> Result<i32, i64> {
    charge(c, 3)?;
    Ok(if s == 0 { 1 } else { 0 })
}

fn utf8_entry_step(c: &mut Ctx<'_>, state: i32, i: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if state < 0 { charge(c, 1)?; return Ok(state); }
    charge(c, 5)?;
    let b = c_byte(c, i)?;
    utf8_step_fn(c, state, b)
}

fn run_utf8(fuel: u32, frame: &[u8; 264]) -> Observation {
    if fuel > MAX_FUEL {
        return Observation { result: FAULT_LIMIT, remaining: 0 };
    }
    let len = i32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]);
    let mut ctx = Ctx { fuel, frame, len };
    let r = (|| -> Result<i32, i64> {
        charge(&mut ctx, 5)?;
        let mut st = utf8_init_fn(&mut ctx)?;
        if len < 0 || len > MAX_REPEAT {
            return Err(FAULT_LIMIT);
        }
        for i in 0..len {
            st = utf8_entry_step(&mut ctx, st, i)?;
        }
        utf8_finish_fn(&mut ctx, st)
    })();
    match r {
        Ok(v) => Observation { result: v as i64, remaining: ctx.fuel as u64 },
        Err(code) => Observation { result: code, remaining: ctx.fuel as u64 },
    }
}

// ========================================================================
// Workload 3: Equivalent checked Rust for stdlib/math + stdlib/signed
// (35 frames, extended profile flat-struct SROA + nested multi-repeat)
// ========================================================================

#[derive(Clone, Copy)]
struct Pair { a: i32, b: i32 }

#[derive(Clone, Copy)]
struct PowState { acc: i32, base: i32, exp: i32 }

#[derive(Clone, Copy)]
struct SqrtState { low: i32, high: i32, target: i32 }

#[derive(Clone, Copy)]
struct Width { rest: i32, count: i32 }

#[derive(Clone, Copy)]
struct FmtState { val: i32, hash: i32 }

fn m_trap_limit(c: &mut Ctx<'_>) -> Result<i32, i64> {
    charge(c, 3)?;
    // repeat(-1, 0, trapStep) faults Limit while preserving remaining fuel.
    Err(FAULT_LIMIT)
}

fn m_min(c: &mut Ctx<'_>, a: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if a < b { charge(c, 1)?; Ok(a) } else { charge(c, 1)?; Ok(b) }
}

fn m_abs(c: &mut Ctx<'_>, x: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if x < 0 { charge(c, 3)?; c_sub(0, x) } else { charge(c, 1)?; Ok(x) }
}

fn m_neg_abs(c: &mut Ctx<'_>, x: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if x < 0 { charge(c, 1)?; Ok(x) } else { charge(c, 3)?; c_sub(0, x) }
}

fn m_rem(c: &mut Ctx<'_>, a: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == -1 { charge(c, 1)?; return Ok(0); }
    charge(c, 6)?;
    let q = c_div(a, b)?;
    charge(c, 1)?;
    let p = c_mul(q, b)?;
    c_sub(a, p)
}

fn m_gcd_step(c: &mut Ctx<'_>, p: Pair) -> Result<Pair, i64> {
    charge(c, 5)?;
    if p.b == 0 {
        charge(c, 1)?;
        return Ok(p);
    }
    charge(c, 8)?;
    let r = m_rem(c, p.a, p.b)?;
    Ok(Pair { a: p.b, b: r })
}

fn m_gcd(c: &mut Ctx<'_>, a: i32, b: i32) -> Result<i32, i64> {
    charge(c, 8)?;
    let na = m_neg_abs(c, a)?;
    charge(c, 2)?;
    let nb = m_neg_abs(c, b)?;
    let mut p = Pair { a: na, b: nb };
    for _ in 0..48 {
        p = m_gcd_step(c, p)?;
    }
    c_sub(0, p.a)
}

fn m_lcm(c: &mut Ctx<'_>, a: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if a == 0 { charge(c, 1)?; return Ok(0); }
    charge(c, 4)?;
    if b == 0 { charge(c, 1)?; return Ok(0); }
    charge(c, 4)?;
    let aa = m_abs(c, a)?;
    charge(c, 3)?;
    let g = m_gcd(c, a, b)?;
    let q = c_div(aa, g)?;
    charge(c, 2)?;
    let ab = m_abs(c, b)?;
    c_mul(q, ab)
}

fn m_is_odd(c: &mut Ctx<'_>, n: i32) -> Result<i32, i64> {
    charge(c, 5)?;
    let r = m_rem(c, n, 2)?;
    charge(c, 1)?;
    Ok(if r != 0 { 1 } else { 0 })
}

fn m_pow_step(c: &mut Ctx<'_>, s: PowState) -> Result<PowState, i64> {
    charge(c, 5)?;
    if s.exp == 0 {
        charge(c, 1)?;
        return Ok(s);
    }
    charge(c, 4)?;
    let odd = m_is_odd(c, s.exp)?;
    if odd != 0 {
        charge(c, 5)?;
        if s.exp == 1 {
            charge(c, 6)?;
            let na = c_mul(s.acc, s.base)?;
            charge(c, 3)?;
            return Ok(PowState { acc: na, base: s.base, exp: 0 });
        }
        charge(c, 6)?;
        let na = c_mul(s.acc, s.base)?;
        charge(c, 5)?;
        let nb = c_mul(s.base, s.base)?;
        charge(c, 4)?;
        let ne = c_div(s.exp, 2)?;
        return Ok(PowState { acc: na, base: nb, exp: ne });
    }
    charge(c, 8)?;
    let nb = c_mul(s.base, s.base)?;
    charge(c, 4)?;
    let ne = c_div(s.exp, 2)?;
    Ok(PowState { acc: s.acc, base: nb, exp: ne })
}

fn m_pow(c: &mut Ctx<'_>, base: i32, exp: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if exp < 0 { charge(c, 3)?; return c_div(1, 0); }
    charge(c, 4)?;
    if exp == 0 { charge(c, 1)?; return Ok(1); }
    charge(c, 4)?;
    if base == 0 { charge(c, 1)?; return Ok(0); }
    charge(c, 4)?;
    if base == 1 { charge(c, 1)?; return Ok(1); }
    charge(c, 4)?;
    if base == -1 {
        charge(c, 3)?;
        let odd = m_is_odd(c, exp)?;
        charge(c, 1)?;
        return Ok(if odd != 0 { -1 } else { 1 });
    }
    charge(c, 7)?;
    let mut st = PowState { acc: 1, base, exp };
    for _ in 0..32 {
        st = m_pow_step(c, st)?;
    }
    Ok(st.acc)
}

#[inline(always)]
fn m_sqrt_mid(c: &mut Ctx<'_>, s: SqrtState) -> Result<i32, i64> {
    charge(c, 9)?;
    let diff = c_sub(s.high, s.low)?;
    charge(c, 1)?;
    let half = c_div(diff, 2)?;
    c_add(s.low, half)
}

fn m_sqrt_step(c: &mut Ctx<'_>, s: SqrtState) -> Result<SqrtState, i64> {
    charge(c, 6)?;
    if s.high < s.low {
        charge(c, 1)?;
        return Ok(s);
    }
    charge(c, 5)?;
    let m1 = m_sqrt_mid(c, s)?;
    let m2 = m_sqrt_mid(c, s)?;
    let sq = c_mul(m1, m2)?;
    if s.target < sq {
        charge(c, 4)?;
        let m3 = m_sqrt_mid(c, s)?;
        charge(c, 1)?;
        let nh = c_sub(m3, 1)?;
        charge(c, 2)?;
        return Ok(SqrtState { low: s.low, high: nh, target: s.target });
    }
    charge(c, 2)?;
    let m3 = m_sqrt_mid(c, s)?;
    charge(c, 1)?;
    let nl = c_add(m3, 1)?;
    charge(c, 4)?;
    Ok(SqrtState { low: nl, high: s.high, target: s.target })
}

fn m_isqrt(c: &mut Ctx<'_>, n: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if n < 0 { charge(c, 3)?; return c_div(1, 0); }
    charge(c, 4)?;
    if n < 2 { charge(c, 1)?; return Ok(n); }
    charge(c, 8)?;
    let hi = m_min(c, n, 46340)?;
    charge(c, 1)?;
    let mut st = SqrtState { low: 1, high: hi, target: n };
    for _ in 0..18 {
        st = m_sqrt_step(c, st)?;
    }
    Ok(st.high)
}

fn m_scale_factor(c: &mut Ctx<'_>, scale: i32) -> Result<i32, i64> {
    const POW10: [i32; 9] = [
        1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000,
    ];
    charge(c, 4)?;
    if scale < 0 { charge(c, 1)?; return m_trap_limit(c); }
    charge(c, 4)?;
    if 9 < scale { charge(c, 1)?; return m_trap_limit(c); }
    for (k, &v) in POW10.iter().enumerate() {
        charge(c, 4)?;
        if scale == k as i32 { charge(c, 1)?; return Ok(v); }
    }
    charge(c, 1)?;
    Ok(1000000000)
}

fn m_fixed_mul(c: &mut Ctx<'_>, a: i32, b: i32, scale: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    let p = c_mul(a, b)?;
    charge(c, 2)?;
    let sf = m_scale_factor(c, scale)?;
    c_div(p, sf)
}

fn s_advance(c: &mut Ctx<'_>, w: Width) -> Result<Width, i64> {
    charge(c, 5)?;
    if w.rest == 0 {
        charge(c, 1)?;
        return Ok(w);
    }
    charge(c, 5)?;
    let nr = c_div(w.rest, 10)?;
    charge(c, 4)?;
    let nc = c_add(w.count, 1)?;
    Ok(Width { rest: nr, count: nc })
}

fn s_decimal_width(c: &mut Ctx<'_>, x: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if x == 0 { charge(c, 1)?; return Ok(1); }
    charge(c, 9)?;
    charge(c, 1)?;
    let mut w = Width { rest: x, count: if x < 0 { 1 } else { 0 } };
    for _ in 0..10 {
        w = s_advance(c, w)?;
    }
    Ok(w.count)
}

fn b_in_range(c: &mut Ctx<'_>, x: i32, low: i32, high: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if x < low { charge(c, 1)?; return Ok(0); }
    charge(c, 3)?;
    Ok(if x < high { 1 } else { 0 })
}

fn b_valid_index(c: &mut Ctx<'_>, i: i32, size: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    b_in_range(c, i, 0, size)
}

fn sc_absolute(c: &mut Ctx<'_>, x: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if x < 0 { charge(c, 3)?; c_sub(0, x) } else { charge(c, 1)?; Ok(x) }
}

fn sc_remainder(c: &mut Ctx<'_>, x: i32, y: i32) -> Result<i32, i64> {
    charge(c, 6)?;
    let q = c_div(x, y)?;
    charge(c, 1)?;
    let p = c_mul(q, y)?;
    c_sub(x, p)
}

fn s_shift(c: &mut Ctx<'_>, x: i32) -> Result<i32, i64> {
    charge(c, 3)?;
    c_div(x, 10)
}

fn s_sign_at(c: &mut Ctx<'_>, x: i32, i: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if i == 0 {
        charge(c, 3)?;
        return Ok(if x < 0 { 1 } else { 0 });
    }
    charge(c, 1)?;
    Ok(0)
}

fn s_at(c: &mut Ctx<'_>, x: i32, i: i32, width: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    let ok = b_valid_index(c, i, width)?;
    if ok == 0 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    let neg = s_sign_at(c, x, i)?;
    if neg != 0 { charge(c, 1)?; return Ok(45); }
    charge(c, 9)?;
    let t1 = c_sub(width, 1)?;
    charge(c, 1)?;
    let cnt = c_sub(t1, i)?;
    charge(c, 1)?;
    if cnt < 0 || cnt > MAX_REPEAT {
        return Err(FAULT_LIMIT);
    }
    let mut v = x;
    for _ in 0..cnt {
        v = s_shift(c, v)?;
    }
    charge(c, 1)?;
    let r = sc_remainder(c, v, 10)?;
    let a = sc_absolute(c, r)?;
    c_add(48, a)
}

fn s_decimal_byte(c: &mut Ctx<'_>, x: i32, i: i32) -> Result<i32, i64> {
    charge(c, 5)?;
    let w = s_decimal_width(c, x)?;
    s_at(c, x, i, w)
}

fn md_hi32(c: &mut Ctx<'_>, b3: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b3 < 128 {
        charge(c, 3)?;
        return c_mul(b3, 16777216);
    }
    charge(c, 4)?;
    let d = c_sub(b3, 256)?;
    charge(c, 1)?;
    c_mul(d, 16777216)
}

fn md_i32le(c: &mut Ctx<'_>, off: i32) -> Result<i32, i64> {
    charge(c, 7)?;
    let o3 = c_add(off, 3)?;
    let b3 = c_byte(c, o3)?;
    let h = md_hi32(c, b3)?;

    charge(c, 4)?;
    let b0 = c_byte(c, off)?;

    charge(c, 7)?;
    let o1 = c_add(off, 1)?;
    let b1 = c_byte(c, o1)?;
    charge(c, 1)?;
    let m1 = c_mul(b1, 256)?;

    charge(c, 6)?;
    let o2 = c_add(off, 2)?;
    let b2 = c_byte(c, o2)?;
    charge(c, 1)?;
    let m2 = c_mul(b2, 65536)?;

    let s12 = c_add(m1, m2)?;
    let s012 = c_add(b0, s12)?;
    c_add(h, s012)
}

fn md_fmt_step(c: &mut Ctx<'_>, st: FmtState, i: i32) -> Result<FmtState, i64> {
    charge(c, 9)?;
    let rh = m_rem(c, st.hash, 65521)?;
    charge(c, 1)?;
    let m = c_mul(rh, 131)?;
    charge(c, 4)?;
    let db = s_decimal_byte(c, st.val, i)?;
    let nh = c_add(m, db)?;
    Ok(FmtState { val: st.val, hash: nh })
}

fn md_format_decimal(c: &mut Ctx<'_>, x: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    let cnt = s_decimal_width(c, x)?;
    charge(c, 3)?;
    if cnt < 0 || cnt > MAX_REPEAT {
        return Err(FAULT_LIMIT);
    }
    let mut st = FmtState { val: x, hash: 0 };
    for i in 0..cnt {
        st = md_fmt_step(c, st, i)?;
    }
    Ok(st.hash)
}

fn md_dispatch(c: &mut Ctx<'_>, op: i32, a: i32, b: i32, cc: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if op == 0 { charge(c, 3)?; return m_gcd(c, a, b); }
    charge(c, 4)?;
    if op == 1 { charge(c, 3)?; return m_pow(c, a, b); }
    charge(c, 4)?;
    if op == 2 { charge(c, 2)?; return m_isqrt(c, a); }
    charge(c, 4)?;
    if op == 3 { charge(c, 3)?; return m_lcm(c, a, b); }
    charge(c, 4)?;
    if op == 4 { charge(c, 4)?; return m_fixed_mul(c, a, b, cc); }
    charge(c, 4)?;
    if op == 5 { charge(c, 2)?; return s_decimal_width(c, a); }
    charge(c, 4)?;
    if op == 6 { charge(c, 3)?; return s_decimal_byte(c, a, b); }
    charge(c, 4)?;
    if op == 7 { charge(c, 2)?; return md_format_decimal(c, a); }
    charge(c, 1)?;
    Ok(-1)
}

fn md_mix(c: &mut Ctx<'_>, acc: i32, v: i32) -> Result<i32, i64> {
    charge(c, 5)?;
    let ra = m_rem(c, acc, 65521)?;
    charge(c, 1)?;
    let m = c_mul(ra, 31)?;
    charge(c, 3)?;
    let rv = m_rem(c, v, 65521)?;
    c_add(m, rv)
}

fn md_run_at(c: &mut Ctx<'_>, off: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    let op = c_byte(c, off)?;
    charge(c, 4)?;
    let o1 = c_add(off, 1)?;
    let a = md_i32le(c, o1)?;
    charge(c, 4)?;
    let o5 = c_add(off, 5)?;
    let b = md_i32le(c, o5)?;
    charge(c, 4)?;
    let o9 = c_add(off, 9)?;
    let cc = md_i32le(c, o9)?;
    md_dispatch(c, op, a, b, cc)
}

fn md_fold_step(c: &mut Ctx<'_>, acc: i32, idx: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if idx == 0 {
        charge(c, 6)?;
        let m = c_mul(idx, 13)?;
        let off = c_add(1, m)?;
        return md_run_at(c, off);
    }
    charge(c, 8)?;
    let m = c_mul(idx, 13)?;
    let off = c_add(1, m)?;
    let v = md_run_at(c, off)?;
    md_mix(c, acc, v)
}

fn run_math(fuel: u32, frame: &[u8; 264]) -> Observation {
    if fuel > MAX_FUEL {
        return Observation { result: FAULT_LIMIT, remaining: 0 };
    }
    let len = i32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]);
    let mut ctx = Ctx { fuel, frame, len };
    let r = (|| -> Result<i32, i64> {
        charge(&mut ctx, 4)?;
        let cnt = c_byte(&ctx, 0)?;
        charge(&mut ctx, 1)?;
        if cnt < 0 || cnt > MAX_REPEAT {
            return Err(FAULT_LIMIT);
        }
        let mut acc = 0;
        for idx in 0..cnt {
            acc = md_fold_step(&mut ctx, acc, idx)?;
        }
        Ok(acc)
    })();
    match r {
        Ok(v) => Observation { result: v as i64, remaining: ctx.fuel as u64 },
        Err(code) => Observation { result: code, remaining: ctx.fuel as u64 },
    }
}

// ========================================================================
// Shared benchmark host driver (hardware PROT_READ frames + VmHWM RSS)
// ========================================================================

#[inline(always)]
fn mix64(mut h: u64, res: i64, rem: u64) -> u64 {
    h ^= (res as u64)
        .wrapping_add(0x9e3779b97f4a7c15)
        .wrapping_add(h << 6)
        .wrapping_add(h >> 2);
    h ^= rem
        .wrapping_add(0xbf58476d1ce4e5b9)
        .wrapping_add(h << 6)
        .wrapping_add(h >> 2);
    h
}

fn validate_frame_v1(f: &[u8; 264]) -> bool {
    let ver = u32::from_le_bytes([f[0], f[1], f[2], f[3]]);
    let len = i32::from_le_bytes([f[4], f[5], f[6], f[7]]);
    if ver != 1 || !(0..=256).contains(&len) {
        return false;
    }
    f[(8 + len as usize)..264].iter().all(|&b| b == 0)
}

fn read_vm_hwm_kb() -> u64 {
    if let Ok(s) = fs::read_to_string("/proc/self/status") {
        for line in s.lines() {
            if let Some(rest) = line.strip_prefix("VmHWM:") {
                if let Some(num) = rest.split_whitespace().next() {
                    if let Ok(v) = num.parse::<u64>() {
                        return v;
                    }
                }
            }
        }
    }
    0
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 4 || args.len() > 5 {
        eprintln!("Usage: {} <csv|utf8|math> <batch.bin> <reps> [dump.bin]", args[0]);
        std::process::exit(2);
    }
    let wl: u8 = match args[1].as_str() {
        "csv" => 0,
        "utf8" => 1,
        "math" => 2,
        _ => std::process::exit(3),
    };
    let reps: u32 = args[3].parse().unwrap_or(0);
    if reps == 0 {
        std::process::exit(4);
    }

    let mut fp = File::open(&args[2]).unwrap();
    let mut hdr = [0u8; 4];
    fp.read_exact(&mut hdr).unwrap();
    let count = u32::from_le_bytes(hdr) as usize;
    if count == 0 {
        std::process::exit(5);
    }

    let mut fuels: Vec<u32> = Vec::with_capacity(count);
    let frames_bytes = count * 264;
    let mmap_bytes = (frames_bytes + 4095) & !4095usize;
    let raw_ptr = unsafe {
        mmap(
            ptr::null_mut(),
            mmap_bytes,
            PROT_READ | PROT_WRITE,
            MAP_PRIVATE | MAP_ANONYMOUS,
            -1,
            0,
        )
    };
    if raw_ptr == MAP_FAILED {
        std::process::exit(6);
    }

    {
        let rw_frames = unsafe { slice::from_raw_parts_mut(raw_ptr as *mut [u8; 264], count) };
        for frame in rw_frames.iter_mut() {
            let mut fb = [0u8; 4];
            fp.read_exact(&mut fb).unwrap();
            fuels.push(u32::from_le_bytes(fb));
            fp.read_exact(frame).unwrap();
            assert!(validate_frame_v1(frame));
        }
    }

    // Enforce hardware read-only frame storage once at boundary.
    if unsafe { mprotect(raw_ptr, mmap_bytes, PROT_READ) } != 0 {
        unsafe { munmap(raw_ptr, mmap_bytes) };
        std::process::exit(7);
    }

    let ro_frames: &[[u8; 264]] =
        unsafe { slice::from_raw_parts(raw_ptr as *const [u8; 264], count) };
    let mut last_out = vec![Observation { result: 0, remaining: 0 }; count];

    let t0 = Instant::now();
    let mut checksum = 0u64;
    match wl {
        0 => {
            for i in 0..count {
                let o = run_csv(fuels[i], &ro_frames[i]);
                last_out[i] = o;
                checksum = mix64(checksum, o.result, o.remaining);
            }
        }
        1 => {
            for i in 0..count {
                let o = run_utf8(fuels[i], &ro_frames[i]);
                last_out[i] = o;
                checksum = mix64(checksum, o.result, o.remaining);
            }
        }
        _ => {
            for i in 0..count {
                let o = run_math(fuels[i], &ro_frames[i]);
                last_out[i] = o;
                checksum = mix64(checksum, o.result, o.remaining);
            }
        }
    }
    let cold_ns = t0.elapsed().as_nanos() as u64;

    let mut warm_sum = 0u64;
    let w0 = Instant::now();
    match wl {
        0 => {
            for _ in 0..reps {
                for i in 0..count {
                    let o = run_csv(fuels[i], &ro_frames[i]);
                    warm_sum = mix64(warm_sum, o.result, o.remaining);
                }
            }
        }
        1 => {
            for _ in 0..reps {
                for i in 0..count {
                    let o = run_utf8(fuels[i], &ro_frames[i]);
                    warm_sum = mix64(warm_sum, o.result, o.remaining);
                }
            }
        }
        _ => {
            for _ in 0..reps {
                for i in 0..count {
                    let o = run_math(fuels[i], &ro_frames[i]);
                    warm_sum = mix64(warm_sum, o.result, o.remaining);
                }
            }
        }
    }
    let warm_ns = w0.elapsed().as_nanos() as u64;

    if args.len() == 5 {
        let mut df = File::create(&args[4]).unwrap();
        for o in &last_out {
            df.write_all(&o.result.to_le_bytes()).unwrap();
            df.write_all(&o.remaining.to_le_bytes()).unwrap();
        }
    }

    let rss_kb = read_vm_hwm_kb();
    println!(
        "{{\"cold_ns\":{},\"warm_ns\":{},\"reps\":{},\"count\":{},\"checksum\":\"{:016x}\",\"warm_checksum\":\"{:016x}\",\"rss_kb\":{}}}",
        cold_ns, warm_ns, reps, count, checksum, warm_sum, rss_kb
    );

    unsafe { munmap(raw_ptr, mmap_bytes) };
}
