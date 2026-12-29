#![no_std]
#[repr(C)]
pub struct ResultPair(i64, u64);

// The shared host has validated the entire frame. The maximum cost is
// 20 + 128 * 34, so no valid PCM input can reach Limit or overflow.
#[no_mangle]
pub extern "C" fn checked_rust(frame: &[u8; 264]) -> ResultPair {
    let n = u32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]) as usize;
    if n == 0 { return ResultPair(0, 8); }
    if n % 2 != 0 { return ResultPair(0, 16); }
    macro_rules! charge {
        ($v:expr, $n:expr) => {
            match $v.checked_add($n) {
                Some(v) => $v = v,
                None => return ResultPair(2147483648, 0),
            }
        };
    }
    let mut ok = true;
    let mut fuel = 20u64;
    let mut reads = 0u64;
    for pair in frame[8..].chunks_exact(2).take(n / 2) {
        if ok {
            let x = i16::from_le_bytes([pair[0], pair[1]]);
            ok = (-1..=1).contains(&x);
            charge!(fuel, if x == -1 { 34 } else { 32 });
            charge!(reads, 2);
        } else {
            charge!(fuel, 3);
        }
    }
    ResultPair(ok as i64, fuel | (reads << 32))
}
