# Initial grammar overlap

These are source-derived expectations pinned to bootstrap a5b6b1c and PR 37 09ab49c2. Keep this directory outside the earlier bootstrap case lists. Paths in matrix.json are relative to this directory. All inputs are empty. Each system file has a classic counterpart with the same basename except under native.

| Priority and files | Bootstrap today | PR 37 pure system and classic | Next distinction |
| --- | --- | --- | --- |
| P0 native/value, byte | main returns 42 or writes byte 42 | Missing root return | Keep value and byte separate |
| P0 native/missing, trailing | Reject | Reject | Require one final return |
| P0 pure/*/value | Reject | 42 | Root return and program header |
| P0 native/typed | Reject | Missing root return | Isolate typed arguments from root syntax |
| P0 pure/*/typed, swapped, nested | Reject | 42, -42, 42 | Parameter slots, argument order, nested call frames |
| P0 reject/*/arity, type, duplicate, scope, result, root | Reject | Reject | Check after valid typed calls work |
| P1 pure/*/choose | Reject | 42 | Bool condition and value-producing if |
| P1 extension/*/local, before | Reject | Reject | Proposed local binding and invalid self-reference |
| P1 pure/*/point, changed | Reject | 42, 40 | Named field, constructor, typed record argument |
| P1 reject/*/field, constructor | Reject | Reject | Unknown field and wrong field type |

## Reading the manifest

Output is exact stdout hex. Bootstrap reject means compiler exit 2. Discard any partial blob and never package it. For bootstrap successes the compiler exits 0 and stdout contains code. The manifest describes the packaged program only. PR 37 reject means CLI invoke/run exit 1 with no result on stdout. Diagnostics are unconstrained. For successful invocation the CLI prints decimal text and LF with exit 0. For example 34320a is 42 followed by LF. A native return of 42 has empty stdout and exit 42, while write(42) emits 2a and returns 0.

targetValue is a semantic result for future overlap only. It makes no promise about process encoding of negative values. A current bootstrap rejection on a header or declaration does not establish deeper type checking. Pair each rejection with a successful neighbor as features land.

## Source evidence

* bootstrap/compiler.runelle scan, expr, body, decl and main require system, lowercase zero-argument arts returning Int, and a main lookup. Numbers and calls are expressions. Arguments to builtins are distinct from user parameters. Comparisons yield integers. Statement if requires else, and while and expression statements can precede a final return.
* PR 37 SYSTEM.md and runelle/pure.js parseUnit support program/fn/struct and system/art/form, typed parameters, direct expression returns and a final root expression after return. Comparisons yield Bool. Neither pure spelling permits local declarations. The job aliases bind and let motivate the extension probes only. The proposed local case should yield 42 and before should remain invalid.
* pure/system/point.runelle reproduces the standalone invoke snippet reported verified by the coordinator. PR 37 system.test.js instead gives 41 for the module example using Kind.Point and 42 for earliest using Span. The classic translation and mutation are independent predictions. No fixtures were executed here.