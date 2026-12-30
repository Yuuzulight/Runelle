# Direct Float32 tree objects on Windows x64

This isolated compiler qualification emits one AMD64 COFF object and links
one executable per synthetic source tree. Each contains straight-line
scalar SSE code for the tree. No DLLs, host function dispatch, runtime
tree interpreter, new public syntax or production compiler changes.

## Reproduce

In a trusted checkout, change to `tools/float32-win-direct`. Use the
first command on Linux x64 with the pinned Debian binutils 2.44. Use the
second from the Visual Studio 2022 x64 native tools prompt on Windows.

```sh
node proof.js --offline
node proof.js --windows-x64
```

Both commands accept exactly the indicated flag. They generate only the
fixed synthetic corpus and require the same ordered SHA-256 digest
`2069c708718941da1cda69b9063901a06494375451410a37eecb52813f128707`.
No source, object, executable, extra flags or host paths are accepted.
Use Node 22 or 24. The workflow runs only on the qualification branch.

## Source, data and ABI limits

The [checked source plan](../float32-win-trees/plan.js) supplies the same
1–16 Float32 parameters, depth 32 and 0–62 ordered add/mul calls.
The private slot writer's single-word input selects an embedded synthetic
row at runtime. This private test index exposes no pointer or public calling
convention for arbitrary tensors. Each reviewed object contains 1–270 rows,
at most 16 little-endian binary32 words per row, and less than 8192 bytes
of combined code and data. A bounds check precedes multiplication and
RIP-relative indexing. An unconditional branch skips the read-only data.
The payload contains inputs only. Expected answers stay in the Node test.

The function saves RBP and reserves 224 bytes. RSP+8 through +71 hold
normalized inputs. +72 through +79 hold saved and controlled MXCSR.
The top 128 bytes hold up to 32 temporary Float32 values. Evaluating the
left child at depth d and the right at d+1 makes it safe to overwrite
the left slot only after both results exist. There are no nested calls.
Only volatile registers and the saved frame register are used.

The result in RAX is a zero-extended binary32 word or a negative status.
−65 rejects an invalid row. Input guards reject NaN (−1) or infinity
(−2) in declaration order before arithmetic, even for unused inputs.
Postorder operation k, starting at one, returns −(2+k) on overflow.
The oracle requires an unambiguous operator line for every expected
overflow in this corpus. Both zero signs become +0 at input and after
every operation. Each separate addss or mulss rounds to nearest-even
with gradual underflow under MXCSR 0x1f80. Overflow stops before the
next operation. Success and arithmetic failure restore caller MXCSR.

## Verification boundary

The writer and linked-image verifier are unchanged snapshots of
`compiler/experimental/typed-slots/{win64.js,win64-linked.js}` from
`d81b69bbf364af355ba592323c8185dfde5cf585`. The non-entry frame hook
supplies the existing prologue, epilogue and unwind description. Its
integer fault blocks are unreachable from this profile.

* Resolve and verify the plan, then emit twice. Check the full COFF layout,
  all three section headers, the single unwind record, its three RVA
  relocations and both symbols. The independent GNU assembly walk reduces
  checked tokens at closing parentheses. Linux compares every code and
  data byte with the pinned assembler output.
* Before linking, both platforms pin the complete ordered set of objects,
  reference assembly strings, oracle result buffers and fixed C caller.
  The caller and MSVC toolchain, CRT, OS, Node and workspace are trusted.
* On Windows link twice with reproducibility enabled. Require one RX code
  section, a unique exact match for the entire emitted contribution,
  the expected function extent and linked unwind recipe. Recompare the
  complete images and reread from the private directory before execution.
  No supplied binaries are loaded. No executables are published.
* Compare all raw returns to the independent BigInt oracle or directed
  expectations cross-checked with Wasm and the source interpreter.
  Each executable sees indices 0 through 270 plus UINT32_MAX under
  deliberately non-default MXCSR. Check exact restoration on every call.

## Recorded run

[Windows Server 2022 x64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52683285264/job/163042295542)
passed at `23d2cd6aea5ce968cda5e7de535494a2ae941f85`. All 138 distinct
objects and executable hashes are in the job log. All 4096 seeded cases,
19 directed cases and 1080 historical cases matched. These included
2952 finite results, 454 NaN refusals, 409 infinite input refusals and
1380 first-overflow reports. All 32341 invalid indices were refused.
MXCSR restoration passed on all 37536 calls. This qualifies only the
fixed synthetic tables and the corresponding per-tree code.
