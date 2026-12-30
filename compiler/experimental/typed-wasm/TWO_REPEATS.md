# Two repeat sites in direct Wasm

From a trusted checkout root with Node 24, emit a module using the explicit experimental option. The compiler only reads checked source and writes Wasm bytes.

    out=$(mktemp)
    echo 'system art s(x:Int,i:Int)->Int{return add(x,i)} art outer(x:Int,i:Int)->Int{return repeat(i,x,s)} return repeat(5,10,outer)' | node compiler/experimental/typed-wasm/source.js wasm32-unknown-unknown --two-repeats --optimize > "$out"

The optional --optimize follows --two-repeats. The in-process API is twoRepeats.compileSource(source,target,optimize) or twoRepeats.compileTyped(module,target) from compiler/experimental/typed-wasm. Both use target wasm32-unknown-unknown and the existing execute and observe ABI. The example returns 20 and spends 48 fuel units at the full budget. The default Wasm API and command, Linux and Windows compilers retain their previous one-entry-site admission rule.

## Scope and safety

[TYPED_IR.md](../../../TYPED_IR.md) specifies repeat per instruction. runelle/pure.js accepts an Int count and a typed seed T with an earlier step (T, Int) returning T. ir/validator.js checks that signature, lexical scope, earlier targets and at least one local unit of minimum path cost per function. ir/evaluator.js applies the instruction charge and uses one shared budget across all calls and iterations. The source converter materializes count and seed work first. No language, optimizer, validation or interpreter rule is changed.

The new planner counts at most two static repeat instructions across the complete module, including both conditional arms and unused helpers, before and after optimization. This is a compiler limit. It allows siblings, an earlier result used as count or seed, or a helper that repeats from inside another step. A site in a helper may run multiple times. A third site is rejected, including in a dead branch.

A count or seed expression finishes before its consumer starts. Each loop resets its accumulator and zero-based index. Finished values occupy separate immutable SSA locals. True nesting runs through a direct call, whose Wasm activation has distinct scratch locals. Every call or repeat edge goes to an earlier function, so no path can revisit a function. At most two repeat loops are simultaneously active, with at most eight typed frames. Each successful step consumes at least one local fuel unit, so the 10,000-unit budget permits at most 9,999 completed steps in a successful program including nested work. The entry itself costs at least one. A failing charge clears remaining fuel. A range error preserves the remaining budget. No synthetic iteration charge is added.

All other bounds in [README.md](README.md) apply. No dynamic calls, recursion, effects, aggregate values, host imports or general loop syntax are admitted.

## Replay

    node --test compiler/experimental/typed-wasm/*.test.js
    node compiler/experimental/typed-wasm/pair-proof.js

The proof passes 22 checked source fixtures through the real stdin command in both modes. It compares deterministically rebuilt modules, empty imports, hosted full-budget results, hand-counted fuel use and actual V8 observations against the original and optimized typed interpreters at 70 budgets. Each trace digest covers ordered little-endian packed i64 observations. Tests include malformed IR, a third site in unselected code, a shared result with explicit charges and an ordered digest of all 68 ordinary and optimized historical modules from #250. Execution on other engines is unverified.
