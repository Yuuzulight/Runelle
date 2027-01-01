// One Tokio task per loopback connection, on a single I/O and timer driver.
use std::{
    env,
    net::SocketAddr,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    runtime::Builder,
    sync::oneshot,
    time::{sleep, timeout},
};

#[derive(Debug)]
struct Row {
    sum: i64,
    times: [u128; 3],
}

fn number(s: &str) -> u16 {
    assert!((1..=5).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()));
    s.parse().unwrap()
}

async fn exchange(sock: &mut TcpStream, value: u8) -> u8 {
    sock.write_all(&[value]).await.unwrap();
    let mut reply = [0];
    sock.read_exact(&mut reply).await.unwrap();
    reply[0]
}

async fn worker(address: SocketAddr, id: u8, ready: Option<oneshot::Sender<()>>) -> Row {
    let mut sock = TcpStream::connect(address).await.unwrap();
    assert_eq!(exchange(&mut sock, id).await, 255);
    if let Some(signal) = ready {
        signal.send(()).unwrap();
        // On this executor the read must yield before the coordinator runs.
        let result = sock.read(&mut [0]).await;
        panic!("read completed before local cancellation: {result:?}");
    }

    let mut sum = i64::from(id);
    let mut times = [0; 3];
    for seq in 0..3u8 {
        let begin = Instant::now();
        let value = id + seq * 64;
        let reply = exchange(&mut sock, value).await;
        assert_eq!(reply, value ^ 165);
        for j in 0..64 {
            sum = (sum * 31 + i64::from(reply) + j) % 1000003;
        }
        times[usize::from(seq)] = begin.elapsed().as_nanos();
    }
    Row { sum, times }
}

async fn batch(address: SocketAddr, n: u8, cancel: bool) -> Vec<Row> {
    let mut tasks = Vec::with_capacity(usize::from(n));
    let mut ready = None;
    for id in 0..n {
        let signal = if cancel {
            let (tx, rx) = oneshot::channel();
            ready = Some(rx);
            Some(tx)
        } else {
            None
        };
        tasks.push(tokio::spawn(async move {
            timeout(Duration::from_secs(3), worker(address, id, signal))
                .await
                .expect("task deadline")
        }));
    }
    if let Some(rx) = ready {
        timeout(Duration::from_secs(2), rx).await.unwrap().unwrap();
        sleep(Duration::from_millis(15)).await;
        let task = tasks.pop().unwrap();
        task.abort();
        // Joining also ensures the task's socket was dropped before reporting.
        assert!(task.await.unwrap_err().is_cancelled());
        return vec![Row { sum: -1, times: [0; 3] }];
    }

    let mut rows = Vec::with_capacity(tasks.len());
    for task in tasks {
        rows.push(task.await.unwrap());
    }
    rows
}

fn main() {
    let args: Vec<_> = env::args().collect();
    if args.len() == 1 {
        return;
    }
    assert_eq!(args.len(), 4);
    let (port, n, mode) = (number(&args[1]), number(&args[2]), number(&args[3]));
    assert!(port > 0 && (1..=64).contains(&n) && (mode == 0 || mode == 1 && n == 1));
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let start = Instant::now();
    let runtime = Builder::new_current_thread()
        .enable_io()
        .enable_time()
        .build()
        .unwrap();
    let rows = runtime.block_on(batch(address, n as u8, mode == 1));
    drop(runtime);
    println!("{}", start.elapsed().as_nanos());
    for (id, row) in rows.into_iter().enumerate() {
        println!("{id}\n{}", row.sum);
        if mode == 0 {
            for ns in row.times {
                println!("{ns}");
            }
        }
    }
}
