# Local nominal projection conformance

This separate mode of the #349 suite targets the documented
[local form profile](https://github.com/Yuuzulight/Runelle/blob/4e16b16fe17c3c83e4660552003ec29c306c5b0f/compiler/experimental/typed-slots/LOCAL_FORMS.md)
at commit `4e16b16fe17c3c83e4660552003ec29c306c5b0f`, tree
`48a0f010875bea7def76297eb22f93d5fc7a5c82`. It uses the verified temporary
snapshot and existing [Linux x64 and direct Wasm checks](README.md).
No other platform, ABI or compiler path is qualified here.

## Replay

Use a trusted checkout with Node 24, Git, tar, GNU binutils and cc on
Linux x64. Fetch the pinned Git object once if absent. Both modes then
work offline, without a checkout of the compiler branch.

```sh
git fetch --no-tags --depth=1 origin 4e16b16fe17c3c83e4660552003ec29c306c5b0f
d=compiler/experimental/scalar-conformance/structured
node "$d/run.js" --local-forms
node "$d/run.js" --local-forms --extended
```

| Observation | Quick | Extended |
| --- | ---: | ---: |
| Valid interpreter programs | 14 | 56 |
| Accepted by both selected profiles | 11 | 44 |
| Interpreter-only programs | 3 | 12 |
| Expected empty-output compiler refusals | 12 | 48 |
| Plain and optimized builds per target | 22 | 88 |
| Budgets per build | 255 | 10,001 |
| Result and remaining-fuel pairs per target | 5,610 | 880,088 |

The four fixed seeds come from #343. Quick uses the first seed, the CLI
interpreter on every source, both compiler APIs and a sample of both
source commands. Extended compares the command bytes for every build
and exercises every integer budget from 0 through 10,000. Both modes
check every expected refusal through both builders with and without
optimization. The earlier two-repeat command and pins are unchanged.

## Observable semantics

[forms.js](forms.js) derives expected values and first-fault costs from
the source templates. It does not import the implementation fixtures.
Projection costs one visit before the receiver. Construction costs one
more before the arguments. Every argument runs exactly once in declaration
order until the first fault, even if its field will be discarded.

* The three Quote projections have identical cost. They select a difference,
  a Boolean comparison and a sum computed through a helper.
* A Route predicate runs once. Only the chosen constructor runs. The
  unused arm divides by zero. The chosen paths have different costs.
* Audit selects the middle Boolean. An earlier discarded field can fail
  before selection. Swapping two later failing fields changes both fault
  and cost. The division helper costs five visits and multiplication three.
* A Reading projection feeds a Summary field on every repeat step. The
  expected sum is triangular. A Ledger computes two independent folds
  and returns the first result after paying for the second.
* Ticket's final discarded field divides by zero on visit 10,000. Its
  projection, constructor, price, flag, fold setup and division cost 13
  visits apart from 9,987 identity steps. Fuel 9,999 must produce Limit
  before Division. The selected price cannot escape on either path.

The profile admits scalar helper signatures and local flat forms only.
The interpreter also accepts the examples with an aggregate parameter,
an aggregate result and a scalar helper with a `geis` precondition.
For those programs the pinned builders must return
`Unsupported local form profile` with no artifact. These are expected
profile limits. The suite adds no language restrictions.
