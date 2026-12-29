use std::io::{self, Read, Write};
use std::process;

fn checked(n: Option<i32>) -> i32 {
    n.unwrap_or_else(|| process::exit(3))
}
fn main() {
    let mut stdin = io::stdin().lock();
    let mut input = [0u8; 7];
    if stdin.read_exact(&mut input).is_err() { process::exit(4); }
    let mut extra = [0u8; 1];
    if !matches!(stdin.read(&mut extra), Ok(0)) { process::exit(4); }
    let mut n = i32::from_le_bytes([input[0], input[1], input[2], 0]);
    if n > 10_000_000 { process::exit(4); }
    let mut x = u16::from_le_bytes([input[3], input[4]]) as i32;
    let mut y = u16::from_le_bytes([input[5], input[6]]) as i32;
    while n > 0 {
        x = checked(checked(x.checked_mul(25173)).checked_add(13849)) & 65535;
        let red = checked(((x >> 11) & 31).checked_mul(616));
        let green = checked(((x >> 5) & 63).checked_mul(600));
        let blue = checked((x & 31).checked_mul(232));
        let luma = checked(checked(red.checked_add(green)).checked_add(blue)) >> 8;
        y = checked(y.checked_add(luma)) & 65535;
        n = checked(n.checked_sub(1));
    }
    let [xlo, xhi] = (x as u16).to_le_bytes();
    let [ylo, yhi] = (y as u16).to_le_bytes();
    let mut stdout = io::stdout().lock();
    if stdout.write_all(&[xlo, xhi, ylo, yhi]).and_then(|_| stdout.flush()).is_err() {
        process::exit(3);
    }
}
