#[cfg(formula)]
fn run_parameter(atoms: usize, groups: usize) -> u8 {
    (atoms / groups).ilog2().saturating_sub(1) as u8
}
#[no_mangle]
pub extern "C" fn pairi32(a: i32, b: i32) -> i64 {
    if b < 1 || b > 255 || a < b || a > 8192 { return -1; }
    #[cfg(formula)]
    { i64::from(run_parameter(a as usize,b as usize)) }
    #[cfg(not(formula))]
    {
        let q = a as u32 / b as u32;
        if q < 128 {
            if q < 16 { return if q < 4 {0} else if q < 8 {1} else {2}; }
            return if q < 32 {3} else if q < 64 {4} else {5};
        }
        if q < 1024 { return if q < 256 {6} else if q < 512 {7} else {8}; }
        if q < 4096 { return if q < 2048 {9} else {10}; }
        if q < 8192 {11} else {12}
    }
}
