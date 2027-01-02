# Win64 scalar frame review checkpoint

Base 2afd5b42d4c25b0f7fa37697bfe92f26483918e6. This isolated [patch](frame.patch)
applies to the temporary compiler after the direct integer transfer and target RMI
patches. No installed file changes. [Raw results and hashes](results.txt).

| Linux-hosted cross-emission | COFF file | .text | 393216 minus text |
|---|---:|---:|---:|
| Metadata candidate emitting itself | 405013 | 400313 | -7097 |
| New compiler emitting metadata source | 389621 | 384923 | 8293 |
| New compiler emitting itself | 389965 | 385265 | 7951 |

**Windows admission remains blocked.** The new compiler's own text decreased
by 15048 bytes. Its object also has 918 bytes of read-only data. A real linked
PE has to fit the original strict executable bound including the runtime,
imports, headers and padding. Linux GNU ld here has an i386pep emulation
but no Windows CRT, SDK/import libraries or qualified Windows toolchain.
No stubs, PE size estimate, Windows execution or Windows fixed point.

## Layout argument

The pinned allocator runs immediately before emission. Any floating or vector
virtual register forces at least the XMM14/15 scratch bits in F_XMM_CS_MASK.
The same predicate in the prologue and spill_disp requires zero mask, no vector
flag, no hidden return storage, no debug and no -O0. All five are read-only
nonnegative function or invocation flags during emission. A bitwise union
tests zero without five short-circuit branches. An initial short-circuit
form added enough Linux code to move .rodata one page and failed at 395824
bytes. That form was discarded. Linux final size remains 391728 bytes.

* Seven saved GPRs have starts at RBP minus 8 through 56. The 8-byte
  service or indirect scratch begins at minus 64. No XMM save is needed
  on the compact path. All other Win64 frames keep the 240-byte base,
  16-byte stride and matching XMM6–15 restore offsets.
* Number the spills, then max-call temporaries, then parameter saves from
  zero. Slot j occupies depths 65+8j through 72+8j below RBP. Spills
  decode allocator home -(j+1). The call and parameter bases advance by
  exactly their preceding slot counts times eight. No slot can overlap
  a saved register, the scratch or another slot.
* With N total slots, C maximum arguments and S = 32 + 8 max(C-4,0),
  subtract align16(72+8N+S) after push rbp. The deepest occupied slot
  ends at depth 64+8N. The outgoing area occupies the first S bytes
  above RSP, including 32 bytes of shadow space and stack arguments
  from RSP+32. Thus at least eight bytes separate it from the slots.
  The return address and RBP push leave RSP aligned before subtraction.
  Incoming stack arguments still start at RBP+48. No saved-register
  instruction, epilogue, service call or checked arithmetic rule changes.

## Focused replay

Use a trusted Linux x64 build from [the diagnostics instructions](../DIAGNOSTICS.md),
GNU binutils, GCC, patch and Python 3. SDK is the ordinary diagnostics prefix,
NEW is the independently verified checked install with sockets. REF must be
fresh unless reusing the frozen scalar build. Run from repository root.

    set -eu
    python3 -I tools/stage6/checked-task/compiler.py "$SDK/bin/rc6" "$REF"
    python3 -I tests/checked-task/win-frame/replay.py "$REF"
    (cd "$NEW" && sha256sum --quiet -c SHA256SUMS)
    "$NEW/bin/runelle2" run tests/checked-task/positive.runelle --task-profile checked-task-v1
    "$NEW/bin/runelle2" run tests/checked-task/socket-v2/client.runelle --task-profile checked-task-socket-v2

The replay pins the historical source, scalar compiler and runtime. Last two
Linux executable and object stages compare byte for byte. The new compiler
also regenerates the exact Linux object for the previous source. On that
same source the GNU disassembly check compares all 88566 Win64 instructions
by ordinal, normalizes branch targets and REL32 symbols, checks all 551
aligned frames and 11546 slot remaps, and verifies outgoing area separation.
This comparison is specific to this integer compiler. It preserves 3420 jo
branches. FP/vector, -g and -O0 controls compare as whole unchanged objects.

Only hash-pinned COFF fixture bodies enter the GCC ms_abi Linux bridge.
It resolves the two reviewed abort calls. Coverage includes 512 varying
12-argument vectors with live values across a reversed stack call, ordered
five-argument callbacks, 6561 arithmetic tuples, two signed limits and
four overflow exits. Provider interfaces, Linux object identity, role proof,
cross-import denial and Windows checked refusal are tested directly.
The installed runs exercise the frozen Linux controls only.

The new Windows async object hash in results.txt differs from the metadata
receipt. Do not reuse the old object receipt. Require independent callback
and provider authentication, protected staging, linked Windows size and
native replay, and separate consuming cleanup qualification before admission.
