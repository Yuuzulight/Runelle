# Calling an imported scalar function in memory

An ordinary Runelle program still has a parameterless entry. A trusted host can
use this opt-in experiment to call the exact function named by a checked example
call. The program and its example arguments stay intact. Run from the checkout
root with Node 24.

```js
const {bindModule16} = require('./compiler/experimental/typed-wasm');
const {entry,libs} = require('./compiler/experimental/module-call/cases').quote;
const quote = bindModule16(entry,libs); // program import Billing.quote return quote(2,1,false)
for (const args of [[2,1,false],[2147483647,0,true],[2147483647,0,false]]) {
  const observation = quote(args);
  console.log(observation >> 16n, observation & 65535n);
}
```

The same Wasm instance returns 13 with 9989 fuel, Division (2147483649)
with 9994, then Overflow (2147483648) with 9992. The flag selects which
calculation runs first. The packed result follows the existing private Wasm
observation convention. Bool results use 0 or 1. Limit is 2147483650.

## Selection and cost

- Check the complete [module graph](../module-graph/MODULE16.md) first,
  including the program entry, unreachable code, 16 functions and 12 active
  frames. Require a single explicit import or access followed immediately by
  a direct return call with one to three constant arguments. Select the
  validated call target from the plan. No supplied index, plan, signature,
  local wrapper, contract, aggregate, argument computation or extra work.
- Pass ordinary trusted arrays of signed 32-bit integers and JS booleans
  matching the selected parameter types. Each slot must be its own data
  property. Supply an optional integer budget from 0 through 10000, default
  10000. Reject invalid inputs before entering the helper. No JS coercion of
  strings or numeric Bool substitutes. This assumes a trusted JS host.
- Charge the function body and all nested work exactly as the typed evaluator
  does with fnIndex and args. Host values are already evaluated. Running the
  original program also charges one call and one visit per literal. The
  ordinary execute and observe exports keep that cost and their original bytes.
  Only the private bound instance selects the helper as its sole export.
  The host gets a checked closure.

## Replay

    node --test compiler/experimental/module-call/call.test.js
    node compiler/experimental/module-call/proof.js --linux-x64

The second command needs trusted Linux x64, GNU binutils, cc and an executable
/tmp. It takes no sources or artifacts. For each graph it checks the emitted ELF
against independently assembled typed IR, derives the function offset from the
matching reference symbol and links the unchanged compiler object. A test-only
assembly caller uses the [private slot convention](../typed-slots/CALLS.md).
It tests carry before sign extension. The replay checks both linked functions
byte for byte including the relative call destination before running the trusted
driver. The driver loads synthetic values at runtime from volatile rows and
calls the same helper repeatedly. No result or fuel expectation enters the
driver. This offset check is specific to the validated layout and grants no
public native symbol or stable ABI for helpers.

Three graphs cover 286 observations per backend, including exact fuel cuts,
signed boundaries, opposite first faults, a 16-function graph with 12 frames,
and a Bool-controlled fanout costing 22964 visits followed by a cheap call.
Compare against independent arithmetic and visit counts, the source interpreter
at full fuel, typed evaluation at every sampled budget, and reversed library
order. The Linux test pins the concatenated ordinary Wasm and ELF output pairs
for the original 40 plus 33 graphs from #354 at 3d8045377e1a58205475418b25f7d98d79e07cbc.

The [standalone input boundary](../module-graph/INPUT_BOUNDARY.md) still
applies. No argv, stdin, file input, Bytes transport, package resolution or
new host effect is available to the program. The unchanged file-driven
parcel source still requires a separate checked Bytes path.
