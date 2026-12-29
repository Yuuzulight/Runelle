# Runelle native bootstrap profile

The complete compiler in compiler.runelle compiles itself and pack.runelle.
This separate Windows x64 profile leaves the existing pure interpreter,
wide frontend and sandbox limits unchanged. Only run trusted programs.
Loops are unlimited by default. Newly emitted blobs bound active art calls.

## Optional loop iteration budget

    system limit 2 art main()->Int { while read() { write(65) } return 42 }

For input hex 010100 this should write 4141 and return 42. With limit 1
it should write 41 and exit 6. Use a single whitespace-delimited limit
and unsigned decimal count (0 through 2147483647) immediately after system
or program. This is a bootstrap extension. Omitting it leaves the normal
entry and loop instructions unchanged, including for compiler and packer.

Each true while condition spends one unit before any body instruction.
False conditions cost nothing. All loops in the generated process share
one count, including loops in conditions, nested calls and recursion.
Returns never refund iterations. A condition fault takes precedence over
exhaustion. An exhausted loop aborts before body effects or faults.
Status 6 can also be returned explicitly, so check output and phase.
This differs from interpreter fuel. Calls, straight-line work, condition
evaluation itself and blocking I/O have no iteration cost. Keep external
timeouts and the independent depth guard.

The compiler uses cell
18 for opt-in and 19 for the entry jump displacement position. The optional
six-byte mov R13D,imm32 moves that position from 7 to 13. Both root paths
patch relative to the end of the displacement. After the false jump, a
while emits dec R13D and jns over nine bytes of abort(6). Zero decrements
to -1 and aborts immediately. The signed maximum cannot wrap on this path.
Keep the back edge targeting condition evaluation. Only returning services
spill and restore R13 alongside R14. Generated calls share R13 directly.
No guest cell, runtime change or packer change is needed. Keep normal
self-build sources without a directive. Replay fixtures/loops.json with
both stages alongside depth and frames.

## Depth limits

The parser shares 128 saved entries across blocks and expressions.
A builtin saves one name, an art with pending arguments saves three
entries, and control flow also saves branch locations. Every recursive
descent holds at least one entry. Push 129 rejects with compiler status
2 before output. A literal needs no entry.

Entry initializes the private R14D counter to 512 before jumping to main or the
root expression. Each art call after argument evaluation decrements it.
JNS skips the nine-byte abort(5) sequence on success. A normal return
refunds one call. Returning services save and restore the counter on
the caller stack. No cell, parameter offset or RBP slot is reserved.
The initial jump costs no call. Attempt 513 exits with runtime status 5
and preserves prior output. Older blobs and the JS seed emission are
unchanged.

Each pending binary operand costs one saved parser entry. An unfinished
outer art call can hold three earlier arguments against three entries.
Allow one extra push for the final argument of the innermost call.
That gives at most 129 pending pushes. Adding four incoming arguments,
saved RBP, return address, up to 16 scoped local slots and two slots
for service spill and call (three with limit) fits within 160 eight-byte slots per frame.
513 activations use at most 641.25 KiB of generated stack under the
usual 1 MiB reserve, excluding host and Windows service internals.
This is a logical depth check, not an OS stack probe. See fixtures/depth.json
for parser boundaries, sibling reuse, typed recursion and zero-arity recursion.

### Service and stack checks

The verifier runs check-r14.ps1 on stage2.bin and stage3.bin before
the build-only exit. It also accepts a native rebuild directory directly
via -Directory. Each R14 service line identifies a stage, SHA256, service, exact
bytes, count and hexadecimal call offsets from blob start. Replay retains
these lines in status.log. Require all four services in each stage.

The checker walks the emitted x64 subset from offset zero, skipping
immediate and displacement fields. Returning service calls must decode
as push R14, call [R15+offset], pop R14. Direct transfers must land on
decoded boundaries outside the interior of each triplet. Abort at offset
32 never returns and can appear with or without the wrapper. Unknown or
truncated instructions fail closed. This checks static layout only.
It does not establish reachability or behavior of the service itself.

The two pressure.json cases keep 16 locals, three pending arguments of
last and 108 left operands live across each recursive four-argument dive.
The deepest successful call writes 2a and returns 42 at 512 active calls.
During unwind last runs after its recursive argument returns. Attempt
513 should exit 5 before output. These are replay expectations. The
logical limit assumes sufficient committed or growable host stack.
Neither fixture measures high-water usage or covers a smaller thread
reserve, Windows API stack consumption or preexisting host frames.

## Classic entry and comparison results

