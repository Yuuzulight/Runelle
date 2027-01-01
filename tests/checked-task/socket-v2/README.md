# Private Linux x64 socket handoff

Runtime accepts the [five-symbol proposal](../socket-handoff.md) at
`fdcbdc6ee3d49362dc879244e513796debd58cf7` with the following decisions.
Reserve `checked-task-socket-v2` for a future independently authenticated
provider. This fixture enables no selector. Never link its module together
with v1, which has overlapping exports.

* Bind module `s6_owned_socket_v2`. Use the existing loop_new and loop_run
  signatures with one owner and no helper effects. The only socket issuer
  is open_udp_local_v2() returning Handle, zero on failure. Bind one fresh
  immutable owner in main. Check zero before the direct consuming call.
* loop_add_socket_v2(scope,step,cleanup,ctx,owner,ms) takes Handle, distinct
  declared fn(Handle)->i64 roles, provenance-free i64, Handle and i64.
  Require 1..60000 ms. An expired task or scope is refused before transfer.
  Index 0..63 commits. On -1 the generated caller must invoke the private
  r6_net_drop_owned_v2 once on its still-live fresh owner, drain siblings
  and report refusal. Preserve the admission error if caller drop also fails.
  Both paths end caller authority. Reject all aliases and raw operations.
* Internal r6_net_rekey_exclusive_v2 rotates a matching unpinned fresh
  generation under net_lock without wrapping or duplicating the descriptor.
  It changes the private slot kind to frame-owned. No callbacks or recoverable
  failure edges follow commit before publication. Cancellation after the last
  check belongs to the admitted frame. Stale or pinned input violates the
  compiler provenance precondition. Test observations of those refusals
  never call drop on invalid authority.
* task_wait_owned_v2(frame,next_pc,mask) is step-tail only with forward PC
  and mask 1..3. Only private word 14 supplies the wait token. Synchronous
  wait unpins before dispatch. Recheck identity, generation and stop state.
  Clear wait words before callback or termination. No token or event accessor,
  helper, raw poll, dial or foreign effect is admitted to checked clients.
* Terminal cleanup sees status after consumption. Drop retires under lock and
  attempts OS close once. Reserve -4 for a post-consumption close error unless
  an earlier error wins. Invalid or pinned drop is an invariant trap.
  Handles remain ordinary runtime words in this private test. Closed-world
  compiler enforcement is essential. Neither RMI1 nor the C ABI proves roles.

## Focused replay

Run `python3 -I tests/checked-task/socket-v2/replay.py "$SDK"` from this
checkout with the trusted Linux reference SDK pinned by replay.py, GNU
patch and cc. The installed runelle2 builds the isolated patched module.
The reference compiler digest starts with 9304b113. Reactor object and RMI
match R12. The R12 compiler and checked launcher were not exercised. For
integration regenerate all receipts with the chosen R12 compiler and bind
the actual provider, source declarations, role evidence and linked bytes.

Observed SHA-256 values

| Artifact | Digest |
| --- | --- |
| owned.runelle | 7836741de78190d1725eb0518be692890cc99344a1d4daee6fa3e3bdf6a66477 |
| owned.o | 226097f67687d87a59543b7d3a5696c70b3b05d82fba0da47cfd1970d04f1762 |
| owned.rmi | 62fdd5a05a708c84f8b8513ec2cbd580039de5796e7235426d63554a5c11ff23 |
| runtime.o | ded370949f5a1593761c26d87dea5c1751b6ec544d9ee024c6ff87cfc2444fd3 |

Eleven scenarios observed 76 closes and 73 exactly-once cleanups. Three
caller drops cover capacity, pre-cancellation and expired admission. A
separate pin probe refuses unpublished admission before a successful retry
after disarm. The observer checks index zero through 63, stale authority
after rotation and reuse, two wait turns, cancellation after admission and
inside poll, deadline, step and sibling faults, wait error, close error and
combined step/close error. Faults use linker wrappers around poll and close.
The close wrapper closes the real descriptor before reporting EIO. No
packets are sent. The C observer supplies trusted roles and models the
generated negative branch. No unsafe Runelle probes or checked applications
are executed.
