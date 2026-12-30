# PairMap8 private experiment

From the repository root run

    node cli.js check compiler/experimental/variable-map.runelle
    node --test --test-name-pattern='PairMap8|PairInput2 indexed map|PairInput Linux objects|PairInput3 Win64 all fuel' compiler/experimental/form-win64-pair.test.js compiler/experimental/form-record-objects.test.js compiler/experimental/form-native.test.js

Only the ordinary interpreter is available via CLI. This opt-in synthetic test
uses two fixed checked sources. The source determines the descriptor. The
PairInput3 frame supplies data only. Compare the full descriptor and check
every Bool, header, count, logical length and padding on an owned copy before
calling. Never invoke the internal leaf directly on incoming bytes. The bare
leaf repeats envelope checks but cannot authenticate nominal identity.

The accepted AST is exactly the signed reader, persistent builder, indexed
conditional score and ordered checked addition in variable-map.runelle,
allowing nominal renames. Each collection has capacity eight. No callback
lookup from the frame, alternative operations or dynamic dispatch. Row i
starts at frame offset 12+8i and its final byte is at 19+8i, strictly before
the descriptor at 12+8n for i<n. Its signed high byte times 2^24 plus the
lower 24 bits always fits Int. The builder pushes at most eight records.
The input is immutable and disjoint from the cleared 80-byte destination.
The private leaf uses volatile registers only. The Linux adapter reserves
32 bytes of shadow space, 80 of local storage and eight for alignment,
and forwards the existing by-value frame. ELF and COFF share a 255-byte leaf.

Seven initial visits and 51 per row (+2 for a negative weight) can be
accounted together because construction cannot fault on admitted frames.
The sign scan may inspect validated immutable data before detecting Limit.
There is no observable read trace or partial source state. Each active score
costs seven visits and each inactive score four. Check fuel before checked
addition and before publishing each score at 8+8i. Only completed scores
advance the scratch count. Only after the entire map succeeds charge one
seed visit, then three per checked sum, left to right. Maximum cost is 512.
The scalar return is the only source result. Windows also checks private
scratch, including fault prefixes and unused lanes. The Linux probe checks
the scalar, fault, fuel, input copy, stack and preserved registers.

Both source bindings use 17 synthetic frames, all counts and 515 budgets.
The hosted interpreter checks exact completion thresholds, one below, and
normal fuel. A separate BigInt calculation checks every cut. Require GNU
assembly and linked ELF verification on Linux, ML64 and linked PE verification
on Windows before launch. Offline PE checks alone give no Windows runtime
evidence. Frozen Linux corpus hashes and prior Win64 fold, all and two-row
map object hashes remain gates. No default compiler or package change.