Choose system with art or program with fn. Header selection uses cell 17.
Only system units support form declarations and bind statements.
Classic structs and let remain unsupported. See fixtures/RESULTS.md for
the distinction between comparison results and Int. Comparisons can be
returned as process status or consumed by statement conditions. Native
main programs retain numeric builtin conversions for compiler compatibility.
Direct-return units reject such conversions, even in earlier helpers.
Int locals, ordinary Int helper results and argument slots require Int.
No explicit Bool annotations, Bool literals or expression if are supported.

## Typed calls and entry points

The integrated grammar accepts zero to four named Int or form parameters per art.
Choose exactly one entry, either a zero-argument main or a final top-level
return expression after declarations. Both return EAX as the process
status without printing. A declaration ends its parameter scope before
the next art or the root. The main name cannot take arguments. For example

    system
    art diff(x:Int,y:Int)->Int { return sub(x,y) }
    return diff(50,diff(10,2))

This returned 42. Switching to diff(diff(50,10),2) returned 38.
Use fixtures/PARAMS.md for the frame contract. The compiler source itself
uses only PR 38 syntax. The old seed is for bootstrapping trusted sources
written in that earlier grammar. The packer and runtime are unchanged.

## Immutable Int locals

    system art twice(x:Int)->Int { bind y = add(x,x) return y } return twice(21)

The host job spelling bind name = ... inspires this bootstrap extension.
Pure Int initializers inside art bodies and control blocks are new here.
Use no semicolon, annotation or reassignment. Top-level bind and classic let
are outside the grammar. Calls retain their own namespace, including bind().
Bare values resolve from live locals then parameters. A new name must be
distinct from all live values and is installed only after its initializer.
Evaluation is eager, once per execution in source order, even for unused
bindings. Sibling blocks may reuse names. A loop starts fresh each iteration.

The limit is 16 live locals across enclosing blocks. Each push reserves eight
bytes. Loads use signed disp8 at RBP-8 through RBP-128. Zero-argument arts
save RBP and establish a frame on the first live binding. Each scope drops
its slots into RCX before the branch join, loop back edge or function finish,
preserving EAX. The last slot also releases a lazy frame. Parameter frames
remain until finish. The final expression can still see the art's bindings.

Cells 40..42 hold live count, lookup index and result. Cell 44 replays a
statement-leading bind call or field access after lookahead. Cells 3700..3715 hold names and
3800..3928 store entry counts indexed by saved parser depth. Every recursive
body has at least one pending jump, so its mark is distinct from its parent.
The compiler itself stays in the earlier grammar. The 20 locals.json cases
cover scope, order, cleanup and the 16-slot boundary.

## Experimental opt-in bounded mutable Int locals (post-1.0)

This is a separate Windows x64 bootstrap prototype, not a 1.0 release
promise or a feature of the standalone interpreter, Rust or Wasm backend.
Opt in with the system header `system limit N mut`, where N is the existing
nonnegative Int32 loop budget. Omitting the budget, using the classic
program header, or omitting mut does not enable this syntax.

    system limit 2 mut
    art main()->Int {
      var n=2
      var x=40
      while n { set x=add(x,1) set n=sub(n,1) }
      return x
    }

Expect exit 42. `var name=expr` declares a mutable Int in one of the same
16 active local slots used by bind. Initialization is eager and installs the
name only after the expression. `set name=expr` is a statement that assigns
a live mutable local. It cannot assign to a parameter, a bind local, an unknown
or expired name, and it cannot create a new variable. Int type checks,
checked arithmetic, evaluation order, scope cleanup and the existing loop
budget apply unchanged; an RHS fault terminates before the store. No local
address or reference escapes. Art, parameter and local names mut, var and
set are reserved only with this opt-in; existing source remains compatible.
Compiler metadata marks active mutable slots separately from names.

The same experimental profile accepts the themed aliases `vessel name=expr`
for `var name=expr` and `alter name=expr` for `set name=expr`. For example:

    system limit 2 mut
    art main()->Int {
      vessel n=2
      vessel x=40
      while n { alter x=add(x,1) alter n=sub(n,1) }
      return x
    }

This spelling is opt-in only and does not introduce a stable language feature.
The aliases may be mixed with `var` and `set` and emit identical code; they
inherit the same scope, type, overflow, fault and loop-budget checks. `bind`
remains immutable. `vessel` and `alter` are reserved only with this opt-in;
classic and non-opt-in system code can still use them as ordinary identifiers.
Qualification compares both self-hosted stages' raw output for equivalent
spellings and retains all previous execution fixtures.

