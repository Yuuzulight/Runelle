# Four repeat sites on Windows and Intel macOS

Based on 459422cdc2aa5ef0560c59c4993375fb621f6ce8. The new flag selects
the existing checked four-site planner and the prior target-specific
wide ABI. All earlier flags keep their bounds. See FOUR_SITES.md for
the source example and limits, WIN64_WIDE.md and MAC_WIDE.md for the
frame layouts. The optional flag --optimize goes last.

From the repository root in a binary-safe shell with Node 24:

    d=compiler/experimental/typed-slots
    node "$d/win64-source.js" windows-x64 --four-sites < four.runelle > four.obj
    node "$d/darwin-source.js" darwin-x64 --four-sites < four.runelle > four.o

These commands only emit objects. The following offline checks accept
no program or executable inputs. The first uses Linux GNU binutils.

    node "$d/win64-proof.js" --four-sites
    node "$d/win64-abi.js" --four-sites --check-only
    node "$d/mac-wide-proof.js" darwin-x64 --four-sites --check-only

The Win64 pins are ordered tuples of name, object hash, frame starts,
packed output hash and source hash from the independent GNU assembly
and PE model. Intel instruction bytes match the GNU-checked Linux
text for all 28 builds. Both probes require the source, object and
reference observations to match before execution. Unoptimized and
optimized fixtures include four simultaneously active loops, sequential
sites, 16 arguments, first faults and exact fuel exhaustion. A fifth
site fails even in dead code or unused helpers before optimization.

For native execution use the matching target only. With an x64 MSVC
developer command prompt and Windows SDK:

    node compiler/experimental/typed-slots/win64-abi.js --four-sites

On Intel macOS with the Apple command-line tools:

    node compiler/experimental/typed-slots/mac-wide-proof.js darwin-x64 --four-sites

Each native gate compares 28 builds at 160 budgets, verifies repeat
link identity and checks stack and register preservation. Windows tests
seven controlled virtual-unwind contexts per frame. Intel requires
ad-hoc signed images and direct hardware execution. This profile has
no ARM64 entry point, asynchronous unwind test or cross-SDK byte claim.
