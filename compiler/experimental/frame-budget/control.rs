#[cfg(formula)]
#[no_mangle]
pub extern "C" fn pairi32(h: i32, l: i32) -> i64 {
    let d = f64::from_bits(((h as u64) << 32) | l as u32 as u64);
    if !(d > 0.0) { return 8; }
    let scaled = (d / 5.0).round().clamp(8.0,20.0);
    scaled.min((d*2.0).floor().max(1.0)) as i64
}

#[cfg(not(formula))]
#[no_mangle]
pub extern "C" fn pairi32(h: i32, l: i32) -> i64 {
    let before = |d: f64| h < (d.to_bits() >> 32) as i32;
    if h < 0 { return 8; }
    if h == 0 { return if l == 0 {8} else {1}; }
    if !before(f64::INFINITY) {
        return if h == 0x7ff00000 && l == 0 {20} else {8};
    }
    if before(52.5) {
        if before(3.0) {
            if before(1.5) { return if before(1.0) {1} else {2}; }
            return if before(2.0) {3} else if before(2.5) {4} else {5};
        }
        if before(4.0) { return if before(3.5) {6} else {7}; }
        return if before(42.5) {8} else if before(47.5) {9} else {10};
    }
    if before(77.5) {
        if before(62.5) { return if before(57.5) {11} else {12}; }
        return if before(67.5) {13} else if before(72.5) {14} else {15};
    }
    if before(87.5) { return if before(82.5) {16} else {17}; }
    if before(92.5) {18} else if before(97.5) {19} else {20}
}
