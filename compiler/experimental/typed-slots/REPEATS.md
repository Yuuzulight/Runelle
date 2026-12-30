# One bounded repeat in the entry function

From the trusted checkout root, the new private entry point accepts an ordinary checked Typed IR v1 module. Existing lowerSlots, compileSlots, lowerCalls and compileCalls retain their prior profiles.

    const { lower } = require('./compiler/scalar');
    const { fromScalarIR } = require('./ir/schema');
    const { lowerRepeats, compileRepeats } = require('./compiler/experimental/typed-slots');
    const source = 'program fn s(x:Int,i:Int)->Int{return add(x,i)} return repeat(5,0,s)';
    const mod = fromScalarIR(lower(source));
    const plan = lowerRepeats(mod);
    const {type,text} = compileRepeats(mod,'linux-x64');

## Checked schedule

The compiler validates the entire module and builds a fresh plan from it. It never accepts an external plan. The descriptor records the count and seed slot numbers, earlier step function index, own instruction cost and destination slot. Slot and frame tables carry their types. ir/validator.js requires Int count, seed and result of type T and step (T, Int) returning T. T can be Int or Bool. Scope and earlier-target checks apply even on untaken paths.

The prior [call limits](CALLS.md) still apply. At most one repeat instruction is allowed anywhere in the entry, counting both arms together. Helpers cannot contain one. This rules out nested repeats, including indirect nesting. No recursion, effects or unvalidated calls are admitted. The compiler refuses unsupported modules without running them.

SSA instructions retain their order. Evaluating count or seed can fault before checking the count range, even for zero or excessive counts. The instruction pays its own cost before using either slot. One unsigned comparison covers the inclusive signed range 0 through 10,000. A bad count returns Limit with remaining fuel intact. A failed charge returns Limit with zero remaining. The supported entry fuel domain is 0 through 10,000.

The index starts at zero. Two eight-byte outgoing stack words hold index and accumulator, with only their low 32 bits used. Each iteration calls a fresh step frame with accumulator then index. Step instructions alone consume iteration fuel, including any explicit charges. A fault returns through the existing carry path before updating either word. Success replaces the accumulator and advances the index once. The index cannot exceed 10,000. At zero count the original seed flows directly to the output. Only the final accumulator is stored to the immutable destination. The 16 bytes of outgoing words are within the previous 64-byte call allowance. The stack bound remains 1,592 bytes below incoming rsp. No frame accumulates across iterations.

Every successful step consumes at least one unit by validation, and the entry requires at least one local unit. Thus a fully successful run admits at most 9,999 completed steps with the supported budget. A typed fixture reaches that bound and returns index 9,998. The usual identity-step source conversion charges three units outside the loop and reaches 9,997. Count 10,000 is legal and can surface a step fault. It cannot complete successfully within that budget.

## Replay

    node --test compiler/experimental/typed-slots/*.test.js
    node compiler/experimental/typed-slots/linux-proof.js --repeats
    node compiler/experimental/typed-slots/linux-proof.js --calls

The new path accepts all 27 scalar-cases.js entries both before and after optimization. The eight gains are zero-based indices 1 (pick), 2 (seed fault), 3 (oversized count), 7 (sum), 14 (9,997), 15 (10,000), 16 (9,998) and 17 (negative). Other cases must produce identical bytes to compileCalls.

The repeat gate includes both versions of the eight and 15 additional cases. Each runs with 160 budgets covering 0 through 150, 255, 1,024, 5,000 and 9,995 through 10,000. The gate compares GNU as output derived directly from validated IR to the emitted bytes, checks relocation absence and checks final linked symbol bytes before executing trusted fixtures only. It compares raw value or first fault and remaining fuel against ir/evaluator.js. The separate call gate covers the earlier 34 modules. Ordered hashes pin those bodies and the original 28. No exhaustive budget or general-purpose native safety claim is made. This proof adds no CLI, public ABI, loader or platform support.
