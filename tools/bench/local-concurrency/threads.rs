// Explicit OS-thread control. No async executor.
use std::{env, io::{Read, Write}, net::{Shutdown, TcpStream}, sync::mpsc,
          thread, time::{Duration, Instant}};

fn main() {
    let args: Vec<_> = env::args().collect();
    if args.len() == 1 { return; }
    assert_eq!(args.len(), 4);
    let port: u16 = args[1].parse().unwrap();
    let n: u8 = args[2].parse().unwrap();
    let cancel = args[3] == "1";
    assert!(port > 0 && (1..=64).contains(&n) && (args[3] == "0" || cancel && n == 1));
    let (tx, rx) = mpsc::channel();
    let start = Instant::now();
    let mut tasks = Vec::new();
    for id in 0..n {
        let signal = tx.clone();
        tasks.push(thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(3);
            let remaining = || deadline.checked_duration_since(Instant::now()).unwrap();
            let mut sock = TcpStream::connect_timeout(&([127,0,0,1], port).into(), remaining()).unwrap();
            let mut exchange = |value| {
                sock.set_write_timeout(Some(remaining())).unwrap();
                sock.write_all(&[value]).unwrap();
                sock.set_read_timeout(Some(remaining())).unwrap();
                let mut b = [0];
                sock.read_exact(&mut b).unwrap();
                b[0]
            };
            assert_eq!(exchange(id), 255);
            if cancel {
                signal.send(sock.try_clone().unwrap()).unwrap();
                assert_eq!(sock.read(&mut [0]).unwrap(), 0);
                return (id, -1, Vec::new());
            }
            let mut checksum = i64::from(id);
            let mut times = Vec::with_capacity(3);
            for seq in 0..3 {
                let begin = Instant::now();
                let value = id + seq*64;
                let result = exchange(value);
                assert_eq!(result, value ^ 165);
                for j in 0..64 {
                    checksum = (checksum * 31 + i64::from(result) + j) % 1000003;
                }
                times.push(begin.elapsed().as_nanos());
            }
            (id, checksum, times)
        }));
    }
    if cancel {
        let socket = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        thread::sleep(Duration::from_millis(15));
        socket.shutdown(Shutdown::Both).unwrap();
    }
    let rows: Vec<_> = tasks.into_iter().map(|t| t.join().unwrap()).collect();
    println!("{}", start.elapsed().as_nanos());
    for (id, sum, times) in rows {
        println!("{}\n{}", id, sum);
        for ns in times { println!("{}", ns); }
    }
}