The emitter uses a checked live local's existing negative, aligned RBP
slot and a single Int32 store. Calls, cell-service bounds checks, R13/R14
wrappers, loop ticks, and the fixed runtime ABI remain unchanged. Some mutable locals can now use the experimental cache described below;
other locals remain stack-resident. The ordinary scalar compiler
and ABI/IR libraries have not been integrated with this prototype.

The Windows CI qualification `node bootstrap/verify-mut.js` checks
stage2/stage3 raw and linked equality, existing local/scope/type/loop/classic
fixtures, new boundary and rejection cases, stream/fault order, and narrow
store decoding with inert invalid-offset controls. A performance claim
requires separate paired measurements of an explicitly local-state
program; previously compiled cell programs do not acquire mutable locals
or silently bypass their services.

### Literal right operands in the experimental local-state branch

The previously qualified immediate x64 forms for signed Int32 literal right
operands of add, sub, mul and band also apply to local expressions in this
stacked experiment. Evaluate the left expression first; retain exactly the
existing checked overflow abort for add, sub and mul and bitwise Int32
behavior for band. The right literal has no runtime effects. Nonliteral
operands keep the prior binary emission path. This changes neither mutable
local scope and typing nor loop ticks, call guards, cell services or ABI.

The same stage2/stage3 qualification includes immediate opcode and boundary
fixtures plus combined mutable-local arithmetic, overflow/prefix and dynamic
operand checks. Smaller code alone is not evidence of faster execution;
compare the same local-state source and input schedule before reporting
a runtime difference.

### Direct local right operands (stacked experiment)

In the opt-in mutable-local profile, add/sub/mul/band may use a bare live
Int local as the right memory operand. Evaluate the left expression first.
Only a local identifier directly followed by the closing parenthesis
(including intervening whitespace) qualifies. Parameters, calls, projections
and compound operands keep the prior emission path. The compiler resolves the
live local before emitting the same aligned negative RBP offset used by its
ordinary load. Addition, subtraction and multiplication retain the same
overflow abort; subtraction retains operand order. No local address escapes,
and no cell service, runtime ABI, loop tick, call guard or bind immutability
changes. This selection also works for an immutable bind local in opted-in
source; source outside the opt-in uses the prior codegen.

Additional fixtures verify exact instruction forms, signed boundaries,
noncommutative subtraction, local/type/scope limits, 16th slot, arithmetic and
input ordering, art/local name collisions, parameter/projection fallback,
legacy codegen and inert invalid memory displacements. The same local-state
source must be compared under paired measurements before stating any speedup.

### Shared checked-overflow trap (stacked experiment)

In the existing bounded mutable-local opt-in, checked add/sub/mul still test
hardware overflow immediately after the arithmetic instruction. The normal
path now falls through a JO rel32 whose overflow target is one out-of-line
status-3 abort stub after the initial entry jump; that jump skips the stub.
This is only a branch layout change. It does not remove checks, change the
overflow status or stream prefix, reorder evaluation, alter loop ticks or
service wrappers, or add language syntax. Non-opt-in code keeps its inline
JNO/abort sequence.

The strict limited-profile decoder treats the exact status-3 stub as an
indivisible group, requires every JO to target its exact offset, verifies
the entry jump skips it, and retains all existing branch-target checks.
Inert mutations target another valid boundary, the middle of the stub,
change its status, or send entry directly to the stub; none are packaged
or executed. Focused fixtures verify normal execution, nested overflow and
stream order, and the ordering of condition overflow versus the loop budget.
The unchanged local source must be measured before claiming any speed gain.

### Direct compare-to-branch lowering (stacked experiment)

Only in the existing bounded mutable-local profile, if and while with a
direct built-in eq/lt condition can branch on CMP's flags without first
materializing and testing a Bool. Both operands still evaluate left to
right, and eq uses JNE while signed lt uses JGE for the false edge.
The compiler marks the absolute emitted end PC and condition kind, resets
the marker before the condition and verifies the exact comparison suffix
and Bool result before selecting this form. Booleans returned or consumed
as values, calls, and other conditions retain their existing emission.
The original branch patching, selected-only arm execution, overflow guards,
loop ticks and service wrappers remain unchanged. The limited decoder
recognizes only the exact CMP-plus-Jcc group, verifies the target boundary
and forbids entry into the detached Jcc. The new regression manifest tests
true/false, signed operands, effects, fault ordering, zero and exhausted
loop budget, materialized Bool values, and inert malformed branch buffers.
No runtime speed claim without matched measurements.

### Three-register mutable-local cache (stacked experiment)

