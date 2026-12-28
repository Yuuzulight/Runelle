use job::{Fault, Host, Limits, Op, Request, Written};
use std::task::Poll;

#[derive(Default)]
struct Mock {
    mode: &'static str,
    calls: Vec<&'static str>,
    polls: usize,
    cancels: usize,
    drained: usize,
    grants: std::cell::Cell<usize>,
    attestations: std::cell::Cell<usize>,
}

impl Host for Mock {
    fn now_ms(&self) -> u64 {
        if self.mode == "expired" && self.polls > 0 {
            8001
        } else {
            0
        }
    }
    fn cancelled(&self) -> bool {
        self.mode.starts_with("late") && self.polls > 0
    }
    fn permits(&self, op: Op) -> bool {
        if self.mode.starts_with("joined") && op == Op::Snapshot {
            self.grants.set(self.grants.get() + 1);
            // Pending adds a control check before the final Ready poll.
            return self.grants.get() < if self.mode == "joined" { 6 } else { 7 };
        }
        !(self.mode == "unknown" && op == Op::Snapshot) && self.mode != "deny" && !(self.mode == "revoke" && self.polls > 0)
    }
    fn legacy_attested(&self) -> bool {
        self.attestations.set(self.attestations.get() + 1);
        !matches!(self.mode, "unknown" | "attest-denied")
            && !(self.mode == "attest-revoked" && self.attestations.get() == 6)
    }
    fn cancel(&mut self) {
        self.cancels += 1;
    }
    fn poll(
        &mut self,
        first: bool,
        request: Request<'_>,
        out: &mut [u8],
        _: u64,
    ) -> Poll<Result<Written, Fault>> {
        self.polls += 1;
        let (name, text, tokens) = match request {
            Request::Snapshot => ("snapshot", "page", 0),
            Request::Read => ("read", "note", 0),
            Request::Compare {
                page,
                note,
                max_tokens,
            } => {
                assert_eq!((page, note, max_tokens), ("page", "note", 128));
                (
                    "compare",
                    "answer",
                    if self.mode == "tokens" { 129 } else { 1 },
                )
            }
            Request::CueCompletion => ("cue", "", 0),
        };
        if first {
            self.calls.push(name);
            if self.mode.strip_prefix("joined-") == Some(name) {
                return Poll::Pending;
            }
        }
        match self.mode {
            "busy" => return Poll::Ready(Err(Fault::Unavailable)),
            "refused" => return Poll::Ready(Err(Fault::Denied)),
            _ => {}
        }
        if self.mode.ends_with("-now") || self.mode.ends_with("-later") {
            if !self.mode.starts_with(name) {
                if self.cancels == 0 {
                    out[0] = 42;
                    return Poll::Pending;
                }
                assert!(!first);
                assert_eq!(out[0], 42);
                self.drained += 1;
                return Poll::Ready(Err(Fault::Engine));
            }
            if first && self.mode.ends_with("-later") {
                return Poll::Pending;
            }
            out[0] = 255;
            let bytes = if self.mode.contains("invalid") {
                1
            } else {
                out.len() + 1
            };
            return Poll::Ready(Ok(Written { bytes, tokens: 0 }));
        }
        if cfg!(paired) && matches!(self.mode, "ok" | "sibling") {
            if name == "snapshot" {
                if first {
                    return Poll::Pending;
                }
                assert_eq!(self.calls, order());
                assert_eq!(self.cancels, usize::from(self.mode == "sibling"));
            }
            if name == "read" && self.mode == "sibling" {
                return Poll::Ready(Err(Fault::Missing));
            }
        }
        if self.mode.starts_with("late") {
            if first {
                out[0] = 42;
                return Poll::Pending;
            }
            assert_eq!((out[0], self.cancels), (42, 1));
            if self.polls == 2 {
                return Poll::Pending;
            }
        }
        if matches!(self.mode, "late-error" | "expired" | "revoke" | "engine") {
            return Poll::Ready(Err(Fault::Engine));
        }
        if self.mode == "invalid" {
            out[0] = 255;
            return Poll::Ready(Ok(Written {
                bytes: 1,
                tokens: 0,
            }));
        }
        if self.mode == "overflow" {
            return Poll::Ready(Ok(Written {
                bytes: out.len() + 1,
                tokens: 0,
            }));
        }
        out[..text.len()].copy_from_slice(text.as_bytes());
        Poll::Ready(Ok(Written {
            bytes: text.len(),
            tokens,
        }))
    }
}

fn order() -> [&'static str; 2] {
    if cfg!(reversed) {
        ["read", "snapshot"]
    } else {
        ["snapshot", "read"]
    }
}

