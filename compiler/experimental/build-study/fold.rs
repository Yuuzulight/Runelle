const LIMIT: i64 = 2147483650;
fn fold() -> Result<i32, i64> {
    let mut fuel = 10000u32;
    macro_rules! tick {
        () => { fuel = fuel.checked_sub(1).ok_or(LIMIT)? };
    }
    tick!(); // repeat
    tick!();
    let count: i32 = 1200;
    tick!();
    let mut x: i32 = 0;
    if !(0..=10000).contains(&count) { return Err(LIMIT); }
    for i in 0..count {
        tick!(); tick!(); // add, x
        tick!(); tick!(); tick!(); tick!(); // if, lt, i, 600
        let below = i < 600;
        tick!(); // selected arm
        x = x.checked_add(if below { i } else { 0 }).ok_or(2147483648i64)?;
    }
    Ok(x)
}
#[no_mangle]
pub extern "C" fn execute() -> i64 {
    fold().map(i64::from).unwrap_or_else(|code| code)
}
fn main() {
    let v = execute();
    match v {
        2147483648 => eprintln!("Overflow"),
        2147483649 => eprintln!("Division"),
        2147483650 => eprintln!("Limit"),
        _ => { println!("{}", v); return; }
    }
    std::process::exit(1);
}