In the existing bounded mutable profile only, the first three simultaneously
active mutable Int slots use EBX, ESI and EDI. Immutable bind, parameters
and subsequent mutable locals are unchanged. A cached declaration saves
the original full-width register in the same eight-byte stack slot, then
initializes the Int register. The compiler tracks each active slot's cache
mapping (cells 3740..3755) and active count (52); lexical exit restores the
saved register in reverse scope order. Stack depth and frame/parameter
offsets are unchanged. Loads, checked arithmetic RHS selection and set use
the cache register for that slot; it is not addressed as local memory.
Nested/recursive generated arts preserve caller cache state because each
reused cache register is saved on declaration and restored on every normal
scope exit, and unused registers are untouched.

The existing private runtime ABI documents other registers as volatile.
Every returning runtime service and explicit abort in this opted-in profile therefore saves
all three full-width registers, then the existing R14 and R13, and
restores all of them in reverse order. Saving all three even in an art
with no cached locals is required for its caller's cached state. No
runtime ABI change, pointer escape, new source spelling, altered check,
scope/budget rule or selected-arm effect. Non-opt-in emitted forms remain
unchanged. The strict limited decoder recognizes exact matching
declaration and service groups and exact register operand encodings, with
branch/call boundaries checked as before. All previous semantic fixtures
run again; register witnesses are updated where the expected location
changes, and separate spilled-slot controls retain strict frame offset
coverage. Additional fixtures exercise cross-art restoration, recursion,
service wrappers, full cache and spill, nested/sibling blocks, checked
overflow, and budget. Malformed groups and operand bytes remain inert.
No comparative speed claim before same-source paired benchmark results.

### Expression-local checked interval proof (stacked experiment)

Only in the experimental bounded mutable profile, a normal-return scalar
expression carries a conservative inclusive signed Int32 interval.
Unknown means the full signed range, not a promise of a narrower value.
The compiler tracks literal bounds, nonnegative bitwise mask bounds,
Bool comparison results, and proven checked arithmetic results. The original expression-only stage treated reads, service calls, user arts,
parameters, projections and local reads as unknown. Lexical flow and the
separate bounded normal-return summary step below increase precision without
using branch-truth or loop invariants. The subsequent bounded local-state experiment below adds lexical assignment
facts and conservative arm joins, but still infers no loop invariants,
call summaries or branch-truth refinements. The parser retains each binary left
interval keyed by its existing expression depth, without changing the
parser stack limit. Bounds use cells 55..59, 88..98 and disjoint metadata
ranges 3930..4058 (low), 1324..1399 and 2424..2476 (high).

Add/sub check mathematical extrema with sign-aware threshold comparisons
before computing endpoints. Multiplication proves only exact zero/one,
minus one excluding the signed minimum, or the safe magnitude rectangle
32768 × 65535 (and its transpose); in the latter case all four extremal
products fit signed Int32. Other multiplication is conservatively
unknown, even if a particular result would fit. A failing proof retains the
original immediate hardware JO check and resets the normal-result bound
to full signed range. A successful proof omits only that operation's JO,
never the arithmetic itself or any child operation/check. Runtime effect
order, fault/abort behavior, loop fuel, guard depth, selected arms, code
layout verifier and legacy profiles stay unchanged.

An independent BigInt source-expression oracle in qualification computes
bounds for a restricted expression test subset and decodes each actual
checked site in the emitted blob. It rejects omission without a safe
mathematical interval, validates retained JO targets, and records actual
omitted/retained guards and bytes. Tests also cover unknown locals,
calls/parameters/projections, deep nested metadata, evaluation/fault
order, selected arms, loop fuel, signed extrema and conservative fallback.
This is a bounded experimental source-level proof, not a general proof
certificate for arbitrary machine code. No claim of loop optimization
or wall-clock speed without separately matched evidence.

### Conservative lexical interval flow (stacked experiment)

The opt-in proof now stores a normal-return interval for each live lexical
Int slot. A successful bind/var initializer installs its interval after
evaluation; a successful set replaces only its resolved mutable slot's
interval after evaluating the RHS. Local reads, including the direct local
RHS path, use the same facts. Scope exit clears the slot's facts before
reuse; no live-name shadowing, pointer escape or changed frame layout.
Parameters and called arts remain unknown. After every unknown user art
call, mutable live facts become full range (immutable bounds survive).
Runtime services remain independent of lexical local slots.