fn terminal_cases() {
    let mut arena = [0u8; 32];
    for mode in ["joined", "attest-denied", "attest-revoked"] {
        if mode != "joined" && !cfg!(legacy) { continue; }
        let mut host = Mock { mode, ..Mock::default() };
        let limits = || Limits { live: 32, calls: 2, tokens: 0, elapsed_ms: 8000 };
        let result = job::run(&mut host, limits(), &mut arena).map(|lease| lease.text().to_owned());
        assert_eq!(result, Err(Fault::Denied));
        let count = if mode == "attest-denied" { 0 } else { 2 };
        assert_eq!(host.calls, &order()[..count]);
        assert_eq!((host.polls, host.cancels), (count, 0));
        if mode == "joined" {
            assert_eq!(host.grants.get(), 6);
        } else {
            assert_eq!(host.attestations.get(), if count == 0 { 1 } else { 6 });
        }
        assert_eq!(arena, [0; 32]);
        println!("{}:{}:Denied", mode, host.calls.join(","));
        host.mode = "retry";
        host.calls.clear();
        let output = job::run(&mut host, limits(), &mut arena).unwrap();
        assert_eq!(output.text(), "page");
        drop(output);
        assert_eq!(host.calls, order());
        assert_eq!(host.cancels, 0);
        assert_eq!(arena, [0; 32]);
    }
}

fn main() {
    if cfg!(terminal) { return terminal_cases(); }
    let mut arena = [0u8; 64];
    for mode in [
        "busy",
        "refused",
        "edge",
        "joined",
        "joined-snapshot",
        "joined-read",
        "deny",
        "unknown",
        "small",
        "calls",
        "budget",
        "revoke",
        "expired",
        "engine",
        "invalid",
        "overflow",
        "tokens",
        "late-ok",
        "late-error",
        "sibling",
        "snapshot-invalid-now",
        "snapshot-invalid-later",
        "snapshot-overflow-now",
        "snapshot-overflow-later",
        "read-invalid-now",
        "read-invalid-later",
        "read-overflow-now",
        "read-overflow-later",
        "ok",
    ] {
        if cfg!(reads_only) && !mode.starts_with("joined") && !matches!(mode, "ok" | "edge" | "busy" | "refused") {
            continue;
        }
        if !cfg!(reads_only) && (mode == "edge" || mode.starts_with("joined")) { continue; }
        let matrix = mode.ends_with("-now") || mode.ends_with("-later");
        if (!cfg!(paired) && (matrix || mode == "sibling"))
            || (cfg!(reversed) && !matrix && mode != "ok")
        {
            continue;
        }
        let mut host = Mock {
            mode,
            ..Mock::default()
        };
        let limits = Limits {
            live: if mode == "edge" { 31 } else { 64 },
            elapsed_ms: 8000,
            calls: if mode == "calls" { 3 } else { 4 },
            tokens: if mode == "budget" { 127 } else { 128 },
        };
        let size = if mode == "small" { 15 } else { 64 };
        let value =
            job::run(&mut host, limits, &mut arena[..size]).map(|lease| lease.text().to_owned());
        assert!(arena.iter().all(|&b| b == 0));
        if matrix {
            let both = mode.ends_with("-later") || mode.starts_with(order()[1]);
            assert_eq!(host.calls, &order()[..if both { 2 } else { 1 }]);
            assert_eq!((host.cancels, host.drained), (both as usize, both as usize));
        }
        match mode {
            "edge" | "deny" | "unknown" | "small" | "calls" | "budget" => assert!(host.calls.is_empty()),
            "late-ok" | "late-error" => {
                assert_eq!((host.cancels, host.polls, host.calls.len()), (1, 3, 1))
            }
            _ => {}
        }
        let expected = match mode {
            "deny" | "unknown" | "revoke" => Err(Fault::Denied),
            "expired" => Err(Fault::Deadline),
            "busy" => Err(Fault::Unavailable),
            "refused" | "joined" | "joined-read" | "joined-snapshot" => Err(Fault::Denied),
            "ok" if cfg!(reads_only) => Ok("note".to_owned()),
            "engine" => Err(Fault::Engine),
            "sibling" => Err(Fault::Missing),
            "invalid" => Err(Fault::Protocol),
            bad if bad.contains("-invalid-") => Err(Fault::Protocol),
            "late-ok" | "late-error" => Err(Fault::Cancelled),
            "ok" => Ok("answer".to_owned()),
            _ => Err(Fault::Limit),
        };
        assert_eq!(value, expected, "{mode}");
        println!(
            "{}:{}:{}",
            mode,
            host.calls.join(","),
            value.unwrap_or_else(|e| format!("{e:?}"))
        );
    }
}
