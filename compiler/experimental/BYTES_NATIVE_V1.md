# Private Linux x64 Bytes extraction experiment

Run from a trusted checkout with Node 24, GCC and GNU binutils (tested with
GCC 14.2 and binutils 2.44).

    node --test compiler/experimental/bytes-native-v1.test.js

This is a closed test of 14 programs. The compiler accepts only internal
fixture names. It lowers the corresponding source, validates the complete
canonical Bytes IR and separately compares it with a hand-built expected
tree for that name. Specializations such as the true conditional, division
by literal zero, and the positive repeat with an identity step rely on this
exact match. No caller-provided source, IR, machine code, object or executable
path enters execution.

## Private call

The C host reads exactly one 264-byte frame from stdin and requires EOF.
It copies into exclusive stack storage and checks version, signed length
and every padding byte. Invalid frames exit 2 with no output. Canonical
missing input returns MissingInput with zero counters before evaluation.
Only a present frame reaches the hidden function. Its address in RDI remains
live and unchanged throughout. The leaf uses only volatile registers, with
no calls, stack adjustment or stores. EAX holds zero-extended values, ECX
is the repeat counter, EDX counts node visits and R8D counts completed loads.
Every payload load follows a signed nonnegative check and a strict upper
bound against the validated length. The effective byte offset is 8..263.

The private SysV integer pair returns the scalar word in RAX and diagnostics
in RDX (low 32 bits fuel used, high 32 bits reads). Positive words starting
at 2^31 reserve Overflow, Division, Limit, Bounds and MissingInput in order.
The host writes both little-endian words. This pair is local to the test.
The scalar execute(void) entry, aggregate ABI, ordinary CLI and profiles are
unchanged.

## Checks and scope

Before each link, GNU as assembles a separate symbolic program selected by
fixture name. The harness requires a relocation-free reference and checks
every byte of the direct ELF object, including metadata, hidden symbol,
padding and text. After linking in a private directory, it requires a unique
hidden or localized function within executable .text and compares its full
extent to the reference. Negative checks corrupt copies only. The trusted
checkout, host compiler, system linker and binutils are part of the test
environment. This does not authenticate an arbitrary executable.

Every fixture runs in fresh host processes over all 257 present lengths and
five additional inputs including repeated and changed contents. Tests cover
signed extrema, dynamic indexing from a byte, lazy skipping, Bounds before
Division, exactly 10000 visits and one visit too many. Both interpreter and
IR check results and faults. Successful counters come from the IR. The IR
throws on faults, so the test independently counts the expected prefix for
those paths. Fourteen malformed frames per fixture check protocol rejection
against the frame receiver. Missing input is checked separately.

No PCM, general lowering, performance or production claim follows. The new
native test skips unsupported platforms. The earlier #104 linux-x64.test.js
still asserts Linux x64 at module load, so unfiltered test discovery elsewhere
can fail independently. That portability change belongs to the sibling work.
