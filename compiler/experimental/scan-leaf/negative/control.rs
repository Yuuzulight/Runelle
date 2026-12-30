#[repr(C)]
pub struct Snapshot { len: u32, bytes: [u8; 256] }
#[repr(C)]
pub struct Result256 { value: i64, visits: u64 }

#[cfg(table)]
const VALUES: [u16; 256] = {
    let mut values = [0; 256];
    let mut i = 0;
    while i < 256 {
        values[i] = match i {
            0..=47 => 28 * 256 + 255,
            48..=57 => 35 * 256 + i as u16 - 48,
            _ => 30 * 256 + 255,
        };
        i += 1;
    }
    values
};
#[no_mangle]
pub extern "C" fn read256(s: Snapshot) -> Result256 {
    let n = s.len as usize;
    if n > s.bytes.len() { return Result256 { value: 2147483651, visits: 0 }; }
    if n == 0 { return Result256 { value: 1, visits: 6 }; }
    let mut value: i32 = 0;
    let mut visits = 9;
    for &c in &s.bytes[..n] {
        if value > 0 { visits += 5; continue; }
        #[cfg(table)]
        let digit = {
            let t = VALUES[c as usize];
            visits += (t >> 8) as u64;
            if t as u8 == 255 { value = 1; continue; }
            (t as u8) as i32
        };
        #[cfg(not(table))]
        let digit = {
            if !c.is_ascii_digit() {
                visits += if c < b'0' { 28 } else { 30 };
                value = 1;
                continue;
            }
            visits += 35;
            (c - b'0') as i32
        };
        let Some(product) = value.checked_mul(10) else {
            return Result256 { value: 2147483648, visits };
        };
        visits += 1;
        let Some(next) = product.checked_sub(digit) else {
            return Result256 { value: 2147483648, visits };
        };
        value = next;
    }
    Result256 { value: value as i64, visits }
}
