# Private typed SSA slots

Start with [the cross-platform review and qualification matrix](REVIEW.md). The sections below describe the earlier single-function gate.

See [IMAGE.md](IMAGE.md) for the static Linux image builder and pinned qualification.

See [SOURCE.md](SOURCE.md) for the opt-in checked Linux source command.

See [WINDOWS.md](WINDOWS.md) for the separate Windows x64 object, PE checks and native ABI evidence.

See [REPEATS.md](REPEATS.md) for the opt-in single repeat extension to calls.
See [CALLS.md](CALLS.md) for the separate opt-in multi-function proof. This page describes the original single-function gate.

This is a separate Linux x64 experiment for Runelle Typed IR v1. It does not change source admission, the CLI, the existing array IR, the scalar encoder, the standalone optimizer, application ABI or any other adapter. The complete production gap described in SPEC_1_0.md remains open.

## Entry points

From the trusted checkout root with Node 24, the fixed checked-source path can be exercised as follows.

    const { lower } = require('./compiler/scalar');
    const { fromScalarIR } = require('./ir/schema');
    const { lowerSlots, compileSlots } = require('./compiler/experimental/typed-slots');
    const mod = fromScalarIR(lower('program return div(-13,4)'));
    const plan = lowerSlots(mod);
    const artifact = compileSlots(mod,'linux-x64');

The API takes trusted in-process plain module data. lowerSlots returns a fresh inspection plan. compileSlots revalidates the typed input and builds its own plan. It never accepts a plan, external image or arbitrary executable. Its text is a private function body only. No production CLI routes here.

    node --test compiler/experimental/typed-slots/slots.test.js
    node compiler/experimental/typed-slots/linux-proof.js

The second command takes no arguments. It requires Linux x64, GNU binutils and cc. It executes only its fixed fixtures after independent assembly, object and linked-byte checks. The first command does no native execution.

## Admission and scope

ir/validator.js validates the complete module first, including dead instructions and both arms. It checks names, types, progress, instruction costs, earlier-only calls, result types and scope. A function-wide definition set prevents duplicate names. Each arm inherits the current local scope, including captures, without leaking sibling or arm-only definitions. ir/evaluator.js charges each instruction before evaluation, evaluates only the selected arm and stores a new value for each definition.

The narrower adapter admits a single parameterless entry, at most 32 value definitions and 64 instructions total, with at most four nested ifs. Both arms count towards these static limits. The admitted operations are charge, const, copy, not, eq, lt, add, sub, mul, div and structured if with yield and return. Costs follow the existing validator, including zero for permitted operations and up to 10,000 for a single debit. Multi-function modules, parameters, calls, repeat, arbitrary jumps, cycles, mutable cells, external capabilities, aggregates and general memory aliasing are outside this profile. Unsupported shape or invalid data throws before a text result is returned. The source parser remains the authority for source features.

## Why slots preserve the schedule

* Each non-charge instruction has a distinct 32-bit slot. Children of an if are allocated before the joining result, in disjoint static ranges. In the emitted control flow the guard is charged and read first. Each arm is compiled with its own copy of the outer scope. Only one arm executes. Its yield loads the chosen word and the common continuation stores the result once. No legal path can read an uninitialized sibling slot.
* An operand always loads the previously computed word. A repeated reference never runs the definition again. A copy spends its own cost, reads its source and writes an independent word. There are no pointers, user-defined addresses or stores into an older live binding. SSA names never enter assembly text. Slots use fixed offsets −4 through −128 from rbp.
* Every executed step subtracts exactly its validated cost before touching operands. Zero-cost operations leave fuel unchanged. An unsigned borrow returns Limit with zero remaining. A failed arithmetic operation returns the first fault with its debit already spent. No unused instruction is eliminated, including an unused trapping definition or a charge after the returned value's definition.
* For a successfully completed prefix of a block, the invariant is that every visible binding has the evaluator's word in its assigned slot and edi equals the evaluator's remaining fuel. Charges and copies preserve the invariant directly. Signed comparison, checked add/sub/mul and division by a nonzero divisor other than the signed overflow case agree on i32 operands. Division tests zero and the minimum divided by −1 before idiv. A branch extends the invariant in its selected child and returns only the yielded word. The terminal load does not spend fuel. This is a scoped argument for the closed profile, not a machine-checked compiler proof.

## Qualification ABI and evidence

The SysV test leaf accepts a uint32 budget in edi, legal range 0 through 10,000. A larger budget is rejected as Limit. It returns two integer words in rax and rdx, equivalent to a C struct containing int64_t result and uint64_t remaining. Normal Int values are sign extended. Bool values are 0 or 1. Positive values 2147483648, 2147483649 and 2147483650 represent Overflow, Division and Limit respectively. rbp and rsp are restored and the body makes no calls. The production execute(void) ABI is different.

The native proof generates symbolic assembly directly from validated typed instructions, without reading the adapter's numeric plan. GNU as supplies encodings and branches. The harness compares every text byte, checks for no relocations, installs the adapter's bytes in the fixture object, links with a fixed C host and checks the final symbol extent and bytes before execution. The reference and adapter share a documented ABI and frame layout. ir/evaluator.js supplies an independent semantic oracle.

There are 12 dedicated modules and the original and optimized versions of the eight single-function corpus programs. Each of 28 bodies is invoked at all 10,001 supported budgets. The report compares result or first fault and remaining fuel for every invocation. Tests include a shared square and aliases, nested capture, both arm choices, hidden division, unused competing traps, two-tick constants, costs 127/128/10000, final charges, valid unusual identifiers and exact static ceilings. Negative tests exercise invalid references, sibling leaks, duplicate definitions, dead-arm errors, excess bounds and unsupported targets. No damaged images are launched.

No cross-platform runtime or speed claim is made. The next larger scope would require isolated per-call frames, typed parameter slots, a shared fuel counter, checked height and repeat semantics, plus an independent control-flow and ABI oracle. There is no automatic fallback from this adapter.
