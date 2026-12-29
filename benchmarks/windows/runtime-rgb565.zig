// Workload-local Win32 binary stream protocol, Zig 0.17.1 safe optimization.
const HANDLE = ?*anyopaque;
extern "kernel32" fn GetStdHandle(n: u32) callconv(.winapi) HANDLE;
extern "kernel32" fn GetLastError() callconv(.winapi) u32;
extern "kernel32" fn ReadFile(h: HANDLE, p: *u8, n: u32, count: *u32, overlapped: ?*anyopaque) callconv(.winapi) i32;
extern "kernel32" fn WriteFile(h: HANDLE, p: *const u8, n: u32, count: *u32, overlapped: ?*anyopaque) callconv(.winapi) i32;
extern "kernel32" fn ExitProcess(code: u32) callconv(.winapi) noreturn;
fn add(a: i32, b: i32) i32 {
    const result = @addWithOverflow(a, b);
    if (result[1] != 0) ExitProcess(3);
    return result[0];
}
fn sub(a: i32, b: i32) i32 {
    const result = @subWithOverflow(a, b);
    if (result[1] != 0) ExitProcess(3);
    return result[0];
}
fn mul(a: i32, b: i32) i32 {
    const result = @mulWithOverflow(a, b);
    if (result[1] != 0) ExitProcess(3);
    return result[0];
}
fn readByte() i32 {
    var b: u8 = undefined;
    var count: u32 = 0;
    if (ReadFile(GetStdHandle(0xfffffff6), &b, 1, &count, null) == 0) {
        const err = GetLastError();
        if (err == 109 or err == 38) return -1;
        ExitProcess(3);
    }
    if (count == 0) return -1;
    if (count != 1) ExitProcess(3);
    return b;
}
fn nextByte() i32 {
    const b = readByte();
    if (b < 0) ExitProcess(4);
    return b;
}
fn readTwo() i32 {
    const lo = nextByte();
    const hi = nextByte();
    return add(lo, mul(hi, 256));
}
fn writeByte(value: i32) void {
    if (value < 0 or value > 255) ExitProcess(2);
    const b: u8 = @intCast(value);
    var count: u32 = 0;
    if (WriteFile(GetStdHandle(0xfffffff5), &b, 1, &count, null) == 0 or count != 1) ExitProcess(3);
}
pub fn main() void {
    const lo = readTwo();
    const hi = nextByte();
    var n = add(lo, mul(hi, 65536));
    var x = readTwo();
    var y = readTwo();
    if (n > 10000000 or readByte() != -1) ExitProcess(4);
    while (n > 0) {
        x = add(mul(x, 25173), 13849) & 65535;
        const red = mul((x >> 11) & 31, 616);
        const green = mul((x >> 5) & 63, 600);
        const blue = mul(x & 31, 232);
        const luma = add(add(red, green), blue) >> 8;
        y = add(y, luma) & 65535;
        n = sub(n, 1);
    }
    writeByte(x & 255);
    writeByte(x >> 8);
    writeByte(y & 255);
    writeByte(y >> 8);
}
