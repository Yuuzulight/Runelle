# Static C compatibility review v1

**Decision.** Keep these probes opt-in. The evidence covers four fixed C
symbols in trusted synthetic fixtures. The CLI interprets Runelle. It
cannot grant a binding, load a library, choose a symbol or start a child.

## Dependency order for a combined review

[review-v1.json](review-v1.json) pins the base, heads, Git trees, fixture
subtrees, manifest hashes and hosted push run IDs. Each delta is the range
`after..head` in array order. Start with the four prerequisite commits
from main through #230. Skip a prefix only after checking its exact tree.
For a staged tree, compare the fixture subtree independently of the root.
Do not layer the cumulative snapshots or apply just the tip commit.
#235 changes the original runner. #284 factors out driver.js and updates
manifest.js and qualify.js. Later deltas add files and extend the README.
Six branch-specific workflows sit outside the fixture directory. Review
these separately and leave them dormant. No combined branch was changed.

| Delta | Evidence and boundary |
| --- | --- |
| #230 → #235 | Linux x64 native div and not, 114 literal and 187 composed records. Windows scalar COFF/PE inspection only. The module graph remains interpreter-only. |
| #284 | Linux x64 native checked offset. Fourteen expressions at eight fuel cuts give 70 limits, 24 successes and 18 overflows. |
| #291 | Native Win64 offset. Positive exits 0 and the changed expectation at row 86 exits 86. |
| #297 | Intel and arm64 Darwin offset cross-links only. Both 0 and 86 are predictions. |
| #304 | Twelve fixed Parts requests at fuel 10,000. Linux returns eight bytes per call. Native Win64 combines two separately granted pure launches per row. No atomic host snapshot on that path. |
| #310 | One native Win64 call and launch per row. The 32-bit exit carries a checked index into 11 records for 12 approved rows. |
| #318 | Runtime signed integer inputs. Linux native ELF returns eight bytes. Windows runs an import-free Wasm adapter returning i64. This does not establish a native Win64 transfer. |
| #325 | Native Linux and Win64. One owned child per request, one call after valid input, eight bytes over stdout. Both matched 79 distinct successes, four Division faults and one Overflow, plus a separate signed example. |

The ordered history differs from the data dependencies. #310 and #318
both pin #304. #325 pins #318 and reuses #304's leaf. The #310 dictionary
is unnecessary for the pipe. Even the divisor 1 alone spans 2^32 successful
records. Two additional faults preclude a lossless independent exit code.

## Independent ABI checks and limits

* Scalar div passes i32 pairs in EDI/ESI or ECX/EDX. RAX contains u32
  status below i32 value. Boolean not uses DIL or CL and canonical AL.
  The scalar image grants cover exact ordered source and fuel batches,
  including both typed branches. Only the selected branch executes.
* OffsetInput is three copied i32s, size 12, alignment 4. SysV and Intel
  Darwin use RDI/ESI, arm64 uses X0/W1. Win64 RCX addresses a private
  aligned copy. The result has status low and value high in RAX or X0.
  Fewer than five visits suppress the call. Multiply must be checked
  before add, even when the sum would fit. No address enters Runelle.
* DivParts takes i32 and sign-extended i16, in EDI/ESI or ECX/EDX.
  RAX carries **value first**, unlike scalar div. Little-endian offsets
  0, 4 and 6 hold i32 quotient, i16 remainder and u16 status. Size 8,
  alignment 4, no padding. Status 1 Overflow or 2 Division requires zero
  fields. No other fault is accepted. A fresh immutable Parts reaches
  total only after exact comparison. There is no low-fuel substitution.
* Runtime authority covers the exact template instantiated with one
  canonical signed i32/i16 pair and the measured target image. Grants
  are private and single-use, including failed attempts. Manifest bytes
  alone confer nothing. The six-byte input must end before a call.
  Output requires eight bytes, both stream ends, empty stderr and clean
  close. Bad framing, transport failure, cancellation or timeout yields
  no value. Transport exit 1 differs from an arithmetic fault in the frame.
* The #325 PE caller alone imports GetStdHandle, ReadFile, GetLastError
  and WriteFile from Kernel32. No general I/O, host handles, callbacks,
  user pointers, command selection or dynamic lookup reach the language.
  The checkout, private directory, local tools, OS and JS host are trusted,
  including between measurement and launch. No sandbox claim follows.

## Recheck from repository root

Use a checkout with Git history through the base. The first check reads
historical blobs without executing them. The second compares actual CLI
results and an independently calculated digest, and uses GNU as on Linux.
The native probes require the exact reviewed tools listed in README.md.

```sh
d=compiler/experimental/static-c
node "$d/review-check.js"
node "$d/review-replay.js"
node --test "$d"/{manifest-check,offset-check,win-offset-check,darwin-check,pair-check,single-check,runtime-check,child-check}.js
# Qualified Linux x64 only
node --test "$d"/{qualify,offset-native,pair-linux}.js
node "$d/runtime-linux.js" --probe
# Qualified Linux x64 or Win64
node "$d/child-probe.js" --controls
node "$d/child-probe.js" --probe
```

## Separate Intel macOS delta after #325

The [measurement](https://github.com/Yuuzulight/Runelle/actions/runs/52679917103)
used macos-15-intel and Xcode 16.4. It did not launch the fixture. The
signed x86_64 Mach-O SHA-256 is
`17fdf614fb5d31312356fc4a6db775e26356ff786f46799da4417ee1c3f1e57c`.
Only the private caller imports libSystem read and write. The three
relocations are GOT at 34, direct BRANCH at 70 and GOT at 94. The entry
uses a private 16-byte frame after saving RBP. A seven-byte read bound
detects extra input. Only six bytes at EOF permit the call. The signed
divisor is extended into ESI. The entire RAX is saved before writing.

The Intel driver independently checks the tools, object pins, relocation
symbols, resolved instructions, two chained binds, signed image digest
and equality with an assembly reference link. Each grant is a private
closure created after verification for one template instance. The image
is measured again at consumption. Commands on this specific host are

```sh
node "$d/review-intel.js" --run --controls
node "$d/review-intel.js" --run --case -7654321 1337
node "$d/review-intel.js" --run --probe
```

This separate delta carries no qualification for an Apple Silicon child,
the #297 offset images, the system library implementation or other SDKs.
