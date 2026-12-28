use std::env;
use std::hint::black_box;
use std::process;

fn c_add(a: i32, b: i32) -> Result<i32, &'static str> {
    a.checked_add(b).ok_or("Overflow")
}

fn c_sub(a: i32, b: i32) -> Result<i32, &'static str> {
    a.checked_sub(b).ok_or("Overflow")
}

fn c_mul(a: i32, b: i32) -> Result<i32, &'static str> {
    a.checked_mul(b).ok_or("Overflow")
}

fn c_div(a: i32, b: i32) -> Result<i32, &'static str> {
    if b == 0 {
        return Err("Division");
    }
    a.checked_div(b).ok_or("Overflow")
}

fn mix(acc: i32, i: i32) -> Result<i32, &'static str> {
    if c_sub(i, c_mul(c_div(i, 2)?, 2)?)? == 0 {
        c_add(
            c_sub(acc, c_div(c_sub(0, c_add(i, 7)?)?, 2)?)?,
            c_mul(c_sub(i, 200)?, 3)?,
        )
    } else if i < 200 {
        c_sub(c_add(acc, c_div(c_add(i, 11)?, 3)?)?, c_sub(i, 100)?)
    } else {
        c_add(c_sub(acc, c_div(c_add(i, 5)?, 3)?)?, c_sub(i, 150)?)
    }
}

fn boundary(v: i32) -> Result<i32, &'static str> {
    let lo = c_div(c_sub(i32::MIN, 0)?, 2)?;
    let hi = c_sub(c_add(i32::MAX, 0)?, 1_073_741_823)?;
    c_add(v, c_add(lo, hi)?)
}

fn run_case(case_name: &str, iters: i32) -> Result<i32, &'static str> {
    match case_name {
        "valid" => {
            let mut acc = 17i32;
            for i in 0..iters {
                acc = mix(acc, i)?;
            }
            boundary(acc)
        }
        "boundary_min" => c_sub(i32::MIN, 0),
        "boundary_max" => c_add(i32::MAX, 0),
        "overflow_add" => c_add(i32::MAX, 1),
        "overflow_sub" => c_sub(i32::MIN, 1),
        "overflow_mul" => c_mul(65536, 65536),
        "overflow_div_min" => c_div(i32::MIN, -1),
        "div_zero" => c_div(1, 0),
        _ => Err("UnknownCase"),
    }
}

fn run() -> Result<(), String> {
    let mut args = env::args().skip(1);
    let mut case_name = "valid".to_string();
    let mut iters: i32 = 350;
    let mut repeat: u64 = 1;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--case" => {
                case_name = args.next().ok_or_else(|| "Missing --case".to_string())?;
            }
            "--iters" => {
                let raw = args.next().ok_or_else(|| "Missing --iters".to_string())?;
                iters = raw.parse::<i32>().map_err(|_| "InvalidIters".to_string())?;
                if iters < 0 {
                    return Err("InvalidIters".to_string());
                }
            }
            "--repeat" => {
                let raw = args.next().ok_or_else(|| "Missing --repeat".to_string())?;
                repeat = raw.parse::<u64>().map_err(|_| "InvalidRepeat".to_string())?;
                if repeat < 1 {
                    return Err("InvalidRepeat".to_string());
                }
            }
            other => return Err(format!("Unknown argument: {}", other)),
        }
    }

    let mut last = 0i32;
    for _ in 0..repeat {
        last = run_case(black_box(&case_name), black_box(iters)).map_err(|e| e.to_string())?;
        black_box(last);
    }

    println!("{}", last);
    Ok(())
}

fn main() {
    if let Err(err) = run() {
        eprintln!("{}", err);
        process::exit(1);
    }
}
