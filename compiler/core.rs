// Embedded verbatim in generated jobs. Only core APIs are available here.
use core::task::Poll;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Snapshot,
    Read,
    Compare,
    Cue,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fault {
    Denied,
    Limit,
    Deadline,
    Cancelled,
    Missing,
    Protocol,
    Engine,
    Unavailable,
}

pub struct Limits {
    pub live: usize,
    pub elapsed_ms: u64,
    pub calls: usize,
    pub tokens: usize,
}

pub enum Request<'a> {
    Snapshot,
    Read,
    Compare {
        page: &'a str,
        note: &'a str,
        max_tokens: usize,
    },
    CueCompletion,
}
pub struct Written {
    pub bytes: usize,
    pub tokens: usize,
}

pub trait Host {
    fn now_ms(&self) -> u64;
    fn cancelled(&self) -> bool;
    fn permits(&self, op: Op) -> bool;
    fn legacy_attested(&self) -> bool;
    // Pending keeps the same reservation. Wait for progress or a control event
    // on subsequent polls. Ready acknowledges that all work has stopped.
    fn poll(
        &mut self,
        first: bool,
        request: Request<'_>,
        output: &mut [u8],
        deadline: u64,
    ) -> Poll<Result<Written, Fault>>;
    fn cancel(&mut self);
}

#[derive(Clone, Copy, Default)]
struct Slot {
    start: usize,
    len: usize,
    live: bool,
}
impl Slot {
    fn text(self, bytes: &[u8]) -> Result<&str, Fault> {
        if !self.live {
            return Err(Fault::Protocol);
        }
        core::str::from_utf8(&bytes[self.start..self.start + self.len]).map_err(|_| Fault::Protocol)
    }
}

struct Frame<'a> {
    arena: &'a mut [u8],
    slots: [Slot; 16],
    used: usize,
    deadline: u64,
    grants: &'static [Op],
}
impl Drop for Frame<'_> {
    fn drop(&mut self) {
        self.arena.fill(0);
    }
}

// Moving the frame into the lease keeps the arena exclusively borrowed.
pub struct Output<'a> {
    frame: Frame<'a>,
    result: usize,
}
impl Output<'_> {
    pub fn text(&self) -> &str {
        self.frame.slots[self.result]
            .text(self.frame.arena)
            .expect("validated result")
    }
}

fn control(host: &impl Host, deadline: u64) -> Result<(), Fault> {
    if host.cancelled() {
        return Err(Fault::Cancelled);
    }
    if host.now_ms() >= deadline {
        return Err(Fault::Deadline);
    }
    Ok(())
}
fn authorize(host: &impl Host, deadline: u64, grants: &[Op]) -> Result<(), Fault> {
    for &op in grants {
        control(host, deadline)?;
        if !host.permits(op) || (LEGACY && op == Op::Snapshot && !host.legacy_attested()) {
            return Err(Fault::Denied);
        }
    }
    control(host, deadline)
}

impl Frame<'_> {
    // Two distinct read grants, two non-overlapping reservations. The host
    // identifies pending work by operation and cancel stops the whole scope.
    #[allow(dead_code)]
    fn join(&mut self, host: &mut impl Host, pair: [(Op, usize, usize); 2]) -> Result<(), Fault> {
        let split = self.used + pair[0].2;
        if split + pair[1].2 > self.arena.len() {
            return Err(Fault::Limit);
        }
        let offsets = [self.used, split];
        let mut lengths = [0; 2];
        let mut pending = [false; 2];
        let mut sent = false;
        let mut first = true;
        let mut stopped = None;
        loop {
            for i in 0..2 {
                if first {
                    if let Err(e) = authorize(host, self.deadline, self.grants) {
                        stopped = Some(e);
                        break;
                    }
                } else if !pending[i] {
                    continue;
                }
                let (op, _, max) = pair[i];
                let request = if op == Op::Snapshot {
                    Request::Snapshot
                } else {
                    Request::Read
                };
                let output = &mut self.arena[offsets[i]..offsets[i] + max];
                let status = host.poll(first, request, output, self.deadline);
                pending[i] = status.is_pending();
                if stopped.is_some() {
                    continue;
                }
                let checked = authorize(host, self.deadline, self.grants).and_then(|_| {
                    if let Poll::Ready(result) = status {
                        let written = result?;
                        if written.bytes > max || written.tokens != 0 {
                            return Err(Fault::Limit);
                        }
                        core::str::from_utf8(&output[..written.bytes])
                            .map_err(|_| Fault::Protocol)?;
                        lengths[i] = written.bytes;
                    }
                    Ok(())
                });
                if let Err(e) = checked {
                    stopped = Some(e);
                    break;
                }
            }
            if !pending.contains(&true) {
                break;
            }
            if stopped.is_some() && !sent {
                host.cancel();
                sent = true;
            }
            first = false;
        }
        if let Some(e) = stopped {
            return Err(e);
        }
        // Match the interpreter's post-join check before publishing either slot.
        authorize(host, self.deadline, self.grants)?;
        for i in 0..2 {
            let len = lengths[i];
            self.arena
                .copy_within(offsets[i]..offsets[i] + len, self.used);
            self.slots[pair[i].1] = Slot {
                start: self.used,
                len,
                live: true,
            };
            self.used += len;
        }
        self.arena[self.used..].fill(0);
        Ok(())
    }

    #[allow(dead_code)] // Jobs without an explicit drop release on scope exit.
    fn release(&mut self, id: usize) {
        let slot = self.slots[id];
        let end = slot.start + slot.len;
        self.arena.copy_within(end..self.used, slot.start);
        self.arena[self.used - slot.len..self.used].fill(0);
        self.used -= slot.len;
        self.slots[id].live = false;
        for other in &mut self.slots {
            if other.live && other.start >= end {
                other.start -= slot.len;
            }
        }
    }

    #[allow(dead_code)] // A job may consist entirely of joined reads.
    fn call(
        &mut self,
        host: &mut impl Host,
        op: Op,
        id: usize,
        max: usize,
        inputs: [usize; 2],
    ) -> Result<(), Fault> {
        let (stored, free) = self.arena.split_at_mut(self.used);
        let cap = if op == Op::Compare { free.len() } else { max };
        let output = free.get_mut(..cap).ok_or(Fault::Limit)?;
        let mut first = true;
        let mut stopped = None;
        authorize(host, self.deadline, self.grants)?;
        let written = loop {
            let request = match op {
                Op::Snapshot => Request::Snapshot,
                Op::Read => Request::Read,
                Op::Cue => Request::CueCompletion,
                Op::Compare => Request::Compare {
                    page: self.slots[inputs[0]].text(stored)?,
                    note: self.slots[inputs[1]].text(stored)?,
                    max_tokens: max,
                },
            };
            let status = host.poll(first, request, output, self.deadline);
            first = false;
            // Never inspect an outcome before rechecking its authority.
            if stopped.is_none() {
                stopped = authorize(host, self.deadline, self.grants).err();
                if stopped.is_some() && status.is_pending() {
                    host.cancel();
                }
            }
            if let Poll::Ready(result) = status {
                if let Some(fault) = stopped {
                    return Err(fault);
                }
                break result?;
            }
        };
        if written.bytes > cap || written.tokens > (if op == Op::Compare { max } else { 0 }) {
            return Err(Fault::Limit);
        }
        if op != Op::Cue {
            let slot = Slot {
                start: self.used,
                len: written.bytes,
                live: true,
            };
            slot.text(self.arena)?;
            self.slots[id] = slot;
            self.used += written.bytes;
        }
        self.arena[self.used..].fill(0);
        Ok(())
    }
}