For an if, snapshot facts after evaluating the condition, analyze the then
arm, restore pre-arm facts for else, and join by the inclusive interval hull
of both arms. No truth or abort-path refinement is used. Two nested
snapshots are reserved; deeper branches conservatively clear all mutable
facts before each arm and after the join. This is a proof precision limit,
not a syntax or execution limit. For while, all live mutable facts become
unknown before compiling the condition and after body/exit. Within an
iteration, assignments and freshly initialized locals may still establish
bounds; no bound is assumed to survive a backedge. Immutable locals remain
known, and loop fuel/ticks and checking behavior stay unchanged.

The compiler uses cells 3756..3787 for 16 interval pairs, 20..23 for
flow scratch and nesting, and snapshot records 228..291 and 3524..3587.
The expression proof ranges, parser stack, register cache metadata, art
tables, scope marks and emitted byte cells are disjoint. No extra parser
stack depth or accepted-program restriction. Unknown/fallback facts retain
hardware checks unless an expression is provable over full signed Int32.

Qualification adds an independent BigInt statement/CFG witness for a
restricted one-main scalar fixture subset. It walks lexical blocks,
joins both branches, widens mutable loop entry/exit, and decodes each
actual arithmetic site and control edge; an unproved omitted JO fails.
Additional native fixtures test unknown calls/parameters, sibling scope
reuse, direct register and spilled-frame RHS, snapshot fallback, effects,
later-iteration overflow and fuel. Prior fixtures and decoder controls
remain. A true loop invariant pass needs control-flow fixed points and
sound normal-return summaries; it is not implemented here.

### Bounded normal-return scalar art summaries (stacked experiment)

The fixed Windows bootstrap runtime `runtime.asm` readByte service returns
a normal Int32 in [-1,255]: a byte 0..255, or −1 on EOF/closed input pipe.
Other ReadFile failures terminate with status 3 and are not normal returns.
Only the opt-in proof profile attaches this interval to read; the service
call and its effect order and all error handling remain unchanged. Native
fixtures exercise EOF, zero, 255 and an actual write-only inherited input
handle failure, verifying that prior output is preserved and no proved
arithmetic is reached after the I/O fault.

Completed nonrecursive Int arts may record an unconditional normal-return
interval from their one final return expression after ordinary lexical
flow. Parameters are full-range unknown. At this stage the analysis did not prune abort/terminal source paths or
refine branch truth; the separate direct-condition experiment below adds
only the bounded cases described there. Recursive definitions
and full-range results are not summarized. Summary capacity is twelve useful
records in disjoint cells 4059..4094 (exact compiled art PC, low, high).
At a user art call after arguments and original guard/call emission, retrieve
the summary only by its exact encoded target PC and scalar Int result type.
Missing, recursive, full-range, non-Int and capacity-exhausted records fall
back to full range. Unknown calls still conservatively erase caller mutable
facts; no arguments/effects skipped, no source name or fixture special case.
Other runtime services, records/projections and loop backedges stay as
before. No branch-return/abort inference or loop invariant is added.

Qualification independently walks a restricted multi-art scalar source CFG
using BigInt normal-return intervals and checks each emitted arithmetic
site. It decodes actual direct call destinations and matches them to art
boundaries in source declaration order, including nested argument calls,
recursion, distinct helpers, and bounded-table fallback. Existing semantic
and strict decoder controls remain. Proof/call summaries do not establish
a runtime speedup on their own.

### Direct signed-local condition refinement (stacked experiment)

Only a root if condition that the actual expression parser identifies as
built-in signed lt with one bare lexical Int local and one literal can
refine facts. The condition is still evaluated exactly once through the
existing emitter. Parser provenance records the direct atom's kind and
slot/literal, only at the root condition's exact parser depth; calls,
projections, computed expressions, parameters, comparisons as operands and
other roots do not supply this descriptor. Both-local, both-literal and
other comparison shapes remain outside the refinement rule.

For lt(local,k), the true edge intersects the interval with
x <= k-1 and the false with x >= k; transpose uses x >= k+1 and x <= k.
Signed extrema are tested before computing k±1, so impossible intersections
mark unreachable instead of overflowing proof arithmetic. The two existing
if snapshot records additionally preserve the descriptor and pre/then
normal reachability (cells 292..296 and 3588..3592), restoring prestate
before the else proof. Compiler metadata cells 29..38 carry atom provenance,
root depth, descriptor and current reachability.

Only an explicit runtime abort call or an impossible proved interval
intersection marks a normal path unreachable; runtime.asm abortRun
terminates via ExitProcess (maps status zero to one). Unknown user arts
are never inferred nonreturning, and no arithmetic overflow, fuel or I/O
failure is used as a terminal-flow proof. At join, hull both normal
paths, copy sole surviving normal path, or mark no normal path; guards
remain on unreachable emitted operations. Capacity fallback conservatively
clears all intervals and marks reachable. While has no induction or
condition refinement: clear mutable facts before condition as before,
and clear all facts with reachable fallback after the loop because
zero iterations may occur, including immutable facts refined only inside
the body. No effects, branch choice, checks on unproved operations,
runtime wrappers or fuel ticks are skipped or reordered.

