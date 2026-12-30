# Allocated repeat replay on Windows and Intel macOS

Separate opt-in based on 48ad8476d551af7d67c6fd2ff1add863603a1a2e.
See ALLOCATED.md for the checked source profile and loops.runelle example.
Run from the trusted checkout root with Node 24 in a binary-safe shell:

    d=compiler/experimental/typed-slots
    node "$d/win64-source.js" windows-x64 --allocated < loops.runelle > loops.obj
    node "$d/darwin-source.js" darwin-x64 --allocated < loops.runelle > loops.o

Append --optimize for checked folding. These commands emit objects only.
Both select the same 16-site conflict allocator before and after any
optimization. This flag is separate from --wide-pairs and --four-sites.

## Fixed verification

Offline with GNU binutils on Linux:

    node "$d/allocated-check.js"
    node "$d/win64-proof.js" --allocated
    node "$d/win64-abi.js" --allocated --check-only
    node "$d/mac-wide-proof.js" darwin-x64 --allocated --check-only

On a native x64 MSVC developer command prompt with ml64 and Windows SDK:

    node compiler/experimental/typed-slots/win64-abi.js --allocated

On Intel macOS with Apple command-line tools:

    node compiler/experimental/typed-slots/mac-wide-proof.js darwin-x64 --allocated

The independent oracle enumerates every static call path without using
the planner's reachability summaries. Both native probes require all
48 layouts, ordered pins and refusal checks before executing fixed cases.
The 96 generated graphs are data-only. Direct, unused and dead-arm
seventeenth sites must fail before optimization.

The seven-live-loop fixture has eight frames. Win64 counts 304 bytes per
activation including return address, saved rbp, 32 home bytes, 128 private
argument bytes and 128 local bytes. Its maximum is 2,432 bytes including
the entry return address. A live repeat stores accumulator and index in
the caller's first two argument slots. Only the step is called during
their lifetime. Intel uses the existing SysV pushes and consumes 1,264
bytes in the same fixture. The 16-site split has no overlapping loops,
with bounds of 912 and 464 bytes respectively. These bounds exclude the
host probe. Both backends use the allocated site labels.

Win64 COFF pins come from the independent GNU assembly and instruction
model. Intel text was matched to the frozen GNU-verified Linux report.
The 160 budgets per build cover the earlier first-fault, sequential and
nested schedules including 16-argument calls. Windows verifies repeated
MSVC links, packed output, stack and register canaries, and seven
controlled virtual unwind contexts per frame. Intel checks identical
signed links, linked instructions and register canaries. See WIN64_WIDE.md
and MAC_WIDE.md for the unchanged ABIs. No live exception dispatch,
asynchronous unwinding, cross-SDK byte identity or ARM64 qualification.
