# Private Win64 argument staging experiment

Base 39664d4af72dabeed6f0d7a85efb6b277a845462. The review in
[ec2cca3](https://github.com/Yuuzulight/Runelle/blob/ec2cca3cef690ac8208d14723589ad612c2652e7/tests/checked-task/WINDOWS-BOUNDARY.md)
still applies. Both Windows selectors must remain refused. This patch applies
only to the generated scalar compiler inside a temporary review directory.
It changes no installed receipts or defaults.

Use Linux x64 with the trusted diagnostics SDK from [the installed gate](../DIAGNOSTICS.md)
and GNU patch, objcopy and GCC. SDK means the ordinary prefix before the
checked launcher is added. Run from repository root.

    python3 -I tests/checked-task/win-size/replay.py "$SDK"

Expect an invalid-program diagnostic for the Windows refusal at the end.
The harness requires the historical compiler/source and COFF hashes.
The local kit was rebuilt via package-stage6-release from the exact base
using the authenticated previous async-v1 SDK seed (SHA-256
895f03e776a1040fd5ffba8e7dfc6ae4683ebc7ab3c483b57cb67e123afab95a).
The resulting Linux diagnostics bindings matched byte for byte.

## Why this works

live_intervals counts every IR_CALL. run_regalloc reserves the complete
Win64 argument set RCX/RDX/R8/R9 in non-leaves. Its integer pool is
R10/R11/RBX/RSI/RDI/R12–R15. Spills are RBP-relative. Thus sequential
copies into an argument register cannot destroy another source, and
copies out cannot clobber another incoming parameter. This depends on
the pinned allocator. Leaf functions can allocate R8/R9 and must keep
staging. Reuse the existing integer move path for at most four arguments.
The integer eligibility excludes FP and vector arguments. Indirect and
service calls retain the original call path. No changes to frame layout,
shadow space, saves, evaluation order, trap sites or ownership passes.

|Scalar compiler|Win64 object|Single non-COMDAT .text|Above 393216 in text alone|
|---|---:|---:|---:|
|Original|576245|571548|178332|
|Candidate emitting original source|404721|400021|6805|
|Candidate emitting own source|404817|400119|6903|

GNU objdump on identical input shows 66907 → 46253 mov instructions,
44608 → 17068 RBP-relative references, unchanged 9998 calls and 3416 jo.
The remaining frame layout reserves XMM slots even in scalar-only functions
and starts spills at 240 bytes with a 16-byte stride. A future proof would
need to audit every spill offset, scratch XMM save, alignment, debug frame
and shadow area before considering a narrower layout. The final PE needs
room for runtime and headers too. No PE size or Windows execution was measured.

## Checks and limitations

* Linux self object 380112 → 380192 bytes, linked 391728 → 391728.
  Candidate last two Linux objects and executables identical. Re-emission
  of unchanged compiler source to ELF was byte identical to the original.
* Leaf, mixed FP, and five-argument COFF fallback controls matched exactly.
  For each compiler the Linux GCC ms_abi bridge exercises only the pinned
  fixture text, resolving its two abort calls. 6561 permutations with
  repetition, two signed extremes and four checked overflow exits passed.
  This does not exercise a Windows loader, unwind data or foreign runtime.
* Scalar role proof and ELF object match, Windows fails with status 2
  without output. The separately installed **unchanged** Linux kit passed
  verify.py and socket-v2/installed.py (9 and 17 replay cases, including
  17 token drops and closes and 13 terminal cleanups). No candidate
  installation or socket compiler modification.
* Win64 RMI identity, callback ABI, protected authenticated staging, native
  fixed point and consuming admission cleanup are still independent gates.
