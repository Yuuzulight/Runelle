use std::io::Write;

#[repr(C)]
pub struct Frame { version: u32, n: u32, b: [u8; 256] }
#[repr(C)]
pub struct ResultPair { word: u64, spent: u64 }
extern "C" { static mut text_copy: [u8; 64]; }

// The single-threaded qualification host owns this fixed capture symbol.
#[no_mangle]
pub extern "C" fn checked_rust(fuel: u32, input: Frame) -> ResultPair {
    assert!(input.version == 1 && input.n <= 256 && fuel <= 10000);
    unsafe { text_copy = [0;64]; }
    let n = input.n as usize;
    let (mut count,mut sum) = (0i32,0i32);
    let (mut spent,mut slots) = (0u32,4096u32);
    macro_rules! pay {
        ($cost:expr) => {{
            spent += $cost;
            if spent > fuel { return ResultPair { word:2147483650, spent:fuel.into() }; }
        }}
    }
    pay!(22);
    for start in (0..=n).step_by(16) {
        let block = (n-start).min(16);
        pay!(if block==16 {16} else {14});
        let (mut sample,mut kept,mut values) = ([0i32;16],[0i32;16],[0i32;16]);
        let mut k=0;
        for i in 0..block {
            pay!(13);
            sample[i] = input.b[..n][start+i] as i32;
            slots = slots.checked_sub(i as u32+1).unwrap();
        }
        for &x in &sample[..block] {
            pay!(if x<48 {12} else {14});
            if (48..58).contains(&x) {
                slots = slots.checked_sub(1).unwrap();
                kept[k]=x;
                k+=1;
            }
        }
        for i in 0..k {
            pay!(4);
            slots = slots.checked_sub(1).unwrap();
            values[i]=kept[i].checked_sub(48).unwrap();
        }
        pay!(10);
        count=count.checked_add(k as i32).unwrap();
        for &v in &values[..k] {
            pay!(3);
            sum=sum.checked_add(v).unwrap();
        }
    }
    pay!(10);
    let mut text=[0u8;64];
    let mut tail=&mut text[..];
    write!(tail,"bytes={} digits={} digitSum={}",n,count,sum).unwrap();
    let length=64-tail.len() as u32;
    if spent+length>fuel { return ResultPair { word:2147483650,spent:spent.into() }; }
    unsafe { text_copy=text; }
    ResultPair { word:length.into(),spent:(spent+length).into() }
}
