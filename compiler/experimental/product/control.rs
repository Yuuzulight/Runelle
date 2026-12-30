// Independent numeric control for Aether large_q4k. See README.md.
#[no_mangle]
pub extern "C" fn pairi32(x:i32, y:i32) -> i64 {
    #[cfg(quotient)]
    {
        if x == 0 || y == 0 { return 0; }
        if x < 0 || y < 0 { return 1; }
        (12_582_911 / x < y) as i64
    }
    #[cfg(not(quotient))]
    { ((x as u32 as u64) * (y as u32 as u64) >= 12 * 1024 * 1024) as i64 }
}
