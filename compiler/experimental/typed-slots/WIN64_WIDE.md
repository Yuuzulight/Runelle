# Opt-in Win64 wide helper calls and two repeat sites

Based on c4d0ff53d43afee2fba765b4f3d9f64916ed0247. The source profile
matches WIDE_PAIRS.md. Only the explicit --wide-pairs mode accepts
up to 16 parameters and two static repeat sites. Existing --two-repeats
keeps the original 8-parameter limit and 224-byte frame allocation.

From the repository root, using the example-wide.runelle from WIDE_PAIRS.md:

    d=compiler/experimental/typed-slots
    node "$d/win64-source.js" windows-x64 --wide-pairs < example-wide.runelle > wide.obj
    node "$d/win64-source.js" windows-x64 --wide-pairs --optimize < example-wide.runelle > wide-opt.obj

Use cmd.exe or a binary-safe shell for redirection. These build COFF only.
The entry remains rnslots(uint32_t fuel) returning the packed result,
spent fuel and fault. Earlier private helpers share the existing register
convention and read immutable arguments from the caller's stack.

After the return address and saved rbp, 288 bytes keep rsp aligned to 16.
Offsets 0..31 are home space. Private outgoing dwords occupy 8-byte slots
at rsp+32 through rsp+152. Locals use rbp-128 through rbp-4. Reads from
the previous frame use rbp+48 through rbp+168. Offsets above 127 use
disp32. No dynamic pushes occur in the body. Eight active frames reach
at most 2,424 bytes below entry rsp. UWOP_ALLOC_LARGE records 36 units
of eight bytes, plus UWOP_PUSH_NONVOL for rbp.

## Fixed proof commands

Linux x64, GNU binutils 2.44 and Node 24:

    node "$d/win64-proof.js" --wide-pairs
    node "$d/win64-wide-refusals.js"
    node "$d/win64-abi.js" --wide-pairs --check-only
    node "$d/win64-native.js" --check-only
    node "$d/win64-abi.js" --check-only

The first command uses an independent SSA-to-GNU assembly oracle, checks
a repeat cross-link, mutates PE data only, and models instructions for
160 budgets per build against original and selected IR. Its ordered
object hashes, frame starts and packed output hashes supply the data in
win64-wide-pins.json. No PE runs in these offline checks.

Windows x64 Developer Command Prompt with MSVC, ml64 and the Windows SDK:

    node compiler/experimental/typed-slots/win64-wide-refusals.js
    node compiler/experimental/typed-slots/win64-abi.js --wide-pairs

The closed probe requires pinned CLI output and checks actual linked
text and function tables before executing a byte-identical second link.
It checks 8 nonvolatile GPRs, XMM6..15, entry call alignment, rsp recovery,
and packed output for 48 builds at 160 budgets. RtlLookupFunctionEntry
and RtlVirtualUnwind use synthetic contexts at seven PCs per frame.
This cannot establish live exception dispatch, asynchronous unwinding,
or arbitrary foreign caller interoperability. No executable input is accepted.
