# Strict runtime expectations

Keep the 17 cases in cases.json as the historical baseline. For runtime fcbd53af require **exact status 2** for both high and low in place of the baseline nonzero predicate. Each must still emit only hex 41.

Append the four strict.json cases using the same hex format. All four must compile successfully.

* eof requires two consecutive reads from empty input to equal exactly -1.
* negative and large reject -1 and 256 as bytes with status 2.
* subtract reaches -2147483648 exactly before subtracting one more. This last subtraction must abort with status 3 even though its result is unused.

For each abort only hex 41 may appear. The trailing write of B must never run.

## Separate failed read

Compile failed-read.runelle normally. For the generated program alone, capture stdout through a write-only handle and duplicate that handle as stdin. Require exactly hex 41 and runtime status 3. Empty input and a broken input pipe represent EOF and cannot exercise this failure.

The combined set has 21 manifest cases (11 normal completions, 7 runtime faults and 3 compilation failures) plus one harness-only runtime fault.