use std::env;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::time::Instant;

const MAX_FUEL: u32 = 10000;
const MAX_REPEAT: u32 = 10000;
const FAULT_OVERFLOW: i64 = 2147483648;
const FAULT_DIVISION: i64 = 2147483649;
const FAULT_LIMIT: i64 = 2147483650;
const FAULT_BOUNDS: i64 = 2147483651;

const MODE_STRIDE: i32 = 262144;
const KEY_BIT: i32 = 131072;
const DEPTH_CAP: i32 = 65536;
const FIN_DONE: i32 = 786433;
const FIN_NZERO: i32 = 3670017;
const FIN_NINT: i32 = 3932161;
const FIN_NFRAC: i32 = 4456449;
const FIN_NEDIG: i32 = 5242881;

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

fn j_is_ws(c: &mut Ctx<'_>, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == 32 { charge(c, 1)?; return Ok(1); }
    charge(c, 4)?;
    if b == 10 { charge(c, 1)?; return Ok(1); }
    charge(c, 4)?;
    if b == 13 { charge(c, 1)?; return Ok(1); }
    charge(c, 3)?;
    Ok(if b == 9 { 1 } else { 0 })
}

fn j_is_digit(c: &mut Ctx<'_>, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b < 48 { charge(c, 1)?; return Ok(0); }
    charge(c, 3)?;
    Ok(if b < 58 { 1 } else { 0 })
}

fn j_is_digit19(c: &mut Ctx<'_>, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b < 49 { charge(c, 1)?; return Ok(0); }
    charge(c, 3)?;
    Ok(if b < 58 { 1 } else { 0 })
}

fn j_is_hex(c: &mut Ctx<'_>, b: i32) -> Result<i32, i64> {
    charge(c, 3)?;
    if j_is_digit(c, b)? != 0 { charge(c, 1)?; return Ok(1); }
    charge(c, 4)?;
    if b < 65 { charge(c, 1)?; return Ok(0); }
    charge(c, 4)?;
    if b < 71 { charge(c, 1)?; return Ok(1); }
    charge(c, 4)?;
    if b < 97 { charge(c, 1)?; return Ok(0); }
    charge(c, 3)?;
    Ok(if b < 103 { 1 } else { 0 })
}

fn j_is_escape_char(c: &mut Ctx<'_>, b: i32) -> Result<i32, i64> {
    const ESC: [i32; 8] = [34, 92, 47, 98, 102, 110, 114, 116];
    for e in ESC {
        charge(c, 4)?;
        if b == e { charge(c, 1)?; return Ok(1); }
    }
    charge(c, 3)?;
    Ok(if b == 117 { 1 } else { 0 })
}

fn j_pack(c: &mut Ctx<'_>, mode: i32, rem: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    let m = c_mul(mode, MODE_STRIDE)?;
    charge(c, 1)?;
    c_add(m, rem)
}

fn j_after_val(c: &mut Ctx<'_>, stack: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if stack < 1 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if stack == 1 { charge(c, 1)?; return Ok(FIN_DONE); }
    charge(c, 3)?;
    j_pack(c, 2, stack)
}

fn j_is_obj_top(c: &mut Ctx<'_>, stack: i32) -> Result<i32, i64> {
    charge(c, 7)?;
    let q = c_div(stack, 2)?;
    charge(c, 1)?;
    let p = c_mul(q, 2)?;
    let r = c_sub(stack, p)?;
    charge(c, 1)?;
    Ok(if r == 1 { 1 } else { 0 })
}

fn j_push_arr(c: &mut Ctx<'_>, stack: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if stack < DEPTH_CAP {
        charge(c, 5)?;
        let s2 = c_mul(stack, 2)?;
        j_pack(c, 4, s2)
    } else {
        charge(c, 1)?;
        Ok(-1)
    }
}

fn j_push_obj(c: &mut Ctx<'_>, stack: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if stack < DEPTH_CAP {
        charge(c, 6)?;
        let s2 = c_mul(stack, 2)?;
        charge(c, 1)?;
        let s2p1 = c_add(s2, 1)?;
        j_pack(c, 5, s2p1)
    } else {
        charge(c, 1)?;
        Ok(-1)
    }
}

