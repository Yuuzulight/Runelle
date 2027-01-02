# Linux x64 consuming socket review

This opt-in supplement to the [trusted fixture](README.md) starts at
31402ec13fb0f9d344379fbe5edb37792e078887. Use the verified diagnostics SDK from
[the combined replay](../DIAGNOSTICS.md), its matching host toolchain and a new private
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

## Checked single-owner joins

Base 85537772009468069bdc3074efd73732bc2a3f83. Install as above, then run

    "$NEW/bin/runelle2" run tests/checked-task/socket-v2/join.runelle --task-profile checked-task-socket-v2

After the issuer zero guard, the right side of the immutable routed binding
can now be a structured if expression up to three levels deep. Each test
reads cancel_is_cancelled(tok) and compares with 0 or 1. Each leaf must
move owner directly or return Last(owner), where Last is the final checked
forwarder. At least one leaf must reference Last. This retains the prior
refusal of bypassing the whole helper chain with an unconditional alias.

The checked pass visits both arms with the same live binding. By construction
each successful leaf consumes that binding once and yields the same unique
token. The only joined state is one live result with the old name dead.
The helper-use bit is separate from that invariant. Only the selected
runtime arm executes. No condition borrows the socket or authorizes transfer.
Admission still rechecks cancellation and owns the only generation change.
Neither early exits nor partial moves, raw drops, extra bindings, alternate
owners or effects in the arms are permitted. This is a local expression rule,
with no flow analysis across arbitrary statements, loops or module calls.

In the Linux installed replay, 17 clients passed check, run, build and
byte comparison before observation. Six new cases include reversed tests,
depth three, pre-cancellation and post-admission cancellation. A separate
observer redirects only the client's cancellation lookup to count reads.
The depth-three case saw three reads on the selected path and one when
pre-cancelled. There were 17 correct-generation drops and closes, 13 task
cleanups and four caller drops. The socket suite refused 19 join violations,
46 earlier invalid clients, two selector swaps and ten provider substitutions.
The scalar suite retained nine cases and 61 refusals. Diagnostics separation
passed. Windows checked execution remains unsupported.

| Linux review artifact | SHA-256 |
|---|---|
| Diagnostics SDK SHA256SUMS | b073e532b445bc848c30fdcef9378a3c7eca691e8ba155f8a689d9a8cc79b999 |
| Three identical socket compiler objects, 379816 bytes | ecf54744d56544fc4c1cf95aefc4f0e756e4fca0018cc576f69be73798262797 |
| Socket compiler, 392160 bytes | 331a69ffee84817063b596bf5f20f6851c512ec0a1ccb6fe9d1903845086425d |
| Socket contract | 6a786a2732733d172bd64576f48577da1479cb670a219af9ef2157974fe4ccda |
| Dual launcher | ced181ef4c3dce5a288099c64e29cb6220185c95ffea65ccd3dfc0f848f2c884 |
| Checked SHA256SUMS | 486603bb00b5317d76889400a07aa4c33777eb47eb3dd1d2dbb0a9afcc91564c |

## Historical linear forwarding contract

The forwarding extension starts at 1d606b28705a9142aaa2f171b76e6d04eff7d12f.
The integrated tree 4ed520018c35b1e250a4087a97ff9b9ed7a37d9b changes
registry installation and other independent tools. Its checked-task and
async provider sources match that predecessor. Apply this delta once and
retain the exact R12 SDK for this replay. A different installed inventory
requires separate authentication.

    "$NEW/bin/runelle2" run tests/checked-task/socket-v2/forwarding.runelle --task-profile checked-task-socket-v2

With no helper, admission still takes owner directly. Optionally declare one
through eight ordinary private functions between the roles and main. Each
must have a distinct uppercase-initial name and a single Handle argument
and Handle result. The compiler infers a consuming, returning contract from
the checked body. The first function returns its parameter exactly once.
Each later function returns the direct call of the previous function on
its own parameter. There are no other effects or exits in the chain.
Inductively, every call consumes one binding and returns exactly the same
live token without duplication. No runtime generation changes at these
local moves. After the issuer zero check, main must immediately bind
`let routed = Last(owner)` and admit routed. The previous binding is
dead for every subsequent expression. The compiler checks interned symbol
identity, distinct roles, depth, direct target and return shape before
ordinary lowering. These are static moves, with no promise of stack erasure.

This proves linear forwarding, including nested calls, only. The signature
alone conveys no ownership outside this pass. Branch-dependent returns,
skipped links, earlier exits, scalar side arguments, arbitrary borrows,
resource operations inside helpers, recursive calls, multiple live owners
and cross-module transfer require flow-sensitive summaries and separately
authenticated contracts. The previous ABI and refusal adapter are unchanged.

## Historical linear receipts

| Artifact | SHA-256 |
|---|---|
| R12 SDK inventory | 07f34a4e7e55f07bdc065ea5ab2d6a7179566333d73cfc399ef90c1413ba61f3 |
| Three identical compiler objects, 379312 bytes | f9e4661813bdc025f47a2991e44c08370ef7204251e3e4981ee2edefb783ba51 |
| Socket compiler, 392160 bytes under 393216 | 2ce4b607037230a1be76e60ad6fda17696d84fa211073682a4fc840f68358100 |
| Socket contract | 8a2952aeaee17fc71b2ff8d8b3639b85da362c3a3c91e818b17159c563aa1feb |
| Dual launcher | 3aebb9c9636d0979f0358c98577ffb253d987a43d1cca94835e7164a0b6ccffd |
| Kit SHA256SUMS | 906574bae5735e098d20656a420266f6f2beb9c98610ca81b4866862e491532b |

The installed test checks success, step fault, pre-cancel refusal, cancellation
before dispatch, deadline on unreadable UDP and renamed roles. Each build
matches a separate byte replay before observer relinking. The observer counts
close and the fixture's single task_status read per cleanup, requiring close
first. The six existing and five forwarding cases cover
depths two and eight, including refusal, cancellation and step error at
depth two. The observer matches the issued token at rekey and the correct
generation at drop. Eleven drops and closes, nine terminal cleanups.
Two pre-cancelled admissions dropped the original token in the caller.
All 23 existing and 23 new invalid clients and two profile swaps are check-only. Ten component
changes are rejected on a disposable kit. The scalar suite retains nine native
cases and 13 + 33 + 15 refusals. The wider 11-scenario C fixture is independent
prior evidence, not checked-source coverage. No external traffic or foreign
target qualification.