The additional independent BigInt source/CFG witness models direct atom
provenance, guarded signed intersections, explicit abort reachability,
normal-path joins and zero-iteration fallback; it verifies actual decoded
arithmetic sites and direct call destinations. Focused fixtures include
both operand orientations, signed extrema, impossible arms, nested aborts,
unknown calls, complex/effectful conditions, one condition evaluation,
snapshot exhaustion and zero-loop terminal bodies. This does not infer
loop invariants, speculate both arms, or change legacy grammar/emission.

## Single and paired Int fields

    system form Point(x:Int)
    art twice(p:Point)->Int { bind y=p.x return add(y,y) }
    return twice(generate Point(21))

Declare up to 32 nominal forms with one or two distinct Int fields.
Both layouts occupy one eight-byte argument slot. A single field uses
EAX. A pair packs the first Int32 into the low half and the second into
the high half of RAX. Parameter forwarding loads the full 64-bit slot.
Projection selects the low half through EAX or shifts the high half down
32 bits. Both yield the original signed Int32 bit pattern. Constructor
arguments run left to right even if only one field is selected. Only Int
values may initialize locals. Form results and nested field types remain
unsupported. See fixtures/FORMS.md for signature and cell assignments.

## Emitter transition

PR 41 emits unguarded code. When using that prior, -TransitionEmitter
first compiles the new source with the old emitter and records its distinct
raw, COFF and executable hashes. This transition compiler emits guarded
stage 2. Stage 2 emits guarded stage 3. Compare only these last two for
equality. With a prior already using the guarded emitter, omit the switch.
Older unguarded executables remain unchanged. See depth.json and frames.json
in fixtures for independent parser nesting and run-time call boundaries.

## Normal rebuild

Start from a trusted native compiler, packer, fixed runtime.obj and x64
MSVC linker and SDK import library. Verify hashes against loop-build.txt
for the recorded toolchain. Clear inherited LINK, _LINK_ and ML options.
Use Windows PowerShell from the repository root with absolute paths.
Set $prior, $packer, $runtime, $link and $lib to those five files.

    ./bootstrap/rebuild.ps1 -Prior $prior -Packer $packer -Runtime $runtime -Linker $link -Library $lib

Start with the verified PR 45 native tools. Use separate fresh directories
for rebuild and replay. Omit seed.js and runtime assembly from the input
copies. After both compiler and packer stage comparisons pass, use the
new stage3.exe and pack3.exe for verification. Require the original 22
outcomes per stage, mutation exit 4 with byte 41, 15 parameter cases,
14 direct-root cases and all 39 overlap rows per stage. The historical
hashes below identify prior tools only. Capture new hashes and the parent
exit separately. See loop-build.txt and loop-partial.txt for the incomplete replay.

Set $dir to the fresh printed directory. The driver builds stage2 with the prior guarded compiler, builds pack2 with stage2, then builds stage3 and pack3
with the new tools. It compares SHA256 separately for raw code, objects
and linked executables. Every compilation reads source bytes from stdin
and writes raw position-independent x64 on stdout. The packer converts
those bytes to COFF. Only successful outputs advance. PowerShell drives
processes and checks files. No JS, Rust, C compiler or assembler runs here.
The native rebuild needs only guard.ps1, rebuild.ps1 and both Runelle
sources alongside the declared binaries. See PACK.md and runtime/README.md
for the blob entry, service table and one-time tool preparation.

    ./bootstrap/check-pack.ps1 -Packer "$dir/pack3.exe"
    powershell.exe -NoProfile -File bootstrap/verify.ps1 -Prior "$dir/stage3.exe" -NativeDir $dir -Linker $link -Library $lib

Require exit 0 and Complete full replay in status.log. Keep replay.log
private as it includes machine paths. The native verifier also needs
fixtures, verify.ps1 and check-r14.ps1. Omitting NativeDir selects the older PowerShell
packaging and assembly route. Omitting Prior as well runs the initial
trusted-source JS seed compiler. The seed performs direct emission and
assumes well-formed compiler input. It is unsuitable for validation.
Always discard failed output. The drivers retain fresh private workspaces.

## Language and implementation

    system
    art twice()->Int { return mul(get(0),2) }
    art main()->Int { put(0,21) return write(twice()) }

