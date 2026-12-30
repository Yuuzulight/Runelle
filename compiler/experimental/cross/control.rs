// Numeric adaptation of Argos Media::command. See ../calendar/Argos.NOTICE.
#[no_mangle]
pub extern "C" fn pairi32(key:i32,focus:i32)->i64 {
    match key {
        37 => 0,
        39 => 2,
        13 | 32 => if (0..3).contains(&focus) { i64::from(focus) } else { 1 },
        _ => -1,
    }
}
