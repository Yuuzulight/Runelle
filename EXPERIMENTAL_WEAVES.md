# Experimental pure weaves, profile 0.1

This is an explicitly opted-in standalone scalar source experiment. It is a
constrained named composition of previously declared ordinary arts, not
an alternate general function declaration or a scheduling/effect feature.
It is not a stable change to the frozen 1.0 grammar.

```text
system weaves
art kindle(x:Int)->Int { return add(x,1) }
art shape(x:Int)->Int { return mul(x,2) }
weave combination(x:Int)->Int = kindle -> shape;
return invoke combination(20)
```

Expected result: 42. Equivalent classic source:

```text
program
fn kindle(x:Int)->Int { return add(x,1) }
fn shape(x:Int)->Int { return mul(x,2) }
fn combination(x:Int)->Int { return shape(kindle(x)) }
return combination(20)
```

## Grammar, typing and scope

- Header `system weaves` precedes declarations in a standalone scalar unit.
  It is not a library or classic header and is not combined with `system wards`
  in this increment. Imports, input Bytes, strings, constants/runes,
  records/enums/collections, traits/grants and generics are not in this
  profile; they reject rather than be silently ignored.
- Declaration shape:
  `weave name(param:ScalarType)->ScalarType = stage -> stage [-> stage ...];`
  (brackets here denote optional repetition, not literal source).
  Exactly one immutable input parameter. Each named stage must be an
  already-declared **ordinary, unannotated, unary** Int/Bool art/function;
  each stage result type must exactly match the next parameter type and the
  final result type must match the declaration. No implicit conversion,
  constructor, special form, generic or trait dispatch, unknown/forward
  reference, recursive declaration, previously defined weave as a stage,
  host operation, implicit precondition or grant. Stages may use ordinary
  checked pure functions internally; existing ghost clauses remain ghost
  clauses. A weave is an ordinary callable function after definition,
  whether invoked by name or with `invoke`. Its body is not customizable.
- Minimum two stages, maximum 31 (one parameter expression plus the
  original maximum nested expression depth 32). All the existing
  expanded call/AST height, source and fuel limits still apply.
- The word `weave` is contextual in declaration position under this header.
  Existing names, function calls, field access and parameter identifiers
  keep their old meanings. `art weave(...)` remains valid even in the
  opt-in profile. Malformed syntax fails normally.

## Exactly the ordinary checked computation

Lower the declaration directly to an ordinary function with nested
existing call nodes: `second(first(x))`, with an ordinary parameter read.
No new opcode, charge, allocation, ABI, authorization, ownership transfer,
retry, scheduling, concurrency, proof or hidden effect. The outer call
evaluates its argument before running its body, then the first stage
runs before the second; each argument and stage executes once.
Charge the usual root call, argument, nested call, parameter and stage
body nodes on the existing shared 10,000-unit fuel. The first failure
propagates immediately; subsequent stages are not executed.
No extra fuel or refund is introduced. Existing type/fault/depth checks are
unchanged. The checked AST and lowered scalar IR should be equal to the
explicitly written nested classic calls; distinct original source hashes
remain distinct. Profiling should show the same function calls, order,
steps, fuel and faults at each budget.

Unknown stages, type mismatch, malformed grammar and limits retain
existing diagnostics. `WeaveProfile` excludes the non-scalar profile grammar;
`WeaveStage` rejects too few stages or a composed/annotated stage.
Both new diagnostics apply only to opted-in syntax; schema version stays 1.0.

## Target boundaries

The existing shared scalar front end accepts this experimental shape
because it desugars to the existing scalar call AST. No new compiled or
proof opcode is added. The same existing Rust/Wasm, scalar IR, and public
Windows COFF/PE paths are eligible, subject to their existing restrictions.
The independent native bootstrap grammar is not modified. Existing
verification/replay rules are unchanged: a weave is unannotated and gives
no proof guarantee. A body involving calls remains subject to the
verifier's existing unsupported interval rules. This is not a new
optimizer or performance claim.

```sh
node cli.js check examples/system/weave.runelle
node cli.js run examples/system/weave.runelle
node cli.js profile examples/system/weave.runelle
node --test weave-profile.test.js
```
