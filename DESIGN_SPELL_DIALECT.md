# Runelle spell dialect — design proposal 0.1

**Status:** Draft, not a release specification or a change to the 1.0 language contract.  
**Baseline:** [`fc568f752a98d31c1ed78c643219c28623324f89`](https://github.com/Yuuzulight/Runelle/tree/fc568f752a98d31c1ed78c643219c28623324f89).  
**Design version:** 0.1 (this document, not a language version).

The aim is for writing Runelle to feel like casting a spell: establish a system,
name its runes and forms, define arts, then invoke them. A readable spell should
still expose the types, inputs, resource limits, effects and failure conditions.
A term is worth adding only if it gives a precise rule a memorable name. It is
not an excuse for hidden effects, an unbounded resource, or ambient authority.

This proposal preserves [SYSTEM.md](SYSTEM.md), [SPEC_1_0.md](SPEC_1_0.md),
[COMPATIBILITY_1_0.md](COMPATIBILITY_1_0.md) and the
[migration/versioning policy](MIGRATION_AND_VERSIONING.md). They remain the
authority for existing behavior and supported backends. Companion implementation
PRs are separate experiments and do not amend the baseline merely by being open.
No example below establishes new runtime or platform support.

## 1. Vocabulary and implementation boundaries

| Word | Meaning | State relative to the baseline |
| --- | --- | --- |
| `system`, `domain`, `access` | Entry, library, explicit imported function | Existing pure themed file dialect; classic counterparts remain supported. |
| `art`, `form`, `element`, `rune` | Function, nominal record, nominal sum type, private compile-time scalar constant | Existing themed declaration spellings. |
| `bind` | Immutable named value; an owned job binding is not an assignable local | Existing host-job spelling for `let`. The separate native bootstrap also has its own immutable Int local extension. Not a general pure mutable declaration. |
| `grant` | Static trait implementation binding | Existing. Never a host permission grant. |
| `generate` | Construct a value of the named form, element variant or supported collection | Existing optional constructor prefix, not a general call or a CLI build command. |
| `invoke` | Explicit art invocation | Existing CLI alias for `run`; a source-call prefix in separate [draft PR #72](https://github.com/Yuuzulight/Runelle/pull/72). |
| `geis` | Static binding promise/precondition (spelling: **geis**) | Draft contextual alias of the existing requires clause on supported ordinary pure functions ([PR #72](https://github.com/Yuuzulight/Runelle/pull/72)). Broader binding contracts are future work. |
| `vessel`, `alter` | Mutable local and checked update | Experimental Windows x64 native bootstrap only, in a separate opt-in branch/PR stack. |
| `authority` | Explicit, typed host capability declaration | Future proposal. Currently rejected in themed pure code and themed jobs. |
| `ward` | Runtime-checked protection | Future proposal, distinct from a ghost proof assumption. |
| `circle` | Bounded lexical resource/task scope | Future proposal; not a new scheduler or OS sandbox. |
| `weave` | Explicitly composed arts | Future proposal; no hidden scheduling, permission or effect. |
| `release` | Explicitly relinquish an owned resource | Proposed contextual host-job alias of existing `drop`; separate draft work. Not a packaging/publishing command. |
| `enhance` | Semantics-preserving optimization through tooling | Future tool verb only. The standalone optimizer is not the production code generation path. |

Keep ordinary `trait`, `return`, `if`, `else`, `match`, Boolean literals,
type names and arithmetic names such as `add`, `sub`, `mul`, `div`, `lt`,
`eq` and `not`. Do not rename the type system or hide a checked arithmetic
operation under a different interpretation. Source `invoke` is different
from `node cli.js invoke`, which already aliases `run`; `inspect` already
aliases `check`. The CLI `generate`, `enhance` and `release` verbs remain
disabled at the baseline.

### A spell's reading order

1. Establish the unit with `system` (entry) or `domain` (library), including
   the existing optional headers and explicit `access` imports.
2. Define constants (`rune`), data (`form` or `element`) and traits/`grant`s
   where needed. Themed aliases keep the existing declaration ordering;
   this proposal does not authorize reordering a previously illegal file.
3. Define the typed `art`s, listing assumptions and checked protections
   explicitly once those features are supported by the selected profile.
4. Construct values with `generate`, call arts, and `return` the result.
   A library has no root initializer or return; host jobs are a different
   grammar, not a pure system with access to host services.

The [incantation example](examples/system/incantation.runelle) uses a
`form`, an `art`, `generate` and a root call to cast a spell. The
[original baseline example](https://github.com/Yuuzulight/Runelle/blob/fc568f752a98d31c1ed78c643219c28623324f89/examples/system/hero.runelle)
shows the same features. [Choose a catalyst](examples/system/choose.runelle)
with a generic art or [compare potency](examples/system/strongest.runelle)
with a trait and a grant.
The baseline [earliest example](examples/system/earliest.runelle) also uses
traits and grants. The supported CLI commands and expected outcomes for those
files are in [SYSTEM.md](SYSTEM.md); their aggregate/generic/trait features
are not thereby supported on every backend.

## 2. First increment: equivalent spellings, not different execution

### Contextual `invoke`

Proposed surface:

```text
invoke kindle(25)
invoke choose<Int>(40, 2)
invoke add(40, 2)
```

These are draft syntax illustrations, not independently executed examples.
In the pure themed dialect, the explicit prefix is recognized only when
`invoke` is followed by an identifier and a call/specialization opener
(`(` or `<`). Ordinary declared function calls, explicitly specialized
generic calls and existing scalar operations remain the initial supported
targets. The checker resolves exactly as for the unprefixed call: same lookup,
arity, parameter and result types, domain visibility, specialization and
existing restrictions on recursion/forward references. The prefix erases to
the same call expression, adds no fuel, and does not change left-to-right
evaluation, lazy branches, checked overflow or division/limit faults.

No constructors (`generate` is their distinct prefix), host jobs or
capabilities, task dispatch, `repeat`, collection operations, or byte
primitives acquire an additional invocation mode. Trait method calls are not
promised by this first increment. Unsupported uses must reject rather than
silently reinterpret a different operation. Existing target-specific rejection
still applies after desugaring.

Identifiers remain valid: ordinary `invoke(1)`, `invoke<Int>(1)`, a field
or value named `invoke`, and even `invoke invoke(1)` when the second
`invoke` resolves to a supported function. Do not reserve `invoke` globally,
including in classic files. String content remains literal; do not rewrite
tokens by scanning source text indiscriminately.

### Contextual `geis`

Geis is a static precondition on the art's bindings, not a promise that the
runtime will block an invalid call. The first increment is an alias of
`requires` in the **function contract position** after the declared result
type in a themed ordinary pure function, before existing `ensures` clauses.
Use the existing checked `requires` AST, Boolean type requirement, ordering,
parameter scope, proof obligations, diagnostic and evidence rules. Only
`ensures` adds `result`; a geis cannot bind it or grant access to other values.
An ordinary identifier named `geis` remains legal in other positions,
including parameters, declarations, fields and module names. It is not
a new globally reserved keyword. Classic `requires` remains accepted in
classic files; raw `requires` and `authority` remain rejected in existing
themed code. No new annotation grammar for vessels, host jobs or generic
predicates is included.

**Proof and runtime are different.** [VERIFICATION.md](VERIFICATION.md) specifies
that existing `requires` and `ensures` are ghost expressions erased by normal
execution and code generation. The scalar verifier checks `requires` totality
over the input domain, needs at least one satisfying tuple, checks the body and
`ensures` under satisfying tuples, and returns proved/refuted/unknown according
to the existing rules. A faulting precondition cannot be assumed; contradictory
guards cannot prove vacuously. An ordinary call does not automatically evaluate
these guards. Proof applies to the individual annotated function under its
assumptions, not its callers, root program, emitted executable, authorization,
ownership, or whole workflow. Geis must not receive a stronger guarantee than
the clause it aliases. Future binding contracts outside this existing scalar
proof grammar require a separate judgment and integration proof.

#### Draft example: what the spell should look like

The following is **proposed source**, not a runnable statement of baseline
support. The expected interpreter value after the aliases are implemented is
26. The constant and call spellings convey intent without inventing new
arithmetic.

```text
system
rune spark:Int = 1;

art kindle(x:Int)->Int
  geis lt(x,100)
  ensures lt(result,101)
{
  return add(x,spark)
}

return invoke kindle(25)
```

Equivalent classic interpreter source:

```text
program
const spark:Int = 1;

fn kindle(x:Int)->Int
  requires lt(x,100)
  ensures lt(result,101)
{
  return add(x,spark)
}

return kindle(25)
```

This pair has a private compile-time constant. At the baseline, the scalar
verifier/replay and scalar Rust/Wasm emitters reject constants
(`UnsupportedConstants`), so **the pair is not a proof or native/Wasm
example**.

#### Literal-only scalar proof-subset exemplar

The baseline repository's [contract.runelle](contract.runelle) and
[contract.test.js](contract.test.js) provide the source and regression check
for this classic literal-only proof; [VERIFICATION.md](VERIFICATION.md)
documents how to verify and replay that source. The corresponding proposed
themed form is shown below. This document did not execute either file
or independently run the new alias implementation.

Classic baseline fixture:

```text
program
fn increment(x:Int) -> Int
  requires lt(x,2147483647)
  ensures lt(result,2147483647)
{
  return if lt(x,100) { add(x,1) } else { 100 }
}
return increment(3)
```

Proposed literal-only themed spell from the companion implementation's
[example at candidate revision](https://github.com/Yuuzulight/Runelle/blob/557db4f6dcebfbd5b491752ec8c17773cbfeb049/examples/system/geis-invoke.runelle) (renames the function and also uses explicit invokes for scalar
operations; no rune, form, host or other feature gate):

```text
system
art kindle(x:Int) -> Int
  geis invoke lt(x,2147483647)
  ensures lt(result,2147483647)
{
  return if lt(x,100) { invoke add(x,1) } else { 100 }
}
return invoke kindle(3)
```

The expected normal result is 4. The baseline fixture's regression checks its
scalar proof. The draft PR reports preliminary in-process parser/prover smoke
checks passing; this is not full CI or a stable compatibility guarantee. The
themed implementation must preserve that judgment and
per-source evidence replay (compare equivalent sources with the same function
name when checking their representations). For the earlier kindle example, a literal-only
test with no constant and `return invoke kindle(100)` must preserve
ordinary runtime behavior outside the geis assumption: the body
`return add(x,1)` returns 101, not a runtime geis rejection. It does not
establish a postcondition at that input. A checked runtime protection,
when implemented, will be a separate ward.

## 3. Experimental mutable locals: `vessel` and `alter`

This is not the ordinary pure interpreter grammar. The separate Windows x64
bootstrap experiment starts in [PR #67](https://github.com/Yuuzulight/Runelle/pull/67);
the spelling aliases are proposed in its stacked
[PR #71](https://github.com/Yuuzulight/Runelle/pull/71). At the baseline neither
stack is integrated. Treat their tests and measurements as belonging to their
exact experimental revisions.

The opt-in header is `system limit N mut`, with the existing nonnegative
Int32 loop budget `N`. `vessel name=expr` aliases `var name=expr`;
`alter name=expr` aliases `set name=expr`. Mixed spelling is permitted.
Do not enable in a classic file, a system without `mut`, or without the
required bounded header. Only inside the opt-in profile are `mut`, `var`,
`set`, `vessel` and `alter` reserved as names of arts, parameters and
locals. Existing non-opt-in identifiers are preserved.

- **State and types:** one mutable, initialized Int32 local in the same
  sixteen live lexical local slots as immutable `bind`. No implicit
  conversions; Bool, aggregate/owned values, mutable parameters and address
  escape are not in this prototype. An initializer is evaluated eagerly in
  source order and a name is installed only on success; it cannot refer to its
  own not-yet-live binding. Distinct live names prevent shadowed ambiguous
  updates; sibling blocks may reuse names after cleanup. `bind` is immutable.
- **Update:** a statement, not an expression. Resolve a live mutable local,
  evaluate the RHS once under the existing order against current state, check
  the type and arithmetic, then store to that slot. An RHS fault terminates
  before the store; it cannot initialize an unknown name, assign a parameter,
  change a rune, revive an expired name, or assign a bind local. No hidden
  allocation, borrow/reference API or host effect is introduced. Prior
  completed effects are not rolled back.
- **Resource contract:** the existing opt-in loop counter is shared across
  true loop entries (not expression fuel). True condition charges before its
  body, false costs no iteration, condition fault precedes exhaustion, and
  exiting the function does not refund iterations. Normal scope cleanup
  preserves the result. The separate depth guard remains necessary; direct
  straight-line work, call cost and blocking host I/O are not an expression
  budget. Use external timeouts and trusted programs for this prototype.
- **Failure and evidence:** malformed or disallowed declarations/writes
  reject during bootstrap compilation; overflow and budget exhaustion retain
  the existing native profile's fault/status and stream ordering. Do not
  translate those process statuses into pure CLI results. Equivalent spellings
  must produce equal raw code in both self-hosted stages and equal runtime
  output/status. No new optimization claim follows from alias equality.

Draft example from the proposed profile (expected native process exit 42,
not printed output; the example is not verified by this document):

```text
system limit 2 mut
art main()->Int {
  vessel n=2
  vessel x=40
  while n { alter x=add(x,1) alter n=sub(n,1) }
  return x
}
```

Replace each vessel/alter with var/set for the equivalent experimental
spelling. No semicolon or type annotation is implied by this grammar.
Ordinary pure JS, scalar Rust/Wasm and Darwin direct/self-hosted profiles
do not become mutable by adopting the same words. They would need their
own qualified semantics and compatibility work. See [bootstrap/README.md](bootstrap/README.md)
for baseline native profile limits and output protocol.

## 4. Effects, protection, ownership and composition

These are design requirements for separate future increments, not enabled
source features. The grammar sketches here indicate shape and position only;
no feature should be marked stable until its checker, interpreter, tooling,
and supported-target evidence are explicit.

### Authority: declare the minimum, do not grant it yourself

The existing host-job example is [example.runelle](example.runelle). Its
`job greet(input: Host.Read<Text>)` parameter is a typed capability;
its `limit` bounds elapsed time, live bytes, calls and comparison tokens.
It performs `await input.read(max = 64B)?` and transfers an owned result.
[runelle/check.js](runelle/check.js) checks the closed instruction set and
capability-to-operation mapping; [runelle/index.js](runelle/index.js) owns
runtime authorization and drain semantics. `grant` remains only a trait
implementation in the pure dialect.

Proposed narrow marker in an explicitly opted-in host-job declaration
(**grammar sketch, not valid baseline source**):

```text
capability declaration ::= authority name : Host.Read<Text>
                         | authority name : Host.Read<Snapshot>
                         | authority name : Host.Transform<Compare>
                         | authority name : Host.Notify<Completion>
```

This marker would identify an existing typed capability parameter; not create
an unbound token, new operation or wildcard. Host binding must be provided by
the trusted embedding application and authorize the exact operation and target
under actual user consent. Every dispatch retains the existing policy, lease,
budget and re-authorization checks; missing, denied or revoked capability
does not fall back to an ambient service or another capability. The marker
lowers to the same checked parameter kind; duplicate/unknown/mismatched
grants keep existing checker errors (`Grant`, `Type` as applicable), and
runtime `Denied`, `Missing`, `Protocol`, `Deadline`, `Cancelled` and
`Limit` retain their meaning. Legacy snapshot attestation is not relaxed.
The marker must not make a formerly legal classic identifier or declaration
ambiguous. Pure files retain their no-host boundary; `authority` remains
rejected there.

### Ward: runtime protection, not a proof resource

Proposed statement in a separately qualified statement/block profile
(**grammar sketch**): `ward BoolExpression` before the guarded work.

- Pure typed Boolean predicate, no implicit conversion, host operation,
  acquisition, mutation or authority hidden in the condition. The ordinary
  expression checker resolves its references and checks their lifetimes.
- Evaluate once and charge the profile's defined expression budget before
  proceeding. True permits subsequent explicitly written steps; false
  terminates the protected execution path with a distinct deterministic ward
  failure outcome (diagnostic identifier to be registered, not yet frozen).
  If evaluating it faults, propagate that existing first fault, not a later
  ward failure. No guarded body/next step executes after failure.
- A ward creates no new permission or assumption in a remote service, and
  does not erase prior completed effects or promise transaction rollback.
  It cannot cause implicit retry or recovery. Cleanup still follows the
  profile's owned-resource rules. A successful geis proof never turns
  a ward into an uncharged or skipped check.
- The ordinary baseline pure art body is not a general statement language;
  do not insert wards into its grammar until the statement/effect/fuel model,
  diagnostics and proof/runtime distinction are qualified.

### Release: make relinquishing ownership visible

The current host checker accepts `drop name`, statically marks the binding
consumed at its source line and produces the existing drop step;
use-after-move/drop produces `OWN02` with the original drop site. The
runtime removes the slot and releases its live byte charge. The separate
[ownership verifier](runelle/memory/ownership.js) and
[bounded arena](runelle/memory/budget.js) model more general move/borrow,
scope and release/drop operations; they are not integrated ordinary
source-language ownership.

The proposed narrow host-job alias is `release name` after a real
`art` declaration or `bind` statement has opted that job into the themed
grammar. This lowers to **exactly** `drop name`, same checked op, source
line, ownership state, validation, byte ledger and cleanup. It does not
copy text, destroy an arbitrary object, transfer ownership, perform external
deletion, reauthorize, or free more than the existing live slot. Existing
`drop` remains valid. A classic job does not acquire a new statement;
`release` remains an ordinary identifier outside this contextual spelling
(in names, bindings and calls). A separate implementation must maintain
use-after-drop, double-drop, returned/moved and invalid-type failures,
including the existing `OWN02` detail.

A generalized release operation for ownership-verified borrowed resources,
channels or native handles is future work. It must reject non-owned or moved
resources and release while borrowed/outstanding; aliases alone do not
integrate the memory library. Source `release` must not enable a CLI
publishing verb.

### Circle: bound the work, keep ownership and tasks inside

Design a lexical scope with explicit maxima, not a capability escalation.
Sketch (**not executable**): `circle limits { fuel = F, live = L, tasks = T }
{ ... }`. The final grammar and counters must be agreed per backend before
an implementation; an unsupported counter/target rejects rather than merely
ignoring it.

The intended state model is a nested scope with an explicit parent and
checked finite budget. No child may enlarge the enclosing's remaining
resource budget or authority. Precheck valid maxima and reserve finite
resources before dispatch, with deterministic reservation/order rules. Meter
fuel/calls/iterations according to the selected profile; consumption is not
refunded by leaving a scope. Releasing unused reservations or owned
live storage is distinct from refunding work. A limit fault must remain
visible at the defined boundary. Pure circles must not acquire host access.
No hidden allocation or unbounded task queue.

Each launched child belongs to the scope, uses only explicitly provided
typed inputs/capabilities, and cannot escape as detached work. A result may
leave through an explicitly checked copy/move whose type and lifetime permit
that escape; unowned references into the scope cannot escape. Before normal
exit, join children in deterministic defined order and close/release owned
resources. On fault/cancel, stop new dispatch, propagate a defined first-fault
policy and cancel/drain outstanding children before reclaiming reservations
or the runner lease. Under the existing host-job timing model the first
observed failure is schedule-dependent; do not claim identical arbitrary
host races. An uncooperative host can retain its lease until it acknowledges
drain. Bounds are logical, not OS isolation or a hard wall-clock guarantee.

The baseline host `parallel` block is only one snapshot plus one read,
both reservations fit before dispatch, and it retains the lease until both
settle. Do not replace it with a general circle alias.
[TaskGraphScheduler and BoundedChannel](runtime/concurrency/index.js)
provide a separate deterministic bounded JS runtime prototype with
dependency, cancellation, channel and cleanup rules. They are not available
via ordinary Runelle source. A circle with general tasks requires a specific
source-to-runtime integration and cross-schedule tests before use; neither
a new word nor the library's existence proves that integration.

### Weave: explicit composition

An art remains the normal unit of computation. A weave is proposed as a
named, checked composition of previously declared arts, with ordinary
parameter/return types and the existing expression evaluation order. A first
pure-only form could use the shaped declaration

```text
weave combination(x:Int)->Int { return invoke second(invoke first(x)) }
```

This is **aspirational syntax**, illustrative only. `first` and `second`
would be already declared ordinary compatible arts; no automatic resolution
to a host operation or unbound service. Type checking, arity, lexical/module
rules, explicit specialization, fault propagation and shared fuel remain
identical to the ordinary art composition. Evaluate inputs once in the same
left-to-right order; no hidden concurrent execution, retry, effect
inference granting permission, new recursion rights or second result
protocol. Reject unknown, mismatched or unsupported callees just as for
ordinary arts. In the initial pure proposal, lower the declaration to an
ordinary checked function body, with no separate privilege or ABI. If a
future host-job composition is desired, establish its own typed capability,
ownership and resource rules; it must name each effect and cannot inherit
permissions automatically from a pure weave. Do not present this as a
scheduler feature today.

### Enhance: optimization belongs in tooling

`enhance` is a prospective explicit developer tool, not a keyword that
changes program semantics or capability strength. At baseline
[the typed IR specification](TYPED_IR.md), [compiler/opt](compiler/opt/) and
the IR evaluator/validator are standalone integrated libraries; they are not
wired into production `compiler/pure.js` or `compiler/scalar.js`. There
is no `enhance` CLI command.

A future tool should take validated supported input and an explicit target
and transformation set, report deterministic validation and transformation
results, and produce a separately named optimized artifact only when the
caller requests it. It must not rewrite source silently or introduce
execution, I/O, or privileges. Validate before and after; reject unsupported
operations/targets instead of using an unvalidated fallback. Respect versioned
IR and ABI, result, operation order, first fault, resource charges and
remaining fuel at every budget, not just a generous one. Never eliminate a
potential failing ward, checked arithmetic fault, release, budget charge or
observable host effect merely because its return is unused. Reproduce
measured performance on pinned inputs and qualified targets; a semantic
alias or smaller IR does not by itself imply faster code. Preserve source
provenance and do not equate an optimized artifact with a proof of the
source, permissions or executable. See the IR legality rules for the current
scalar optimizer boundary.

## 5. Grammar, compatibility and diagnostics

- Existing classic headers (`program`, `module`) and themed
  (`system`, `domain`) libraries must keep linking explicitly and retaining
  export/visibility, input/header ordering, and graph limits from
  [MODULES.md](MODULES.md). No ambient lookup/import is added.
- Do not globally reserve new words in classic or existing themed files.
  Prefer contextual lookahead in positions that cannot be confused with an
  old accepted source shape; if a real semantic feature needs a new grammar,
  use a separately reviewed explicit opt-in/versioned profile. The mutable
  bootstrap prototype has that specific opt-in, not a universal new dialect
  flag. Do not settle additional opt-in syntax by implication in this doc.
- Preserve ordinary user names, field access, call and specialization
  parsing, source location and failure ordering. Preserve strings, UTF-16
  source-size limits based on the original text, and the baseline lack of
  comments. No generic search-and-replace pass over raw source.
- Lower equivalent accepted spellings directly to existing checked
  representation wherever possible; no extra runtime operation just for a
  themed word. Profile-specific unsupported features retain their documented
  diagnostics, not a fallback to execution elsewhere.
- Keep existing diagnostic identifiers and line/module information per
  [DIAGNOSTICS_SCHEMA.md](DIAGNOSTICS_SCHEMA.md). New language states require
  explicit new diagnostics and a migration note. Draft ward/circle examples
  describe failure boundaries, not registered codes.
- Tooling (inspect/check, invoke/run, proof/replay, LSP, syntax highlighting and
  eventual formatter) must not silently upgrade an opted-out unit. A
  versioned source/provenance hash can legitimately differ for different
  spellings even when the checked program behaves equivalently.

## 6. Backend and qualification plan

| Surface | Boundary at baseline | Required evidence before extending it |
| --- | --- | --- |
| Pure JS interpreter | Pure expressions, checked Int32/Bool; supported nominal/collection/string/module/generic features with documented gates. No ambient host services. | Classic/themed AST-or-equivalent behavior parity; preserve resource caps and existing rejection rules. |
| Scalar verification/replay | Individual scalar annotated functions only; no whole-program/binary/permission guarantee. Constants, modules, generics, traits and other unsupported forms retain their gates. | Geis/requires equivalent proof judgments and evidence replay for each source, including invalid/faulting/vacuous cases. Normal runtime remains unchanged outside the assumption. |
| Scalar Rust/Wasm and native scalar emitter | Target-specific scalar subset; not every interpreter feature, no generic transfer of coverage. | Supported scalar alias output/fault/fuel parity and negative unsupported-subset cases, on each claimed backend. |
| Host job checker/runtime and job emitters | Explicit typed grants and trusted binding, narrow identity transfer and drop/parallel; no pure source host access. | Equivalent release/drop checked plans, ownership diagnostics, ledger, callback ordering/cancellation, drain and supported job-runtime parity. |
| Windows x64 bootstrap | Separate native grammar, trust model, exit/output protocol, call depth and optional loop budget; mutable Int experiment on its own PR stack. | Existing native fixtures plus opt-in var/set vs vessel/alter raw stage2/stage3 equivalence and runtime stream/status, no stable language promotion. |
| Darwin arm64 self-host and other qualified platforms | Their own compiled subsets and artifact evidence; Windows-only mutation work is not portable-by-name. | Target-specific compilation, negative and independent artifact evidence; no claimed deployment until qualified. |
| Ownership, concurrency and optimizer libraries | Standalone JS libraries and tests; not a unified production language backend. | Proven integration with type/effect/budget model and backend evidence before exposing semantic syntax/tooling. |

Do not weaken [the 1.0 resource baseline](SPEC_1_0.md#5-canonical-resource-limits-baseline):
pure unit source 8,192 UTF-16 units, graph limits and existing 10,000 shared
runtime units, expanded depth 64, collection slots 4,096 and 256-byte input;
host elapsed 10 seconds, live UTF-8 2 MiB, 16 calls and 512 comparison tokens
are separate caps. The exact current spec and implementations take precedence
over this summary. Windows bootstrap loop iterations are not pure fuel.
No feature is an excuse for bypassing a limit.

### Phased work, with gates

1. **Record vocabulary and baseline.** Keep this design version separate from
   the stable spec, review meanings as a whole, and preserve existing source,
   examples, release interfaces and backend limitations.
2. **Qualification of equivalent spellings first.** Independently review
   contextual invoke/geis and release/drop alias changes, using the existing
   parser/checker/verifier and compiler targets wherever already supported.
   Keep native mutable aliases with their experimental stack, not a stable
   interpreter promise. Alias equivalence must precede any new semantics.
3. **Protect existing profile expansion.** If mutable locals or wards move
   beyond an experimental profile, first agree the statement grammar,
   resource/fault accounting, scope, type and source-position behavior,
   then add negative and target-specific parity before promotion. Geis
   remains ghost-only until a separately designed binding/caller judgment
   is implemented and qualified.
4. **Explicit effect vocabulary.** Qualify typed host authority/release
   markers against existing behavior before new capability syntax or
   ownership integration. Design weave as opt-in pure composition with
   ordinary call equivalence first, not hidden work.
5. **Bounded scopes and tooling.** Integrate circle/resource/task semantics
   with the library runtime only after the ownership, fault, cancellation
   and accounting model is defined and verified. Introduce enhance tooling
   only against a validator-supported IR with measured equivalence.
   Unsupported targets and unintegrated features remain clearly labeled.

For a merge/readiness decision require:

- Positive classic/themed/mixed-dialect fixtures and existing identifiers
  named invoke, geis, vessel, alter and release in non-opt-in contexts;
  prefix ambiguity, fields, generic calls, raw reserved words, source and
  grammar limits, malformed cases and original source locations.
- Alias comparison of values, static rejection, first fault, fuel, supported
  compiler output and module exports; compare source-specific proof/replay
  judgments, not a claim that distinct source byte hashes are equal.
  Exercise denied/revoked host capabilities and the same drop/move faults,
  byte ledger, cleanup, drained lease and observed operation order.
- Native experiment qualification with the original complete regression
  matrix, mixed and malformed spellings, immutable/parameter/expired
  writes, live-slot boundary, old names, overflow before store and loop
  budget exhaustion ordering; preserve exact existing bootstrap outputs
  and raw stage equivalence.
- New-semantic fixtures for ward true/false/fault, no following work on
  failure, no assumption-as-authorization; for future circles, nested caps,
  pre-dispatch reservation failure, cleanup and no escaping refs/tasks;
  for weave, explicit type, dependency and order tests; for enhance, exact
  resource/fault equivalence across validated fuel budgets.
- Review the actual test and CI evidence from the exact candidate revision,
  use the existing compatibility/versioning classification for new features
  or changed diagnostics, and document only qualified target coverage in
  the stable specification.

The spell metaphor should make programs easier to read and review. The
implementation must continue to say exactly what enters, happens, fails and
leaves the system.
