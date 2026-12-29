# Bounded Bytes frame V1: private storage contract

This is a **diagnostic model and storage contract** on the checked direct
Bytes IR bridge, not a native implementation. The ordinary scalar and
Bytes/Rust/Wasm backends, direct ELF generator and CLI do not accept this
frame. No ABI is published or promised.

The trusted producer copies the actual internal storage of a non-shared
Uint8Array view into a new, zero-initialized fixed-size frame. The exact
264 bytes contain these little-endian fields:

| Offset | Size | Field |
| --- | ---: | --- |
| 0 | 4 | Unsigned version, exactly 1 |
| 4 | 4 | Signed logical length, -1 (missing) or 0..256 |
| 8 | 256 | Payload bytes, followed by zero padding |

- Missing input (-1) requires all 256 bytes to be zero. A present empty
  input has length 0 with all zero storage; these states are distinct.
- Wrong input type, shared/detached sources and oversize views are
  rejected by the original snapshot helper; no frame is generated.
- The receiver makes its own fixed 264-byte physical copy before reading
  even the version. It refuses all other actual storage lengths, shared
  or detached views, unsupported versions, out-of-range logical lengths
  and nonzero padding. No coercion, user-controlled allocation, padding
  data leak, ordinary result or native execution occurs on malformed
  frames (InvalidBytesFrame is a diagnostic protocol error).
- No mutable owner data escapes; each invocation independently checks
  the verified typed IR and snapshots the owned logical byte view. Input
  is validated before the root even when no input-read node executes.
  Higher-level prepare/executeFrame/executeWire check source/IR before
  touching external data.

A subsequent *private native test* must use a trusted in-process wrapper:
allocate a fixed exclusive 264-byte stack buffer; validate and copy the
version, signed length and physical bytes; only pass the buffer's address
to a hidden generated function internal to the trusted test binary.
No pointer is accepted from an external caller, no pointer is serialized,
and no snapshot byte is interpreted as an instruction, branch address
or offset outside the logical buffer. The owner remains live throughout
the call. A future independently verified register convention must keep
that internal address separate from expression temporaries and restore
callee-saved state and stack on every normal or fault return. The
whitelisted emitted code must not write through the snapshot address.
Length and byte nodes charge both expression and input child before
evaluating a byte index; signed index must be nonnegative and strictly
less than validated length before any load. Distinct missing and protocol
errors are checked before execution; malformed frames never become
language results. Keep the existing scalar result/fault mapping plus
new typed Bytes faults in a distinct profile.

Before any native qualification, compare each independently assembled
fixed fixture against direct emission, validate the complete object
layout/no relocations and recheck the linked function bounds and bytes.
Exercise repeated independent buffers and first-fault/lazy/fuel edges,
then qualify PCM only after the core is proven. The current direct x64
encoder has no verified input argument convention (its execute takes no
args) and does not accept Bytes nodes; this patch deliberately does not
add machine instructions or skip that validation.

```
node --test compiler/experimental/bytes-frame-v1.test.js
```

The standalone tests cover all 257 present logical lengths, canonical
missing, signed bounds, zero padding, malformed and shared/detached
storage, subviews, mutation between calls, source-first faults, exact
fuel exhaustion and lazy evaluation against the interpreter. No system
assembler or linker is invoked here; no executable bytes or user files
are accepted. This is not native execution, a speed claim, or a claim
of physical memory safety beyond this JS contract.
