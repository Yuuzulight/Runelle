#![no_std]
#[no_mangle]
pub extern "C" fn pairi32(n: i32, mut x: i32) -> i64 {
    if n as u32 > 9994/7 { return 2147483650; }
    if (x as u32) < 512 {
        #[cfg(formula)]
        { return ((x as usize + n as usize) % 512) as i64; }
        #[cfg(not(formula))]
        {
            let mut pos = x as usize;
            for _ in 0..n { pos = (pos + 1) % 512; }
            return pos as i64;
        }
    }
    for _ in 0..n { x = if x < 511 { x+1 } else { x-511 }; }
    x as i64
}
