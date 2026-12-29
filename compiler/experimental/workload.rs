#![no_std]
const LIMIT: i64 = 2147483650;
const OVERFLOW: i64 = 2147483648;
#[no_mangle]
pub extern "C" fn pairi32(n: i32, mut x: i32) -> i64 {
    if n as u32 > 10000 { return LIMIT; }
    let mut fuel = 10000 - 6;
    for i in 0..n {
        #[cfg(branch)]
        {
            fuel -= 7;
            if fuel < 0 { return LIMIT; }
            let next = if x < i { x.checked_add(17) } else { x.checked_sub(13) };
            x = match next { Some(v) => v, None => return OVERFLOW };
        }
        #[cfg(not(branch))]
        {
            fuel -= 5;
            if fuel < 0 { return LIMIT; }
            x = match x.checked_mul(3) { Some(v) => v, None => return OVERFLOW };
            fuel -= 1;
            if fuel < 0 { return LIMIT; }
            x = match x.checked_add(i) { Some(v) => v, None => return OVERFLOW };
            fuel -= 1;
            if fuel < 0 { return LIMIT; }
            x /= 4;
        }
    }
    x as i64
}