fn j_start_val(c: &mut Ctx<'_>, stack: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == 34 { charge(c, 3)?; return j_pack(c, 1, stack); }
    charge(c, 4)?;
    if b == 123 { charge(c, 2)?; return j_push_obj(c, stack); }
    charge(c, 4)?;
    if b == 91 { charge(c, 2)?; return j_push_arr(c, stack); }
    charge(c, 4)?;
    if b == 45 { charge(c, 3)?; return j_pack(c, 13, stack); }
    charge(c, 4)?;
    if b == 48 { charge(c, 3)?; return j_pack(c, 14, stack); }
    charge(c, 3)?;
    if j_is_digit19(c, b)? != 0 { charge(c, 3)?; return j_pack(c, 15, stack); }
    charge(c, 4)?;
    if b == 116 { charge(c, 3)?; return j_pack(c, 21, stack); }
    charge(c, 4)?;
    if b == 102 { charge(c, 3)?; return j_pack(c, 24, stack); }
    charge(c, 4)?;
    if b == 110 { charge(c, 3)?; return j_pack(c, 28, stack); }
    charge(c, 1)?;
    Ok(-1)
}

fn j_on_after_byte(c: &mut Ctx<'_>, stack: i32, b: i32) -> Result<i32, i64> {
    charge(c, 3)?;
    if j_is_ws(c, b)? != 0 { charge(c, 2)?; return j_after_val(c, stack); }
    charge(c, 4)?;
    if stack == 1 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if b == 44 {
        charge(c, 3)?;
        let top = j_is_obj_top(c, stack)?;
        charge(c, 3)?;
        return j_pack(c, if top != 0 { 6 } else { 0 }, stack);
    }
    charge(c, 4)?;
    if b == 93 {
        charge(c, 3)?;
        let top = j_is_obj_top(c, stack)?;
        if top != 0 { charge(c, 1)?; return Ok(-1); }
        charge(c, 4)?;
        let half = c_div(stack, 2)?;
        return j_after_val(c, half);
    }
    charge(c, 4)?;
    if b == 125 {
        charge(c, 3)?;
        let top = j_is_obj_top(c, stack)?;
        if top != 0 {
            charge(c, 4)?;
            let half = c_div(stack, 2)?;
            return j_after_val(c, half);
        }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 1)?;
    Ok(-1)
}

fn j_close_str(c: &mut Ctx<'_>, rem: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if rem == 0 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if rem == KEY_BIT { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if rem < KEY_BIT { charge(c, 2)?; return j_after_val(c, rem); }
    charge(c, 5)?;
    let s = c_sub(rem, KEY_BIT)?;
    j_pack(c, 7, s)
}

fn j_on_esc(c: &mut Ctx<'_>, rem: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == 117 { charge(c, 3)?; return j_pack(c, 9, rem); }
    charge(c, 3)?;
    if j_is_escape_char(c, b)? != 0 { charge(c, 3)?; return j_pack(c, 1, rem); }
    charge(c, 1)?;
    Ok(-1)
}

fn j_on_uhex(c: &mut Ctx<'_>, mode: i32, rem: i32, b: i32) -> Result<i32, i64> {
    charge(c, 3)?;
    if j_is_hex(c, b)? != 0 {
        charge(c, 4)?;
        if mode == 12 { charge(c, 3)?; return j_pack(c, 1, rem); }
        charge(c, 4)?;
        let m1 = c_add(mode, 1)?;
        charge(c, 1)?;
        return j_pack(c, m1, rem);
    }
    charge(c, 1)?;
    Ok(-1)
}

