# Structured scalar source conformance

For the independent nominal projection checks on a newer compiler, see
[Local forms](LOCAL_FORMS.md). The default below still selects #258.

This opt-in extension uses the [#343 seeds](../generate.js) and the
public [#258 compiler tree](https://github.com/Yuuzulight/Runelle/tree/6c8eb68b6201675baff4484d97560250d8d52465).
Only the latter supplies the interpreter, source commands, evaluator,
optimizer and emitters. No compiler files are overlaid on this checkout.

## Run

Use a trusted Linux x64 checkout with Node 24, Git, tar, GNU binutils and
cc in their standard locations. From the root, fetch the exact draft once
if its object is absent. The tests themselves work offline.

```sh
git fetch --no-tags --depth=1 origin refs/pull/258/head
d=compiler/experimental/scalar-conformance/structured
node "$d/run.js"
node "$d/run.js" --extended
```

The runner requires commit `6c8eb68b6201675baff4484d97560250d8d52465`
and tree `11dd503b8de7f60f47b9c4fc70b23271df137ea7`. It exports a temporary
copy from the local object database and verifies each file against its Git
blob before loading the compiler. A newer ref cannot silently substitute.
No source, tool path, binary, seed or custom budget argument is accepted.

| Check | Default | Extended |
| --- | ---: | ---: |
| Seeds from #343 | First | All four |
| Distinct valid sources through CLI and interpreter API | 12 | 48 |
| Accepted by both compilers | 10 | 40 |
| Interpreter-only profiles | 2 | 8 |
| Plain and optimized builds per target | 20 | 80 |
| Budgets per build | 255 | 10,001 |
| Result and remaining-fuel comparisons per target | 5,100 | 800,080 |

## Coverage and expected outcomes

The [historical cases](https://github.com/Yuuzulight/Runelle/blob/6c8eb68b6201675baff4484d97560250d8d52465/compiler/experimental/typed-wasm/pair-cases.js)
include simple siblings, a nested fold and fixed tail budgets. Here the
generators vary the work *inside* a selected path. The expectations are
calculated directly from the examples, without consulting any Runelle IR.

* An invoice passes checked units, rate and eligibility into a helper.
  A skipped line avoids the tier calculation. A second rate overflows at
  multiplication. The themed declaration uses `art` and `geis` and the
  call uses `invoke`. Preconditions are declarations with no evaluation
  charge in this profile. No runtime contract enforcement is claimed.
* A settlement skips a selected cycle. Each other cycle starts a fresh
  inner loop, debits once and adds a triangular sum of indices.
* Two strict repeat arguments compute eligibility and a running total.
  A false predicate shortens later steps but cannot suppress the second
  argument. Both true and false results are checked.
* A later call faults on division. In separate cases, a negative count
  preserves remaining fuel, or a failing seed takes precedence over it.
* Credit followed by an identity fold needs exactly 10,000 visits or
  10,001. The two repeat nodes, two counts and single seed cost five.
  A credit step costs seven before the pivot and five afterwards.

Given C visits through the first fault or return, fuel below C yields
Limit with zero left. Otherwise the model predicts the outcome and
fuel minus C. This follows from deterministic, ordered pure evaluation
with a charge on expression entry and no implicit per-iteration fee.
The default covers 0–250, 5,000 and 9,998–10,000, including every
in-domain neighbor of the modeled boundaries. Extended covers every
integer budget from 0 through 10,000 on Linux and Wasm. The typed
evaluator independently checks a smaller set including each boundary.
The CLI checks only the ordinary 10,000-unit outcome.

## Targets and limits

The experiment selects the documented
[Linux](https://github.com/Yuuzulight/Runelle/blob/6c8eb68b6201675baff4484d97560250d8d52465/compiler/experimental/typed-slots/LINUX_PAIRS.md)
and [direct Wasm](https://github.com/Yuuzulight/Runelle/blob/6c8eb68b6201675baff4484d97560250d8d52465/compiler/experimental/typed-wasm/TWO_REPEATS.md)
`--two-repeats` profiles, with and without `--optimize`. Default mode
compares both source CLIs to the APIs on the first accepted source.
Extended does this on every accepted source. Both modes check every
unsupported source via the actual compiler commands with empty stdout.

Two valid interpreter cases deliberately exceed the pinned profiles.
A third repeat site in a dead arm is refused even with optimization.
An ordinary `rune` constant yields UnsupportedConstants. The experiment
makes no claims about other flags, targets, engines or language subsets.

An ordered digest pins source, model expectations, ELF and Wasm before
execution. Node V8 must see no imports and only execute and observe.
For Linux, the independent GNU assembler path and byte-level ELF checker
from #258 verify instructions, symbol layout and absence of relocations.
The two stripped links must match. The named function in the actual
probe must match the assembled text before launch. The only native caller
is a fixed local C observer. This trusts the repository, host toolchain
and private build directory. No untrusted executable loader is provided.
