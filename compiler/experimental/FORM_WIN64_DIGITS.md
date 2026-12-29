# Filtering and mapping a runtime block on Windows x64

[The sample](form-win64-digits.runelle) keeps the original statistics
declarations and callbacks. Its entry reads one block, filters with digit,
maps with value and returns the resulting size. The Windows native probe
observes the retained ASCII codes and converted values separately.

From a trusted checkout with Node 22 or later, use a fresh input filename.

    node cli.js check-modules compiler/experimental/form-win64-digits.runelle stdlib/ascii.runelle stdlib/bounds.runelle
    node -e "require('fs').writeFileSync('digits.bin',Buffer.from([0,47,48,57,58,255,51]),{flag:'wx'})"
    node cli.js run-modules compiler/experimental/form-win64-digits.runelle --input digits.bin stdlib/ascii.runelle stdlib/bounds.runelle
    node --test --test-reporter=tap compiler/experimental/form-win64.test.js

The interpreter prints OK and 3. Codes 48, 57 and 51 map to 0, 9 and 3
in that order. The last command needs [MSVC and the SDK](FORM_WIN64.md)
for the native test. The equivalent Linux x64 test uses GNU tools.

    node --test --test-reporter=tap --test-name-pattern="Windows runtime filter" compiler/experimental/form-native.test.js

## Narrow lowering

compileDigitMap accepts only the verified ModuleInput1 shape with
start zero, length(input()) iterations, an empty seed and the exact
readNext, digit and value bodies. Both linked calls through ascii.isDigit
and bounds.inRange are checked, including the short lower-bound arm.
All input lengths and contents use the same leaf. No collection aliases
escape. The reader's raw bytes can stay in the owned immutable frame.

The input format and failure sentinel follow [the reader](FORM_WIN64_BLOCK.md).
The trusted caller reserves 544 bytes aligned to 16. It supplies fuel
in ECX and a 264-byte input copy at offset 64 in RDX. R8 points to
Values at offset 352. R9 points to filtered Samples at offset 448.
The output slots each occupy 80 bytes. The caller checks guards,
preserved registers, the entire input copy and stack restoration.
Each native record contains RAX followed by both complete slots,
including unused lanes and padding, even on failure.

The prefix takes 10 visits. Each read costs 13 more. With position
equal to the iteration index, the read is in bounds and increment
cannot overflow. A valid frame longer than 16 therefore reaches
Capacity at visit 231 before filtering. Less fuel returns Limit.
The filter costs 12 visits for bytes below 48 and 14 otherwise.
At most one code is appended per byte. After the last filter the map
costs four visits per retained code. Each lies in [48,57], so subtracting
48 cannot overflow. Copy charges are at most 136 + 16 + 16.
For 16 digits, filtering ends at visit 442, the first mapped value is
published at 446 and the last at 506.

## Qualification scope

The [#204 job](https://github.com/Yuuzulight/Runelle/actions/runs/52535991951/job/162541316744)
tested `65160c1fd7123da1607b63fb85ee29d2e8e43b63`, tree
`d67d46aaf48e19fe5ed524d9ece20324e7dce965`. Its documentation-only
head `c52467a615b3b676a7ea5a1741dba1fd8fdeaef4`, tree
`6c30f5905a7641e40c88cca406a0a76a1bc8f61f`, is the base here.
The prior 125 object fixtures retain their ordered hashes.

The Linux native reference covered 13,260 records across 26 inputs.
The default compiler and installed CLI are unchanged. This private
Windows slice still excludes combine, multi-block aggregation, general
callbacks and text formatting. The full statistics example handles
more than one block and remains outside this Windows qualification.

The [Windows x64 job](https://github.com/Yuuzulight/Runelle/actions/runs/52537031197/job/162544824763)
tested `6520993fb52bb273724f3153ede9bb4a01ed6f93`, tree
`78715a6bd4bbf4b341347fd2e7be8dd290209f0c`. All 31 tests passed
with zero skips. Independent ML64, COFF and linked PE checks preceded
each fixed native probe. Budgets 0 through 507, 9999 and 10000 with
both clean and dirty upper RCX bits gave 26,520 records and 5,100
malformed frame refusals. The Windows CLI returned OK and 3.
