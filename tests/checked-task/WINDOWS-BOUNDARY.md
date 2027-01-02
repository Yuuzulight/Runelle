# Windows x64 checked admission gate

Reviewed `39664d4af72dabeed6f0d7a85efb6b277a845462`. Keep both Windows
selectors refused. The ordinary Windows diagnostic SDK test checks two
unsupported arguments. It never invokes a checked compiler.

Reproduce on Linux x64 with an authenticated Linux bootstrap and a fresh
absolute WORK path. The local seed was the prior trusted SDK rc6 with SHA-256
`9304b11362b785a1e3a5c4e5e5a228b466ae061177323fc02db8761478b93048`.
The rebuilt scalar fixed point matches the exact [diagnostics receipt](DIAGNOSTICS.md).

    python3 -I tools/stage6/checked-task/compiler.py "$RC6" "$WORK"
    python3 -I tests/checked-task/windows-boundary.py "$WORK/rc2" "$WORK/compiler.runelle"

* Linux rc2 was 391728 bytes. The unchanged private compiler source emitted
  576245 bytes of Windows COFF with one 571548-byte non-COMDAT text section.
  That section alone exceeds the checked builder's strict 393216-byte
  executable threshold by 178332 bytes. This is a cross-emission measurement,
  not a linked PE size. The current section layout cannot recover the gap by
  discarding unused runtime functions. Qualify Win64 compiler size first.
* All three Windows provider objects were AMD64 COFF, yet their RMI1 headers
  report sysv-x64. The same interfaces yielded the exact expected scalar
  role proof for ELF. Win64 returned 2 without an object. Both private
  passes explicitly require target 0. The compiler defaults to target 0,
  so a Windows launcher must request target 1 explicitly and independently
  verify COFF and PE identity, including provider and callback ABI.
* The installer currently requires Linux receipts and rebuilt Linux objects.
  The native launcher requires Linux process identity, file staging, tool
  pins and process APIs. A Windows implementation needs its own independently
  authenticated SDK and linker receipts, protected staging, reparse-safe
  no-replace output, role proofs and installed replay before selector support.
* Socket v2 additionally requires a Windows equivalent of the GNU link-time
  admission wrapper in consume.c and the Linux-only local UDP issuer. A
  negative admission must drop the caller owner once. Every nonnegative
  admission including zero must transfer cleanup. Keep this separate.

No Windows host run, selector edits, checked program execution or unsafe
probe execution. The replay emits objects in a temporary directory only.
