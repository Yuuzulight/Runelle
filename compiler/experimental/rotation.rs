#![no_std]
// The selected +17 is bounded above by i-1+17. The selected -13
// is bounded below by i-13. Neither can overflow for legal counts.
// Use widened endpoints so all seeds are supported directly.
#[no_mangle]
pub extern "C" fn pairi32(n: i32, x: i32) -> i64 {
    if n as u32 > 9994 / 7 { return 2147483650; }
    let n = i64::from(n);
    let hi = i64::from(x) + 17*n;
    let lo = i64::from(x) - 13*n;
    if hi < n { return hi; }
    if lo >= n { return lo; }
    n - 14 + (hi - n + 14) % 30
}
