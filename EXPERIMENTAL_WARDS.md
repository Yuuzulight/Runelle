# Experimental pure wards, profile 0.1

This is an explicitly opted-in **experimental interpreter and profiler** profile,
not part of the frozen 1.0 language, the native bootstrap or scalar compiled
and formal-verification subsets. It does not add a general statement grammar.

```text
system wards
art kindle(x:Int)->Int {
  return ward [lt(x,100)] { invoke add(x,1) }
}
return invoke kindle(25)
```

Expected normal result: 26. With an input of 100 the ward fails.

## Grammar and boundaries

- Header must be `system wards`, before ordinary scalar art declarations.
  No classic or library variant. No modules/imports, input Bytes, strings,
  rune/constants, records, enums, collections, traits or generics in this
  profile; these are rejected rather than evaluated in a different profile.
  The scoped profile allows ordinary pure scalar Int/Bool arts, existing
  operations, immutable parameters, conditionals, calls and repeat.
- `ward [condition] { expression }` is an expression in runtime art bodies
  and root returns. The condition is checked as Bool (no conversion). Both
  expressions are statically checked before execution, even if unreachable.
  The result type is the body's scalar type; no implicit return, new binding,
  host capability, ownership acquisition, release, mutation or retry.
- The spelling is contextual: only the exact token prefix `ward [` under the
  opt-in header introduces the expression. A name `ward`, `ward(1)`,
  `invoke ward(1)`, and existing non-opt-in code remain unchanged.
  The bracket delimiter avoids conflating an existing call in an if
  condition with a guarded expression.
- The existing `geis` and `ensures` remain ghost clauses. Ward syntax in
  either is rejected (`WardContext`); constant declarations are outside
  this profile (`WardProfile`). Themed raw `requires` and `authority`
  remain rejected. No proof is assumed, no authorization is supplied.

## Execution

At the ward node, charge exactly one ordinary shared fuel unit. Evaluate the
condition once, with its own normal fuel, depth and checked faults.
If the condition faults (including `Limit`), propagate that first fault.
If false, raise `WardFailed` at the marker's original 1-based source line;
the body is never entered or charged. If true, execute the guarded body
exactly once with the remaining shared fuel. Body faults propagate normally.
No refund, hidden fallback, retry, rollback or skipped charge occurs.
Source length, node depth and shared 10,000 runtime units preserve the
ordinary pure baseline. The profiler reports the same operation and
first-fault order at the ordinary budget and exposes explicit budget cases.

The CLI reports runtime ward failure using existing diagnostics schema 1.0,
exit status 1, and `diagnostic.code = "WardFailed"`. `WardProfile` rejects
excluded profile grammar, `WardContext` rejects a guard in a ghost clause.
These are new diagnostic codes only for new opt-in inputs. Old errors retain
their behavior.

`parseScalar` rejects the entire header with `UnsupportedWard`
including programs with no guard or a guard in unreachable code. The scalar
Rust/Wasm/native emitters, scalar IR lowerer and contract verify/replay share
that gate. The standalone typed IR does not gain an opcode; its old validator
and optimizer remain unchanged. Independent direct/self-hosted native
bootstrap programs do not support this header. The experiment does not
change binary fault encoding, IR schema or protocol. Integrating a new
runtime fault and opcode would require a separately designed versioned
qualification under the migration/ABI policy.

```sh
node cli.js check examples/system/ward.runelle
node cli.js run examples/system/ward.runelle
node cli.js profile examples/system/ward.runelle
node --test ward-profile.test.js
```
