# PairInput3 • private Linux x64 runtime rows

The driver fixes a trusted source before reading any data. The new profile
uses the same closed declarations as PairInput2, including the companion
Int collection declaration. The descriptor D encodes the nominal record,
its two ordered Int or Bool fields and both capacity-eight collections
as canonical ASCII JSON. The entire descriptor must fit in 188 bytes,
including at maximum count. The driver compares bytes to its own D.
Received data cannot select declarations, callbacks or code.

The existing owned 264-byte frame contains outer version 1, payload length
(both u32 little endian), then 256 bytes with zero tail. The payload is

| Byte range | Meaning |
| --- | --- |
| 0 through 3 | version 3, size of D, capacity 8, live count n from 0 through 8 |
| 4 through 4 + 8n exclusive | exactly n rows of two little-endian signed 32-bit words, Bool restricted to 0 or 1 |
| 4 + 8n to end | exact D, with no terminator |

The C host and JS codec separately validate the header, exact length
4 + 8n + size of D, identity, live fields and zero padding before entry.
PairInput1 and PairInput2 keep their original two-slot encodings.

## Execution and limits

The source uses existing Bytes operations to construct ordinary records.
One static repeat site reads byte 3, starts empty and pushes onto the
previous collection. In the example, row i starts at 4 + 8i and the
highest byte read for nonempty input is 4 + 8n - 1. Every source byte
access retains its ordinary bounds check. The type checker does not prove
arbitrary source decoders implement a given schema. Only fixed synthetic
programs run here.

Repeat carries 80 bytes by value through a direct callback. Fold and all
use a separate runtime loop with an index in bytes 4 through 7 of a
private receiver copy. The length and capacity checks precede each
eight-byte load at 8 + 8i, ending at byte 71 at most. Saving the fold
accumulator shifts the base by 16 bytes. The callee receives a copied
record and scalar arguments. No address escapes. Empty folds still
evaluate the seed. All starts true and exits on the first false result
after eager construction. Push retains its checked storage charge and
fixed slot dispatch. Visit limits and fault order are unchanged.

V3 supports scalar results with fold or all on these record collections.
Map stays in earlier profiles. This introduces no public transport, CLI
validation, default compiler support or external program runner.

## Reproduce from the repository root

    p=compiler/experimental
    node cli.js check "$p/variable-input.runelle"
    node -e "const {programs:[s],fields}=require('./compiler/experimental/form-pair-variable-cases')[0]; const f=Buffer.from(require('./compiler/experimental/form-pair-input').variable(s).pack(...fields[8])); require('fs').writeFileSync('rows.bin',f.subarray(8,8+f.readUInt32LE(4)),{flag:'wx'})"
    node cli.js run "$p/variable-input.runelle" rows.bin
    node --test --test-name-pattern=PairInput3 "$p/form-native.test.js" "$p/form-pair-variable.test.js"

The ordinary CLI receives just the logical Bytes payload and returns 40.
The experimental native test independently rebuilds the descriptor and
Boolean mask from parser declarations, compares direct emission to GNU
assembly from the source tree, validates the ELF object and linked symbol
and probes the private ABI. Nine programs over five declarations cover
all four field-kind orders, renaming, aliases and every runtime count.
123 program/frame pairs give 861 hosted comparisons and 21,366 Linux x64
native comparisons including Limit, Bounds, Capacity, Overflow and Division.
Controls mutate all 264 empty-frame byte positions per declaration, every
wrong payload length through 257 per count, live Boolean lanes, input
ownership, count expressions, layouts and call sites.
