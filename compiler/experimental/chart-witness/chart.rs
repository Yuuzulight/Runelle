#![no_std]

// Only called on the host's checked local frame.
#[no_mangle]
pub extern "C" fn chart_rust(p: &[u8; 264]) -> i32 {
    if p[4] < 24 || &p[8..16] != b"\x89PNG\r\n\x1a\n" {
        return 0;
    }
    if [p[20]&127,p[21]&127,p[22]&127,p[23]&127] != *b"IHDR" {
        return 0;
    }
    let w = u32::from_be_bytes([p[24],p[25],p[26],p[27]]);
    let h = u32::from_be_bytes([p[28],p[29],p[30],p[31]]);
    (w > 0 && h > 0 && w <= 4096 && h <= 4096 && w*h <= 4_000_000) as i32
}
