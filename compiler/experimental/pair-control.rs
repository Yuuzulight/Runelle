#![no_std]
#[no_mangle]
pub extern "C" fn pairi32(n: i32, mut x: i32) -> i64 {
    let mut fuel = 10000 - 3 - 3;
    if n as u32 > 10000 {
        return 2147483650;
    }
    #[cfg(formula)]
    if fuel >= 3 * n {
        if let Some(sum) = x.checked_add(n * (n - 1) / 2) {
            fuel -= 3 * n;
            debug_assert!(fuel >= 0);
            return sum as i64;
        }
    }
    for i in 0..n {
        fuel -= 3;
        if fuel < 0 {
            return 2147483650;
        }
        x = match x.checked_add(i) {
            Some(value) => value,
            None => return 2147483648,
        };
    }
    x as i64
}
