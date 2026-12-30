# PairInput1 runtime Reading data

Opt-in Linux x64 experiment extending #226 at
5cb64790458e6bd727af6f491778d4ed1c96ed74. This combines the existing
owned Bytes snapshot and the checked PairMap1 operations. There is no
new language input type. The private test host validates the typed wire.
The ordinary source constructs Reading values and uses the same pure
functions in the hosted interpreter and native experiment.

## Reproduce

From the checkout root with Node, cc and GNU binutils on Linux x64:

    node cli.js check compiler/experimental/pair-input.runelle
    node -e "const {pack}=require('./compiler/experimental/form-pair-input');require('node:fs').writeFileSync('readings.bin',pack(12,true,7,true).slice(8,28),{flag:'wx'})"
    node cli.js run compiler/experimental/pair-input.runelle readings.bin
    node --test --test-name-pattern=PairInput1 compiler/experimental/form-pair-input.test.js compiler/experimental/form-native.test.js

The CLI reads the 20-byte payload. Enabled readings score value plus
zero-based index, disabled readings score zero. The example returns 20
after 138 visits and hits Limit at 137. The CLI itself remains a Bytes
entry and does not enforce the experimental transport schema. Use only
synthetic, validated inputs for this fixture. The native test takes no
external source, file or data argument.

## Wire and ownership

The existing 264-byte SysV by-value frame carries u32le version 1, u32le
length 20, then this payload and 236 zero bytes.

| Payload offsets | Required values |
| --- | --- |
| 0–3 | Version 1, nominal tag 0x52, capacity 2, live count 0–2 |
| 4–11, 12–19 | Signed Int32 LE, canonical Bool byte, three zeros |

Unused slots must be entirely zero. The tag binds Reading(value:Int,
enabled:Bool) and the verified schema requires Readings(Reading,8) and
Scores(Int,8). The two-record transport limit is separate from the
existing eight-element working collections. The model copies ordinary
Uint8Array storage before validation, rejects shared or detached input,
and closes over frozen bytes. The C host independently checks headers,
count, padding, unused slots and flags before dispatch. The ABI probe
checks every copied word and a trailing sentinel across the call.

The source uses the signed high byte times 2^24 plus the unsigned low
24 bits, so every intermediate fits Int32, including INT_MIN. Each
byte access retains the original unsigned bounds check. The verified
frame offsets are 36 and 40 relative to the saved stack base. Both the
stack plan and source-tree assembly independently check access and
call layout. The example peaks at 256 bytes below the root frame pointer.
No caller-provided address enters the generated function.

## Checks and limits

Four fixed programs cover scoring, competing Division and Overflow,
invalid collection indexing, and an aliased old receiver after mapping.
Each linked program processes 15 frames in one invocation, returning
to empty at the end. The harness validates the complete generated ELF,
independent assembler bytes and linked symbol before execution. Across
150 budgets per frame, 9,000 records match the model, including 2,234
successes, 6,288 Limit, 295 Overflow, 110 Division and 73 Bounds.
Separate hosted checks compare 540 results and visit thresholds with
the model and a direct arithmetic oracle. Malformed frame, layout,
identity and source-substitution controls stay outside execution.

This initial qualification covered Reading and scalar results. See
[the Span extension](FORM_SPAN_INPUT.md) for the second approved schema. Arbitrary
record schemas, nested input, external callbacks and other platforms
remain outside scope. The ordinary compiler still refuses this source
with UnsupportedCollection. No production or host capability change.
