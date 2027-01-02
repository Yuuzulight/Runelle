# Private Win64 scalar interface review

Base `c16b4704b9cff122afa0d7c2b69a40b265d181b7`. Apply target.patch only
after the optimizer's direct.patch on the generated private scalar compiler.
No installed compiler, SDK, receipt or selector changes.

Run on Linux x64 with the frozen Linux scalar build directory (compiler.runelle,
rc2 and rt.o produced by tools/stage6/checked-task/compiler.py), GCC and GNU
binutils. All three inputs are pinned before use.

    python3 -I tests/checked-task/win-rmi/replay.py "$SCALAR_BUILD"

## Proposed coordinator decision

Reserve the eight-byte RMI1 ABI field `msft-x64` for target 1 on this review
path. The existing checksum covers it. Target 0 retains `sysv-x64`.
For these private x64 imports require a canonical matching origin, including
valid checksum and both headers. This deliberately excludes the ordinary
loader's permissive fallback for noncanonical interfaces. Both directions
of mismatched canonical imports returned 2 without an output object.
Do not roll this out piecemeal. Old loaders can ignore a failed origin,
and legacy Windows RMIs carrying sysv-x64 cannot be distinguished from ELF
by header alone. Rebuild dependencies, bind the target and actual object
bytes independently, and keep ARM outside this proposal.

The review verifier pins the exact loop_add declaration, ordinal step and
cleanup slots, policy, target, source, RMI and COFF bytes. Six mismatches
were refused by that verifier. These are provider expectations only.
RMI1 still erases both callback parameters to u64. No application role
authorization can follow from this record. Keep application declaration
offsets, role and effect proofs and final link identity mandatory. Windows
checked admission with matching Win64 interfaces still returned 2 without
an object. Socket v2 was untouched.

## Local evidence

* The reviewed Linux compiler reached an object fixed point at 391728
  executable bytes. It is a separate executable. All six stock Linux
  module object and interface pins, scalar client object and exact role
  proof matched. No Linux receipts were updated.
* GCC ms_abi invoked the pinned Runelle COFF probe body on Linux. A
  64-bit frame, two distinct indirect callbacks, context and fifth stack
  argument were checked through the result and callback order. Only the
  two abort relocations were resolved in the bridge. This evidence covers
  the scalar signature. It does not qualify Windows PE execution, unwind
  behavior, all types or the scheduler.
* Win64 compiler text was 400313 bytes, up 194 from 400119. It exceeds
  393216 by 7097 bytes before PE overhead. Compiler size, authenticated
  Windows staging and link, native replay, and exactly-once consuming
  cleanup remain separate blockers. No hosted jobs were launched.
