const LIMIT:i64=2147483650;
const OVERFLOW:i64=2147483648;
#[no_mangle]
pub extern "C" fn pairi32(count:i32,seed:i32)->i64 {
    if !(0..=10000).contains(&count) {return LIMIT}
    let n=count.min(908);
    #[cfg(formula)]
    let result={
        let m=n.min(5);
        seed.checked_add(m*(m-1)/2)
    };
    #[cfg(not(formula))]
    let result=(0..n).try_fold(seed,|x,i| x.checked_add(if i<5 {i} else {0}));
    match result {
        None=>OVERFLOW,
        Some(_) if n<count=>LIMIT,
        Some(x)=>i64::from(x),
    }
}
