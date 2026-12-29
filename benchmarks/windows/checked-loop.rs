fn main() {
    let mut x = 7i32;
    for i in 0i32..512 {
        x = if i < 256 {
            x.checked_add(i.checked_mul(3).unwrap()).unwrap()
        } else {
            x.checked_sub(i.checked_div(3).unwrap()).unwrap()
        };
    }
    println!("{x}");
}