fn j_on_struct(c: &mut Ctx<'_>, mode: i32, state: i32, rem: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if mode == 2 {
        charge(c, 3)?;
        if j_is_ws(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
        charge(c, 3)?;
        return j_on_after_byte(c, rem, b);
    }
    charge(c, 4)?;
    if mode == 3 {
        charge(c, 3)?;
        let ws = j_is_ws(c, b)?;
        charge(c, 1)?;
        return Ok(if ws != 0 { state } else { -1 });
    }
    charge(c, 4)?;
    if mode == 4 {
        charge(c, 3)?;
        if j_is_ws(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
        charge(c, 4)?;
        if b == 93 {
            charge(c, 4)?;
            let half = c_div(rem, 2)?;
            return j_after_val(c, half);
        }
        charge(c, 3)?;
        return j_start_val(c, rem, b);
    }
    charge(c, 4)?;
    if mode == 5 {
        charge(c, 3)?;
        if j_is_ws(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
        charge(c, 4)?;
        if b == 125 {
            charge(c, 4)?;
            let half = c_div(rem, 2)?;
            return j_after_val(c, half);
        }
        charge(c, 4)?;
        if b == 34 {
            charge(c, 5)?;
            let k = c_add(KEY_BIT, rem)?;
            return j_pack(c, 1, k);
        }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 4)?;
    if mode == 6 {
        charge(c, 3)?;
        if j_is_ws(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
        charge(c, 4)?;
        if b == 34 {
            charge(c, 5)?;
            let k = c_add(KEY_BIT, rem)?;
            return j_pack(c, 1, k);
        }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 3)?;
    if j_is_ws(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
    charge(c, 4)?;
    if b == 58 { charge(c, 3)?; return j_pack(c, 0, rem); }
    charge(c, 1)?;
    Ok(-1)
}

fn j_on_num_dot_exp(c: &mut Ctx<'_>, stack: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b == 46 { charge(c, 3)?; return j_pack(c, 16, stack); }
    charge(c, 4)?;
    if b == 101 { charge(c, 3)?; return j_pack(c, 18, stack); }
    charge(c, 4)?;
    if b == 69 { charge(c, 3)?; return j_pack(c, 18, stack); }
    charge(c, 3)?;
    j_on_after_byte(c, stack, b)
}

fn j_on_num_hi(c: &mut Ctx<'_>, mode: i32, state: i32, stack: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if mode == 17 {
        charge(c, 3)?;
        if j_is_digit(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
        charge(c, 4)?;
        if b == 101 { charge(c, 3)?; return j_pack(c, 18, stack); }
        charge(c, 4)?;
        if b == 69 { charge(c, 3)?; return j_pack(c, 18, stack); }
        charge(c, 3)?;
        return j_on_after_byte(c, stack, b);
    }
    charge(c, 4)?;
    if mode == 18 {
        charge(c, 3)?;
        if j_is_digit(c, b)? != 0 { charge(c, 3)?; return j_pack(c, 20, stack); }
        charge(c, 4)?;
        if b == 43 { charge(c, 3)?; return j_pack(c, 19, stack); }
        charge(c, 4)?;
        if b == 45 { charge(c, 3)?; return j_pack(c, 19, stack); }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 4)?;
    if mode == 19 {
        charge(c, 3)?;
        if j_is_digit(c, b)? != 0 { charge(c, 3)?; return j_pack(c, 20, stack); }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 3)?;
    if j_is_digit(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
    charge(c, 3)?;
    j_on_after_byte(c, stack, b)
}

fn j_on_num(c: &mut Ctx<'_>, mode: i32, state: i32, stack: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if mode == 15 {
        charge(c, 3)?;
        if j_is_digit(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
        charge(c, 3)?;
        return j_on_num_dot_exp(c, stack, b);
    }
    charge(c, 4)?;
    if mode < 17 {
        charge(c, 4)?;
        if mode == 13 {
            charge(c, 4)?;
            if b == 48 { charge(c, 3)?; return j_pack(c, 14, stack); }
            charge(c, 3)?;
            if j_is_digit19(c, b)? != 0 { charge(c, 3)?; return j_pack(c, 15, stack); }
            charge(c, 1)?;
            return Ok(-1);
        }
        charge(c, 4)?;
        if mode == 14 { charge(c, 3)?; return j_on_num_dot_exp(c, stack, b); }
        charge(c, 3)?;
        if j_is_digit(c, b)? != 0 { charge(c, 3)?; return j_pack(c, 17, stack); }
        charge(c, 1)?;
        return Ok(-1);
    }
    charge(c, 5)?;
    j_on_num_hi(c, mode, state, stack, b)
}

fn j_on_lit(c: &mut Ctx<'_>, mode: i32, stack: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if mode < 24 {
        charge(c, 4)?;
        if mode == 21 {
            charge(c, 4)?;
            if b == 114 { charge(c, 3)?; return j_pack(c, 22, stack); }
            charge(c, 1)?; return Ok(-1);
        }
        charge(c, 4)?;
        if mode == 22 {
            charge(c, 4)?;
            if b == 117 { charge(c, 3)?; return j_pack(c, 23, stack); }
            charge(c, 1)?; return Ok(-1);
        }
        charge(c, 4)?;
        if b == 101 { charge(c, 2)?; return j_after_val(c, stack); }
        charge(c, 1)?; return Ok(-1);
    }
    charge(c, 4)?;
    if mode < 28 {
        charge(c, 4)?;
        if mode == 24 {
            charge(c, 4)?;
            if b == 97 { charge(c, 3)?; return j_pack(c, 25, stack); }
            charge(c, 1)?; return Ok(-1);
        }
        charge(c, 4)?;
        if mode == 25 {
            charge(c, 4)?;
            if b == 108 { charge(c, 3)?; return j_pack(c, 26, stack); }
            charge(c, 1)?; return Ok(-1);
        }
        charge(c, 4)?;
        if mode == 26 {
            charge(c, 4)?;
            if b == 115 { charge(c, 3)?; return j_pack(c, 27, stack); }
            charge(c, 1)?; return Ok(-1);
        }
        charge(c, 4)?;
        if b == 101 { charge(c, 2)?; return j_after_val(c, stack); }
        charge(c, 1)?; return Ok(-1);
    }
    charge(c, 4)?;
    if mode == 28 {
        charge(c, 4)?;
        if b == 117 { charge(c, 3)?; return j_pack(c, 29, stack); }
        charge(c, 1)?; return Ok(-1);
    }
    charge(c, 4)?;
    if mode == 29 {
        charge(c, 4)?;
        if b == 108 { charge(c, 3)?; return j_pack(c, 30, stack); }
        charge(c, 1)?; return Ok(-1);
    }
    charge(c, 4)?;
    if b == 108 { charge(c, 2)?; return j_after_val(c, stack); }
    charge(c, 1)?;
    Ok(-1)
}

fn j_in_range(c: &mut Ctx<'_>, b: i32, lo: i32, hi: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if b < lo { charge(c, 1)?; return Ok(0); }
    charge(c, 4)?;
    Ok(if !(hi < b) { 1 } else { 0 })
}

fn j_on_str_utf8(c: &mut Ctx<'_>, rem: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if rem == 0 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if rem == KEY_BIT { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if b < 194 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if b < 224 { charge(c, 3)?; return j_pack(c, 31, rem); }
    charge(c, 4)?;
    if b == 224 { charge(c, 3)?; return j_pack(c, 34, rem); }
    charge(c, 4)?;
    if b < 237 { charge(c, 3)?; return j_pack(c, 32, rem); }
    charge(c, 4)?;
    if b == 237 { charge(c, 3)?; return j_pack(c, 35, rem); }
    charge(c, 4)?;
    if b < 240 { charge(c, 3)?; return j_pack(c, 32, rem); }
    charge(c, 4)?;
    if b == 240 { charge(c, 3)?; return j_pack(c, 36, rem); }
    charge(c, 4)?;
    if b < 244 { charge(c, 3)?; return j_pack(c, 33, rem); }
    charge(c, 4)?;
    if b == 244 { charge(c, 3)?; return j_pack(c, 37, rem); }
    charge(c, 1)?;
    Ok(-1)
}

fn j_on_utf8(c: &mut Ctx<'_>, mode: i32, rem: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if rem == KEY_BIT { charge(c, 1)?; return Ok(-1); }
    const CASES: [(i32, i32, i32, i32); 6] = [
        (31, 128, 191, 1),
        (32, 128, 191, 31),
        (33, 128, 191, 32),
        (34, 160, 191, 31),
        (35, 128, 159, 31),
        (36, 144, 191, 32),
    ];
    for (m, lo, hi, next_mode) in CASES {
        charge(c, 4)?;
        if mode == m {
            charge(c, 5)?;
            if j_in_range(c, b, lo, hi)? != 0 {
                charge(c, 3)?;
                return j_pack(c, next_mode, rem);
            }
            charge(c, 1)?;
            return Ok(-1);
        }
    }
    charge(c, 5)?;
    if j_in_range(c, b, 128, 143)? != 0 {
        charge(c, 3)?;
        return j_pack(c, 32, rem);
    }
    charge(c, 1)?;
    Ok(-1)
}

fn j_dispatch(c: &mut Ctx<'_>, mode: i32, state: i32, rem: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if mode < 8 { charge(c, 5)?; return j_on_struct(c, mode, state, rem, b); }
    charge(c, 4)?;
    if mode < 13 {
        charge(c, 4)?;
        if mode == 8 { charge(c, 3)?; return j_on_esc(c, rem, b); }
        charge(c, 4)?;
        return j_on_uhex(c, mode, rem, b);
    }
    charge(c, 4)?;
    if mode < 21 { charge(c, 5)?; return j_on_num(c, mode, state, rem, b); }
    charge(c, 4)?;
    if mode < 31 { charge(c, 4)?; return j_on_lit(c, mode, rem, b); }
    charge(c, 4)?;
    if mode < 38 { charge(c, 4)?; return j_on_utf8(c, mode, rem, b); }
    charge(c, 1)?;
    Ok(-1)
}

fn j_step_valid(c: &mut Ctx<'_>, mode: i32, state: i32, rem: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if rem == 0 { charge(c, 1)?; return Ok(-1); }
    charge(c, 5)?;
    j_dispatch(c, mode, state, rem, b)
}

fn j_step_split(c: &mut Ctx<'_>, mode: i32, state: i32, b: i32) -> Result<i32, i64> {
    charge(c, 8)?;
    let p = c_mul(mode, MODE_STRIDE)?;
    let rem = c_sub(state, p)?;
    charge(c, 1)?;
    j_step_valid(c, mode, state, rem, b)
}

fn j_step_byte(c: &mut Ctx<'_>, state: i32, b: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    if state < 262144 {
        charge(c, 4)?;
        if state < 1 { charge(c, 1)?; return Ok(-1); }
        charge(c, 4)?;
        if 131071 < state { charge(c, 1)?; return Ok(-1); }
        charge(c, 4)?;
        if b < 0 { charge(c, 1)?; return Ok(-1); }
        charge(c, 4)?;
        if 255 < b { charge(c, 1)?; return Ok(-1); }
        charge(c, 3)?;
        if j_is_ws(c, b)? != 0 { charge(c, 1)?; return Ok(state); }
        charge(c, 3)?;
        return j_start_val(c, state, b);
    }
    charge(c, 4)?;
    if state < 524288 {
        charge(c, 4)?;
        if b < 32 { charge(c, 1)?; return Ok(-1); }
        charge(c, 4)?;
        if b < 128 {
            charge(c, 4)?;
            if b == 34 {
                charge(c, 4)?;
                let r = c_sub(state, 262144)?;
                return j_close_str(c, r);
            }
            charge(c, 4)?;
            if b == 92 {
                charge(c, 4)?;
                if state == 262144 { charge(c, 1)?; return Ok(-1); }
                charge(c, 3)?;
                return c_add(state, 1835008);
            }
            charge(c, 4)?;
            if state == 262144 { charge(c, 1)?; return Ok(-1); }
            charge(c, 1)?;
            return Ok(state);
        }
        charge(c, 4)?;
        if 255 < b { charge(c, 1)?; return Ok(-1); }
        charge(c, 4)?;
        let r = c_sub(state, 262144)?;
        charge(c, 1)?;
        return j_on_str_utf8(c, r, b);
    }
    charge(c, 4)?;
    if b < 0 { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    if 255 < b { charge(c, 1)?; return Ok(-1); }
    charge(c, 4)?;
    let mode = c_div(state, MODE_STRIDE)?;
    charge(c, 2)?;
    j_step_split(c, mode, state, b)
}

fn j_finish_state(c: &mut Ctx<'_>, state: i32) -> Result<i32, i64> {
    const FINS: [i32; 4] = [FIN_DONE, FIN_NZERO, FIN_NINT, FIN_NFRAC];
    for f in FINS {
        charge(c, 4)?;
        if state == f { charge(c, 1)?; return Ok(1); }
    }
    charge(c, 3)?;
    Ok(if state == FIN_NEDIG { 1 } else { 0 })
}

fn run_json(fuel: u32, frame: &[u8; 264]) -> Observation {
    if fuel > MAX_FUEL {
        return Observation { result: FAULT_LIMIT, remaining: 0 };
    }
    let len = i32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]);
    let mut ctx = Ctx { fuel, frame, len };
    let r = (|| -> Result<i32, i64> {
        charge(&mut ctx, 6)?;
        let mut state: i32 = 1;
        if (len as u32) > MAX_REPEAT {
            return Err(FAULT_LIMIT);
        }
        for i in 0..len {
            charge(&mut ctx, 4)?;
            if state < 0 {
                charge(&mut ctx, 1)?;
                continue;
            }
            charge(&mut ctx, 5)?;
            let b = c_byte(&ctx, i)?;
            state = j_step_byte(&mut ctx, state, b)?;
        }
        j_finish_state(&mut ctx, state)
    })();
    match r {
        Ok(v) => Observation { result: v as i64, remaining: ctx.fuel as u64 },
        Err(code) => Observation { result: code, remaining: ctx.fuel as u64 },
    }
}

fn p_weight_fee(c: &mut Ctx<'_>, w: i32) -> Result<i32, i64> {
    charge(c, 5)?;
    let a = c_add(w, 9)?;
    charge(c, 1)?;
    let q = c_div(a, 10)?;
    charge(c, 1)?;
    c_mul(q, 65)
}

fn p_ship(c: &mut Ctx<'_>, w: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    let fee = p_weight_fee(c, w)?;
    c_add(225, fee)
}

fn p_collect(c: &mut Ctx<'_>, w: i32) -> Result<i32, i64> {
    charge(c, 4)?;
    let fee = p_weight_fee(c, w)?;
    c_add(120, fee)
}

fn p_grams(c: &mut Ctx<'_>, idx: i32) -> Result<i32, i64> {
    charge(c, 3)?;
    c_byte(c, idx)
}

fn run_parcel(fuel: u32, frame: &[u8; 264]) -> Observation {
    if fuel > MAX_FUEL {
        return Observation { result: FAULT_LIMIT, remaining: 0 };
    }
    let len = i32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]);
    let mut ctx = Ctx { fuel, frame, len };
    let r = (|| -> Result<i32, i64> {
        charge(&mut ctx, 5)?;
        if len == 3 {
            charge(&mut ctx, 4)?;
            let g0 = p_grams(&mut ctx, 0)?;
            let s0 = p_ship(&mut ctx, g0)?;
            charge(&mut ctx, 4)?;
            let g1 = p_grams(&mut ctx, 1)?;
            let s1 = p_collect(&mut ctx, g1)?;
            charge(&mut ctx, 3)?;
            let g2 = p_grams(&mut ctx, 2)?;
            let s2 = p_ship(&mut ctx, g2)?;
            let t = c_add(s1, s2)?;
            c_add(s0, t)
        } else {
            charge(&mut ctx, 1)?;
            Ok(-1)
        }
    })();
    match r {
        Ok(v) => Observation { result: v as i64, remaining: ctx.fuel as u64 },
        Err(code) => Observation { result: code, remaining: ctx.fuel as u64 },
    }
}

