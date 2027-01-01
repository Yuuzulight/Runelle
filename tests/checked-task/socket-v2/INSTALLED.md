# Linux x64 consuming socket review

This opt-in supplement to the [trusted fixture](README.md) starts at
31402ec13fb0f9d344379fbe5edb37792e078887. Use the verified R12 SDK from
[the scalar replay](../R12.md), its matching host toolchain and a new private
prefix. Keep the SDK and generated kit immutable. The launcher is the trust
root, so verify it and the kit receipt independently before use. Local
digests are build receipts and supply no distribution signature.

    python3 -I tools/stage6/checked-task/install-native.py "$SDK" "$NEW" --with-socket
    (cd "$NEW" && sha256sum -c SHA256SUMS)
    python3 -I tests/checked-task/socket-v2/installed.py "$NEW"
    python3 -I tests/checked-task/verify.py "$NEW"
    "$NEW/bin/runelle2" run tests/checked-task/socket-v2/client.runelle --task-profile checked-task-socket-v2

Without the install flag the native installer provides only the scalar selector.
The ordinary SDK, trusted-only async path and unselected CLI are unchanged.
The native review launcher and its contract hashes change. Rebuild the launcher
and both profiles together. Never combine the two async modules in one link.

## Enforced subset

The private compiler uses the existing lexer, symbol table and checked role
pass with a different main grammar. It accepts the original source bytes.
See client.runelle for fixed binding names and order. Exactly one fresh
loopback UDP owner can reach a direct admission after the zero guard.
Context is a signed decimal scalar. Scope and admission durations are 1..60000
ms. Steps may yield or request an opaque owned wait at consecutive PCs
(mask 1..3). Neither role receives a socket token. No raw I/O, arbitrary
helpers, timer instruction, user drop, owner copies or subsequent owner
uses. Optional cancellation before issue or after admission. Scope failure
returns 91, issuer failure drains and returns 92, refusal drains and returns
90. Success returns the loop status. Existing fatal traps do not unwind.

Compiler proof carries source sites for both roles, issuer and consuming call.
The provider contract binds declaration offsets, exact source, interfaces,
objects, compiler, adapter and toolchain. The link stage uses GNU ld
--wrap=loop_add_socket_v2 with consume.o to implement the caller's negative
edge. No extra public provider export. Only a negative index drops the fresh
owner, retaining refusal even on OS close error. Index zero already commits.
Thereafter only terminal frame cleanup retires the rotated token. The private
compiler object alone is **not** a complete lowering. Linking it outside the
pinned launcher omits the refusal obligation.

## Local receipts

| Artifact | SHA-256 |
|---|---|
| R12 SDK inventory | 07f34a4e7e55f07bdc065ea5ab2d6a7179566333d73cfc399ef90c1413ba61f3 |
| Three identical compiler objects, 379952 bytes | fbb548bcb5e2e2d1f1a39a4b4831500e7c49613115dc5c17022cc9fee01abab5 |
| Socket compiler, 391728 bytes under 393216 | 9853b7dfbc0b51f483d08be0d3eff3946f9cc46858c761e7596dbb6a4a00785c |
| Socket contract | 7186cd92f532c888b909a44f9341a1d71efa958ec307dc57f2e3aeabbdac809d |
| Dual launcher | 45c4de9edec38f53b754c878a533bb81a14b46fa6d6b93abd79e0f57fc28cb2b |
| Kit SHA256SUMS | 0c5e5d2d0775fab63711a7b55ee40764435a313f11af3dedb6b3c9c5ba306776 |

The installed test checks success, step fault, pre-cancel refusal, cancellation
before dispatch, deadline on unreadable UDP and renamed roles. Each build
matches a separate byte replay before observer relinking. The observer counts
close and the fixture's single task_status read per cleanup, requiring close
first. Six closes and five cleanups. The refused owner never entered a task.
All 23 invalid clients and two profile swaps are check-only. Ten component
changes are rejected on a disposable kit. The scalar suite retains nine native
cases and 13 + 33 + 15 refusals. The wider 11-scenario C fixture is independent
prior evidence, not checked-source coverage. No external traffic or foreign
target qualification.
