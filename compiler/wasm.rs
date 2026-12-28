#![no_std]
// This thin ABI bridge is separate from the safe generated job library.
use core::task::Poll;
use job::{Fault, Host, Limits, Op, Request, Written};

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[link(wasm_import_module = "runelle")]
extern "C" {
    fn clock_ms() -> u64;
    fn aborted() -> u32;
    fn grant(kind: u32) -> u32;
    fn attest() -> u32;
    fn stop();
    fn dispatch(
        kind: u32,
        first: u32,
        page: *const u8,
        page_len: usize,
        note: *const u8,
        note_len: usize,
        max_tokens: usize,
        dst: *mut u8,
        cap: usize,
        deadline: u64,
    ) -> i64;
    fn deliver(ptr: *const u8, len: usize);
}

fn code(op: Op) -> u32 {
    match op {
        Op::Snapshot => 1,
        Op::Read => 2,
        Op::Compare => 3,
        Op::Cue => 4,
    }
}
struct Bridge;
// The trusted embedding may access only the given ranges for each import's
// duration. It must not reenter, throw, retain pointers or mutate inputs.
impl Host for Bridge {
    fn now_ms(&self) -> u64 {
        unsafe { clock_ms() }
    }
    fn cancelled(&self) -> bool {
        unsafe { aborted() != 0 }
    }
    fn permits(&self, op: Op) -> bool {
        unsafe { grant(code(op)) == 1 }
    }
    fn legacy_attested(&self) -> bool {
        unsafe { attest() == 1 }
    }
    fn cancel(&mut self) {
        unsafe { stop() }
    }
    fn poll(
        &mut self,
        first: bool,
        request: Request<'_>,
        output: &mut [u8],
        deadline: u64,
    ) -> Poll<Result<Written, Fault>> {
        let (op, page, note, max) = match request {
            Request::Snapshot => (Op::Snapshot, "", "", 0),
            Request::Read => (Op::Read, "", "", 0),
            Request::Compare {
                page,
                note,
                max_tokens,
            } => (Op::Compare, page, note, max_tokens),
            Request::CueCompletion => (Op::Cue, "", "", 0),
        };
        let status = unsafe {
            dispatch(
                code(op),
                first as u32,
                page.as_ptr(),
                page.len(),
                note.as_ptr(),
                note.len(),
                max,
                output.as_mut_ptr(),
                output.len(),
                deadline,
            )
        };
        Poll::Ready(match status {
            -1 => return Poll::Pending,
            -2 => Err(Fault::Missing),
            -3 => Err(Fault::Engine),
            -4 => Err(Fault::Limit),
            -5 => Err(Fault::Unavailable),
            -6 => Err(Fault::Denied),
            n if n >= 0 => Ok(Written {
                bytes: n as usize,
                tokens: (n >> 32) as usize,
            }),
            _ => Err(Fault::Protocol),
        })
    }
}

#[no_mangle]
pub extern "C" fn execute(live: usize, calls: usize, tokens: usize, elapsed_ms: u32) -> u32 {
    let mut arena = [0u8; job::ARENA_SIZE];
    let limits = Limits {
        live,
        calls,
        tokens,
        elapsed_ms: elapsed_ms as u64,
    };
    let status = match job::run(&mut Bridge, limits, &mut arena) {
        Ok(lease) => {
            let text = lease.text();
            unsafe {
                deliver(text.as_ptr(), text.len());
            }
            0
        }
        Err(e) => match e {
            Fault::Denied => 1,
            Fault::Limit => 2,
            Fault::Deadline => 3,
            Fault::Cancelled => 4,
            Fault::Missing => 5,
            Fault::Protocol => 6,
            Fault::Engine => 7,
            Fault::Unavailable => 8,
        },
    };
    status
}
