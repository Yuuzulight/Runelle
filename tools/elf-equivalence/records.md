# Record qualification on the reviewed Linux ELF baseline

The base is #257 310dfa227d661d184d945508ba2c2439a815be53, including
#253 5d762ff0fa2ec0f54fb8bcccf6ccc817e5f9c537. Only the record and
collection delta after 292c81d through #226
8ff7960c2208a6ad9decea50c42ee2dd6bd4f0a3 is ported. This excludes
earlier statistics benchmarking and callback ownership optimizations.
The original shared Windows fixture tests remain in place.

## Verifier contract

Both branches export linked with four arguments. Their report arguments
are incompatible. #226 expected nm -S and objdump -h, while #253 expects
readelf -W -S -s and objdump -h -t. Passing either pair to the other
parser fails before execution. The 480-byte ELF object contract agrees.
The test now shares the exact baseline validator with the statistics
builder. It still checks every header, section, symbol, string and code
byte against independently assembled source-tree instructions, and
requires no reference relocations. The unchanged #253 linked verifier
requires the unique global execute function, executable section, size,
address, file offset and every instruction byte to agree before launch.
There is no alternate report fallback.

The explicit local comparison also runs the old nm test on the same
images. The 110 comparisons cover 44 earlier Forms, 35 scalar, one pinned
statistics and all 30 runtime record programs. In-memory report and byte
mutations never run. The frozen-object test checks three ordered SHA-256
digests from #226, with each complete ELF preceded by its u32 LE length.

## Five source differences

The #253 and #257 statistics inventories are identical. Comparing their
source pins to a direct #226 file overlay gives these five differences.
The digest prefixes below are ordered as #257, #226, reconciled.

| File under compiler/experimental | SHA-256 prefixes | Reason and resolution |
| --- | --- | --- |
| form-ir.js | 948a25c9474f / 85ae89cf7324 / 85ae89cf7324 | Checked pair declarations, input profiles, any and bounded repeat verification. The record IR carries over unchanged. |
| form-wide-layout.js | 17700dffcb3a / b9b83b690487 / fdc964a203e2 | Record field displacements, 8/16-byte strides, callbacks and input slots. Retain the baseline text layout without DirectTextSlots1. |
| form-native.js | 123bf4e09838 / 08eb0605ecd0 / e68478fb2254 | Pair lane loads, immutable builders, runtime repeat and fold/all loops. Retain ordinary statistics calls and copies, excluding the separate borrowed/forwarded generation paths. |
| form-reference.js | c7236de8229b / aea62d88aead / e9de4d9185c4 | Independent source assembly for those widths and loops. Keep the baseline statistics traversal without alternate ownership modes. |
| form-object-check.js | 119af5bedd0b / 9d27ef981485 / 119af5bedd0b | The older nm contract predates the two-report agreement gate. Preserve #253 byte for byte. |

The versioned statistics-records-source-v1 inventory changes two shared
source hashes and two Linux hashes. The staging test verifies all files,
then restores only those four historical pins in memory and requires
the entire original manifest hash. Existing prefixes are never updated.
The record transport and harness stay checkout-only. The 29-file source
and 31-file prelinked Linux statistics prefixes retain the installed path
sets. The complete 15,376-byte Linux image must still hash to
c1939e10fabfa5881a97bed67b14f0036802dfe73ecc842ec6826cee3e3071a1.

## Local replay

Use Bash from the checkout root on Linux x64 with Node 24 and GNU
binutils 2.44. These are independent commands.

    node tools/elf-equivalence/local.js
    node --test compiler/experimental/form-{record-objects,object-check}.test.js tools/statistics/stage.test.js
    node --test --test-name-pattern='PairInput|NestedMap1|PairMap1|PairAny1|PairFilter1|owned Bytes input' compiler/experimental/form-{native,pair-derived,pair-variable,pair-input,span-input,nested-map,pair-map,pair-any,pair-filter}.test.js

Follow [the statistics staging commands](../statistics/README.md) in
fresh directories and [the ordinary Bytes example](../../compiler/experimental/FORM_PAIR_VARIABLE.md).
The CLI consumes the logical payload. Private validation runs in the
experimental test host. No public record input, callbacks from data,
or Windows native execution is qualified here.