This writes byte 42. Declare arts before use. Self calls are possible. Bodies contain expression
statements, while condition { statements }, and if condition { statements }
else { statements }, then one final return expression. No semicolons.
Conditions use nonzero Int. Names use one to six lowercase ASCII letters.
Calls evaluate left to right. Signed decimal literals, checked add/sub/mul,
eq/lt returning 0 or 1, band and logical shr (low five count bits) operate
on Int32. read returns -1 at EOF. write accepts 0..255. get and put access
zero-initialized indexed cells. Writes return zero. abort exits immediately.

Compiler cells 0..16 hold scanner and emission state, 100..227 a bounded
parse stack, 300..1323 and 1400..2423 name and code tables, 4096 onward
buffered code. Names encode letters 1..26 base 32 plus 256. Token 0
starts a decimal, 255 means Int and -1 means EOF. Source is capped at
65536 bytes, with 1024 declarations and 128 saved parser entries. The
compiler patches relative jumps and calls and emits only after full parse.
Syntax failure exits 2 with empty output. Generated bounds failures exit 2,
checked overflow and I/O failure exit 3. Interpret statuses by phase.

This is self-hosting for this compiler profile. Full language work includes locals, distinct Bool checking, aggregate
types, modules, precise diagnostics and a bounded execution model. The
native profile uses direct code generation without the scalar IR verifier.

## Completed traced loop replay

See loop-replay.txt for staged byte hashes and selected results. The compiler,
packer, decoder and case inputs are from 0bf59e54. Local driver dc182e0
instrumented guard, rebuild and verify with phase timing and aggregate CPU
deltas at existing checks. Those scripts stayed local. This run establishes
coverage with tracing enabled. Timing and CPU load can differ without it.

Three earlier attempts stopped at CPU readings of 100%, 99% and 91% before
overlap1, params5 and combined9 respectively. Their cause remains unknown.
Before the fresh launch the operator corrected the hash lookup to use the
previous stage output instead of its predecessor and supplied explicit
Select-String path arguments. Neither error started a build. The fresh run
used the stage and pack executable hashes in loop-build.txt as prior tools.
Peak sampled load was 61%. No thresholds changed or cases resumed.

Both stages completed 264 manifest cases each, including 25 loop and 39
overlap cases, plus the failed read. All four dialect pairs matched on
both stages. All 16 inert controls were rejected. The mutant exited 4
after byte 41. Compiler and packer raw, COFF and PE pairs matched.

## Partial loop evidence at 045d05b

The seed-free build and inert controls exited 0. Compiler and packer
matched raw, COFF and PE pairs. The verifier exited 1 when the CPU guard
reported 100 percent before overlap. Each stage completed 225 manifest
rows and the failed-read case, including all 25 loop fixtures. Loop 12
decoded both tick sites and all four R13/R14 service wrappers. Mutation
returned 4 after byte 41. The 39 overlap rows and dialect comparisons
were outstanding at that stop. See the separate completed replay above.

## Historical paired field evidence at 426d96d

Both parents exited 0. Compiler and packer outputs matched across stages
for raw, COFF and PE. Each stage passed 240 cases. Forms row 23 changed
from compile rejection to status 0. Rows 30..48 cover paired layouts,
including the left and right faults in rows 36 and 37 (only 36 wrote 41).
Halves rows 1..4 returned MIN, MAX, MIN, MAX through nested forwarding.
Row 5 selected the 32nd nominal type and returned 42. Pressure, mutation
and register checks remained active. See paired-build.txt and paired-replay.txt.

## Historical R14 and pressure evidence at 99039cd

Both stages passed 216 cases. Each decoded 7608 instruction groups with
1500 valid direct targets. The returning service counts were read 1,
write 1, get 127 and put 229. Pressure cases returned 42 with byte 2a
and 5 with empty output. Compiler and packer raw, COFF and PE pairs
matched. The mutation exited 4 after byte 41. All three parent exits were 0.

    ./bootstrap/check-r14-controls.ps1 -Directory $dir

Run the controls on the rebuild output. They first check the originals
in a fresh copy, then alter only inert copies and require eight specific
rejections per stage. See r14-controls.txt, r14-build.txt and r14-replay.txt.

## Historical statement projection replay

Before the fix, both guarded stages rejected a statement beginning with
bind.x while the identical p.x case returned 42. See projection-before.txt.
Cell 44 now replays the consumed name before either a call or a dot.
In forms.json rows 3 and 4 both returned 42. Rows 5 and 6 both rejected
unknown fields with empty compiler output. Row 28 combined a projection,
a call named bind and a declaration, wrote byte 41 and returned 42.
Row 29 rejected a projection on an Int local.

