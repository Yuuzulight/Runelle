#![crate_type = "staticlib"]

#[repr(C)]
#[derive(Copy, Clone)]
pub struct RunelleResult {
    pub value: i64,
    pub fuel: u64,
}

const FAULT_OVERFLOW: i64 = 2147483648;
const FAULT_LIMIT: i64 = 2147483650;
const FAULT_BOUNDS: i64 = 2147483651;

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checked_add_i32_comp(
    out: *mut i32,
    a: *const i32,
    b: *const i32,
    n: u64,
    mut fuel: u64,
) -> RunelleResult {
    if n == 0 {
        return RunelleResult { value: 0, fuel };
    }
    if out.is_null() || a.is_null() || b.is_null() {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    let len = n as usize;
    let sa = unsafe { core::slice::from_raw_parts(a, len) };
    let sb = unsafe { core::slice::from_raw_parts(b, len) };
    let so = unsafe { core::slice::from_raw_parts_mut(out, len) };
    for i in 0..len {
        if fuel == 0 {
            return RunelleResult { value: FAULT_LIMIT, fuel: 0 };
        }
        fuel -= 1;
        match sa[i].checked_add(sb[i]) {
            Some(s) => so[i] = s,
            None => return RunelleResult { value: FAULT_OVERFLOW, fuel },
        }
    }
    RunelleResult { value: 0, fuel }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checked_sum_i32_comp(
    a: *const i32,
    n: u64,
    mut fuel: u64,
) -> RunelleResult {
    if n == 0 {
        return RunelleResult { value: 0, fuel };
    }
    if a.is_null() {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    let sa = unsafe { core::slice::from_raw_parts(a, n as usize) };
    let mut acc: i32 = 0;
    for &x in sa {
        if fuel == 0 {
            return RunelleResult { value: FAULT_LIMIT, fuel: 0 };
        }
        fuel -= 1;
        match acc.checked_add(x) {
            Some(s) => acc = s,
            None => return RunelleResult { value: FAULT_OVERFLOW, fuel },
        }
    }
    RunelleResult { value: acc as i64, fuel }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn checked_dot_i32_comp(
    a: *const i32,
    b: *const i32,
    n: u64,
    mut fuel: u64,
) -> RunelleResult {
    if n == 0 {
        return RunelleResult { value: 0, fuel };
    }
    if a.is_null() || b.is_null() {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    let len = n as usize;
    let sa = unsafe { core::slice::from_raw_parts(a, len) };
    let sb = unsafe { core::slice::from_raw_parts(b, len) };
    let mut acc: i32 = 0;
    for i in 0..len {
        if fuel == 0 {
            return RunelleResult { value: FAULT_LIMIT, fuel: 0 };
        }
        fuel -= 1;
        let p = match sa[i].checked_mul(sb[i]) {
            Some(v) => v,
            None => return RunelleResult { value: FAULT_OVERFLOW, fuel },
        };
        acc = match acc.checked_add(p) {
            Some(v) => v,
            None => return RunelleResult { value: FAULT_OVERFLOW, fuel },
        };
    }
    RunelleResult { value: acc as i64, fuel }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn bytes_scan_json_comp(
    buf: *const u8,
    n: u64,
    start: u64,
    mut fuel: u64,
) -> RunelleResult {
    if start > n {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    if n == 0 {
        return RunelleResult { value: 0, fuel };
    }
    if buf.is_null() {
        return RunelleResult { value: FAULT_BOUNDS, fuel };
    }
    let sb = unsafe { core::slice::from_raw_parts(buf, n as usize) };
    for i in (start as usize)..(n as usize) {
        if fuel == 0 {
            return RunelleResult { value: FAULT_LIMIT, fuel: 0 };
        }
        fuel -= 1;
        let c = sb[i];
        if c == b'"' || c == b'\\' || c < 0x20 || c >= 0x80 {
            return RunelleResult { value: i as i64, fuel };
        }
    }
    RunelleResult { value: n as i64, fuel }
}
