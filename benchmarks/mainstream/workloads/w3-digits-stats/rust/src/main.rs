use std::env;
use std::fs::File;
use std::hint::black_box;
use std::io::Read;
use std::process;

const MAX_BYTES: usize = 256;

fn read_bounded(path: &str) -> Result<Vec<u8>, &'static str> {
    let mut file = File::open(path).map_err(|_| "File")?;
    let meta = file.metadata().map_err(|_| "File")?;
    if !meta.is_file() {
        return Err("File");
    }
    let mut buf = [0u8; MAX_BYTES + 1];
    let mut total = 0usize;
    while total < buf.len() {
        let n = file.read(&mut buf[total..]).map_err(|_| "ReadError")?;
        if n == 0 {
            break;
        }
        total += n;
    }
    if total > MAX_BYTES {
        return Err("InputLimit");
    }
    Ok(buf[..total].to_vec())
}

fn scan_bytes(data: &[u8]) -> (i32, i32) {
    let mut digits: i32 = 0;
    let mut sum: i32 = 0;
    for &b in data {
        if (48..=57).contains(&b) {
            digits += 1;
            sum += (b - 48) as i32;
        }
    }
    (digits, sum)
}

fn run() -> Result<(), String> {
    let mut args = env::args().skip(1);
    let mut input_path: Option<String> = None;
    let mut repeat: u64 = 1;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--input" => {
                input_path = Some(args.next().ok_or_else(|| "Missing --input FILE".to_string())?);
            }
            "--repeat" => {
                let raw = args.next().ok_or_else(|| "Missing --repeat N".to_string())?;
                repeat = raw.parse::<u64>().map_err(|_| "Invalid --repeat".to_string())?;
                if repeat < 1 {
                    return Err("Invalid --repeat".to_string());
                }
            }
            other => return Err(format!("Unknown argument: {}", other)),
        }
    }

    let path = input_path.ok_or_else(|| "Missing --input FILE".to_string())?;
    let data = read_bounded(&path).map_err(|e| e.to_string())?;

    let mut last = String::new();
    for _ in 0..repeat {
        let (digits, sum) = scan_bytes(black_box(&data));
        let formatted = format!("bytes={} digits={} digitSum={}", data.len(), digits, sum);
        black_box(formatted.as_bytes());
        last = formatted;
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