At 0cefb85 the build and separate replay exited 0. Each stage passed
214 expectations. Raw code, COFF and PE matched across both compiler
and packer generations. The mutation still returned 4 after byte 41.
See projection-build.txt and projection-replay.txt.

## Historical guarded stage evidence

At a0d1cc2 the build and separate replay exited 0. The compiler and
packer matched guarded raw, COFF and PE pairs. Both stages met 208 cases,
including all 198 earlier cases and the mutation check alongside them.
Parser depth 128 succeeded and 129 rejected before emission. Two sibling
512-call chains returned 84 together. Attempt 513 exited 5, including with
locals, typed arguments and service calls. The 4096 shallow calls returned
42. Both compiler blobs contained push R14 and pop R14 around each of
read, write, get and put. See depth-build.txt and depth-replay.txt.

## Historical classic and comparison evidence

At 8f6a6c6 both parent exits were 0. Each stage met 198 expectations
including 156 earlier rows, 19 comparison cases, 18 classic cases and
five header and initializer guards. Combined row 5 changed from status
1 to rejection with no blob. Both overlap result rows rejected, including
system row 28 which previously returned 0. Four classic rows newly
succeeded. Their value, typed, swapped and nested artifacts matched
system raw bytes, COFF and PE on both stages. No other prior expectation
changed. The compiler and packer matched across stages and the overflow
mutation returned 4 after byte 41. The historical manifests stay intact.

## Historical forms and bindings evidence

The build at a4e156a and replay at 40e2d0d both exited 0. The compiler
and packer matched across stages for raw code, COFF and PE. Both stages
met 156 expectations each, the previous 90 plus 23 forms, 20 locals and
23 combined. Three overlap rejections became successes, system Point
42, changed Point 40 and system local 42. The requested Point program
is combined row 1. Row 5 still returned 1 and overlap row 28 returned 0
despite both returning a comparison from an Int helper. These are known
divergences. The overflow mutation returned 4 after byte 41.

## Historical typed native evidence at de882113

Both parent processes observed exit 0. Fresh input directories contained
the driver scripts, fixtures and Runelle sources without the seed or runtime
assembly. The first build used the PR 38 stage3 compiler. Its output became
the prior compiler for a separate full replay. The recorded hashes cover
the fixed runtime object, packer, SDK import library, linker and compiler.
Both builds matched raw, COFF and PE stage pairs on this Windows toolchain.

Each replay stage met 90 profile expectations, including 22 original
cases, 15 parameter cases, 14 direct cases and 39 overlap rows. Changing
the compiler overflow status produced exit 4 after output byte 41.

Of the 39 rows, seven supported programs produced the expected values or
bytes, including swapped subtraction at -42. Fourteen unsupported inputs
were rejected (all pure/classic, system choose, point and changed, and
all four extension rows). Another 17 rejected inputs were the two malformed
native programs and 15 reject rows. Some fail at unsupported syntax before
the underlying semantic error. The remaining row, reject/system/result,
compiled and returned 0 on both stages. This is the known Int comparison
divergence from the pure language. No unexpected profile outcomes occurred.
Comparison to PR 37 uses the independent matrix, without rerunning PR 37.

## Historical PR 38 evidence only

Initial seed Node 22.23.4, ml64 and link 14.51.36246.0, x64 SDK 10.0.26100.0.
The first working-tree compiler and seed used mixed line endings, SHA256
F53F17BB12FB68BDE02A872251836CF339BEE0877E094AA67941B227DB81BB94 and
57DA677DF9DFBE35D9D9837E686863BFEB532B3E63B15D0A469E56A509A7D8C6.
The committed sources use LF. baseline.txt records the later 211bb8b
seed-free replay using the original native compiler and assembly route.
Hash order is compiler source, prior PE, two raw stages, two packaged stages.
Historical logs do not establish parent exit status.

The isolated native rebuild used the fixed runtime object assembled from
runtime/runtime.asm and the Runelle packer bootstrapped via package.ps1.
Compiler and packer stage pairs matched separately (native-build.txt).
Pack inputs of 0, 1, 1048572 and 1048573 bytes returned 4, 0, 0 and 5.
Successful objects matched independent header, payload and symbol checks.
Failures emitted zero bytes. The fresh native-replay.txt records a separate
parent-observed run without seed or runtime assembly sources in its input
directory. Each stage passed 17 original cases, four strict cases and a
read from a write-only handle. The changed compiler emits overflow exit 4
instead of 3 and the mutant program preserved prefix 41. Equality applies
to these inputs and tools only.