#[inline(always)]
fn mix64(mut h: u64, res: i64, rem: u64) -> u64 {
    h ^= (res as u64).wrapping_add(0x9e3779b97f4a7c15).wrapping_add(h << 6).wrapping_add(h >> 2);
    h ^= rem.wrapping_add(0xbf58476d1ce4e5b9).wrapping_add(h << 6).wrapping_add(h >> 2);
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
        eprintln!("Usage: {} <json|parcel> <batch.bin> <reps> [dump.bin]", args[0]);
        std::process::exit(2);
    }
    let is_json = match args[1].as_str() {
        "json" => true,
        "parcel" => false,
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
    let mut jobs: Vec<(u32, [u8; 264])> = Vec::with_capacity(count);
    for _ in 0..count {
        let mut fb = [0u8; 4];
        fp.read_exact(&mut fb).unwrap();
        let fuel = u32::from_le_bytes(fb);
        let mut frame = [0u8; 264];
        fp.read_exact(&mut frame).unwrap();
        assert!(validate_frame_v1(&frame));
        jobs.push((fuel, frame));
    }

    let runner: fn(u32, &[u8; 264]) -> Observation = if is_json { run_json } else { run_parcel };
    let mut last_out = vec![Observation { result: 0, remaining: 0 }; count];

    let t0 = Instant::now();
    let mut checksum = 0u64;
    for (i, (fuel, frame)) in jobs.iter().enumerate() {
        let o = runner(*fuel, frame);
        last_out[i] = o;
        checksum = mix64(checksum, o.result, o.remaining);
    }
    let cold_ns = t0.elapsed().as_nanos() as u64;

    let mut warm_sum = 0u64;
    let w0 = Instant::now();
    for _ in 0..reps {
        for (fuel, frame) in &jobs {
            let o = runner(*fuel, frame);
            warm_sum = mix64(warm_sum, o.result, o.remaining);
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
}
