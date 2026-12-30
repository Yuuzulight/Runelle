# Source-bound runtime pairs

This extension of PairInput1 at 7645df4a82e6533308873425c44a3239c8927b7b
supports two reviewed schemas. The [runtime span example](span-input.runelle)
uses the original declarations and both functions from
[end-offsets](../../examples/iterators/end-offsets.runelle). The original
two spans return true after 191 visits. Changing only the second width
from three to four returns false.

## Select the program first

The private host parses the selected source and derives an ordered
declaration key with the record name, field names and types, collection
names, element identities and capacities. An exact allowlist selects
the codec. The verified wire must have matching declarations. A separate
source walk checks nominal names and field offsets in the stack plan.
Rebinding the full IR to the source protects against exchanging two
same-signature callbacks. The old pack and unpack interface remains
Reading-only.

| Tag | Record | Input collection | Result collection |
| --- | --- | --- | --- |
| 0x52 | Reading(value:Int,enabled:Bool) | Readings | Scores |
| 0x53 | Span(start:Int,width:Int) | Spans | Offsets |

Both working collections have capacity eight. The private snapshot stays
264 bytes with a 20-byte payload. Version, tag, capacity two and live count
occupy one byte each. Two eight-byte slots follow. Int fields are signed
little-endian 32-bit words. The entire Bool word must be zero or one.
Unused slots and the outer suffix are zero. A valid tag confirms the
expected schema. It cannot select a function or program. This is shape
validation, not authentication of the producer.

The host checks all selected programs against one schema before taking
input. Independent C validation checks the payload before every dispatch.
The parser, IR, checked source decoder and native ABI retain their original
roles. Ordinary CLI execution receives only payload bytes and does not
validate this private transport. Native execution is confined to synthetic
fixtures, with the same object, assembly, linked-symbol and by-value ABI
checks as [Reading](FORM_PAIR_INPUT.md).

## Reproduce on Linux x64

From the repository root with Node, cc and GNU binutils, use a fresh
synthetic file.

    node -e "const fs=require('node:fs'),s=fs.readFileSync('compiler/experimental/span-input.runelle','utf8');const {pack}=require('./compiler/experimental/form-pair-input').forSource(s);fs.writeFileSync('spans.bin',pack(0,3,3,3).slice(8,28),{flag:'wx'})"
    node cli.js check compiler/experimental/span-input.runelle
    node cli.js run compiler/experimental/span-input.runelle spans.bin
    node --test --test-name-pattern=PairInput1 compiler/experimental/form-{pair-input,span-input,native}.test.js

Four fixed Span programs each process 18 ordered frames at 155 budgets.
11,160 native comparisons cover 1,609 successes, 8,023 Limit, 512 Overflow,
170 Division and 846 Bounds results. Separate checks cover 648 interpreter
comparisons, signed extrema, eager map before all, invalid second access,
old receiver aliases and same-byte payloads with different nominal tags.
Reading retains 540 interpreter and 9,000 native comparisons.

No arbitrary schemas, input-selected callbacks, nested input, user binaries,
new syntax, public ABI or default compiler changes.
