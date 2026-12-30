# Independent local enum matches

This opt-in mode tests the [documented local match profile](https://github.com/Yuuzulight/Runelle/blob/46ebbc6c02c5b6a7a481bba95025a717b2fddb83/compiler/experimental/typed-slots/LOCAL_MATCH.md)
at revision `46ebbc6c02c5b6a7a481bba95025a717b2fddb83`, tree
`88c70b705a23ed791950a78eac57ec0b998ed277`. The only artifact targets
are Linux x64 objects and direct Wasm in Node V8. Both use the
[existing harness](README.md) in plain and optimized modes.

From the repository root on a trusted Linux x64 host with Node 24, Git,
tar, cc and GNU binutils, fetch the commit once if it is absent.

```sh
git fetch --no-tags --depth=1 origin 46ebbc6c02c5b6a7a481bba95025a717b2fddb83
d=compiler/experimental/scalar-conformance/structured
node "$d/run.js" --local-match
node "$d/run.js" --local-match --extended
```

| Check | Quick | Extended |
| --- | ---: | ---: |
| Interpreter CLI and API sources | 14 | 56 |
| Admitted by the compiler | 11 | 44 |
| Interpreter-only sources | 3 | 12 |
| Compiler refusals with empty stdout | 12 | 48 |
| Builds per target | 22 | 88 |
| Budgets per build | 255 | 10,001 |
| Result and remaining-fuel comparisons per target | 5,610 | 880,088 |

## Source model

[matches.js](matches.js) uses the four #343 seeds and no compiler fixtures.
Costs are expression entries through the first fault or return. A match
charges before its subject. Each visited conditional charges before its
guard. The chosen constructor charges before computing its payload once,
even when unused. Tag selection and binding cost zero. Each payload read
costs one. Only the selected arm runs.

* The billing example declares Empty, Flag, Fee and Credit. The constructor
  leaves and arms each have a different order. Five keys select all tags
  and both Bool paths. The Fee arm reads its computed payload twice.
* A meter can fault in a guard, during an unused payload call, or inside
  the selected arm. Expected stops are Division at visit 6, Overflow at
  visit 11 and Division at visit 12 respectively.
* A nested match in a helper uses both its original parameters and an
  enclosing arm's binding. Its two subjects cost nine each, the call
  and arguments cost three, and the selected inner arm costs five.
* A balance fold switches from deposits to spending at a seed-dependent
  index. The earlier steps cost twelve visits each, the later steps ten.
  The predicted balance uses the triangular sum and a fixed debit.
* A claim computes a payload with 9,988 identity steps. The selected arm
  divides by zero at visit 10,000. Budget 9,999 must yield Limit. The
  unused arm would overflow.

The profile requires a conditional subject with one constructor leaf for
each tag and scalar function boundaries. Three legal interpreter examples
use a direct constructor, repeated leaves of one tag, or a helper taking
an enum. Both source commands must emit exactly the diagnostic
`Unsupported local match profile` and no artifact, with and without
optimization. These limits belong to this draft profile alone.

The quick grid includes every in-range neighbor of each completion or
fault. Extended runs all budgets from 0 through 10,000 inclusive on both
artifact targets. It also checks every command output against the matching
compiler API. The typed evaluator is sampled separately. The public CLI
supplies only the default-budget result.
