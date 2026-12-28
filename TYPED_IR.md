# Runelle Typed Intermediate Representation

Normative specification for the Runelle Typed IR (`runelle-typed-ir/1`), its
deterministic validator, fuel-accounted reference evaluator, and legality rules
for semantics-preserving optimizations.

This specification builds directly on the Phase 3 pure scalar semantics in
`runelle/pure.js` and the Scalar IR v1 array format in `compiler/scalar.js`.
It introduces explicit SSA value bindings, structured lazy control flow,
explicit per-instruction fuel accounting, and closed schemas with zero
unchecked fields.

## 1. Types and Scalar Domain

| Type | Domain | Canonical Immediate Representation |
| --- | --- | --- |
| `Int` | Signed 32-bit two's-complement integer `[-2147483648, 2147483647]` | Exact JS integer satisfying `(v \| 0) === v` |
| `Bool` | Boolean truth value | Exact integer `0` (`false`) or `1` (`true`) |

No implicit conversions exist between `Int` and `Bool`. Values are immutable
scalars; there is no heap allocation, aliasing, or mutable state in scalar
Typed IR.

## 2. Module Schema (`runelle-typed-ir/1`)

Every object in a Typed IR module MUST be a plain object containing ONLY the
exact fields specified below. Any missing required field or extra unchecked
field MUST be rejected by validation.

```text
Module := {
  version: "runelle-typed-ir/1",
  entry: <int 0 .. functions.length - 1>,
  functions: [ Function, ... ]          // 1 .. 32768 functions
}

Function := {
  name: <identifier /^[A-Za-z_]\w*$/>,  // unique across module
  params: [ Param, ... ],               // 0 .. 16 params (entry MUST have 0)
  returnType: "Int" | "Bool",
  body: Block                           // terminator.kind MUST be "return"
}

Param := {
  name: <identifier /^[A-Za-z_]\w*$/>,  // unique within function params
  type: "Int" | "Bool"
}

Block := {
  instructions: [ Instruction, ... ],
  terminator: Terminator
}

Terminator :=
  | { kind: "return", value: <binding> }   // valid ONLY at Function.body
  | { kind: "yield",  value: <binding> }   // valid ONLY at if then/else blocks
```

## 3. Instruction Set

Every instruction defines at most one SSA binding `id` (`^[A-Za-z_]\w*$`) that
MUST be unique across its enclosing function (single static assignment). Every
instruction carries an explicit integer `cost` in `[0, 10000]` (for `charge`,
`cost` MUST be in `[1, 10000]`).

| Opcode | Allowed Fields | Operand Types | Result Type | Trapping |
| --- | --- | --- | --- | --- |
| `charge` | `op, cost` | none | none | `Limit` |
| `const` | `op, id, type, value, cost` | none | `Int` or `Bool` | `Limit` |
| `param` | `op, id, type, index, cost` | none | `params[index].type` | `Limit` |
| `copy` | `op, id, type, src, cost` | `src: T` | `T` | `Limit` |
| `not` | `op, id, type, operand, cost` | `operand: Bool` | `Bool` | `Limit` |
| `lt`, `eq` | `op, id, type, lhs, rhs, cost` | `lhs: Int, rhs: Int` | `Bool` | `Limit` |
| `add`, `sub`, `mul` | `op, id, type, lhs, rhs, cost` | `lhs: Int, rhs: Int` | `Int` | `Limit`, `Overflow` |
| `div` | `op, id, type, lhs, rhs, cost` | `lhs: Int, rhs: Int` | `Int` | `Limit`, `Division`, `Overflow` |
| `if` | `op, id, type, cond, then, else, cost` | `cond: Bool`; `then, else: Block(T)` | `T` | `Limit` + chosen branch |
| `call` | `op, id, type, callee, args, cost` | `args` matching `functions[callee].params` | `functions[callee].returnType` | `Limit` + callee |
| `repeat` | `op, id, type, callee, count, seed, cost` | `count: Int, seed: T`; `callee: (T, Int) -> T` | `T` | `Limit` + callee |

## 4. Deterministic Validation Rules

`ir/validator.js` MUST enforce all of the following rules before evaluation,
optimization, or code generation:

1. **Closed schema (`EXTRA_FIELD`, `SCHEMA_ERROR`):** Reject non-plain objects,
   wrong `version`, unknown keys on any node, and empty or oversized tables.
2. **Unknown opcodes (`UNKNOWN_OPCODE`):** Reject any `op` outside Section 3.
3. **Strict typing (`TYPE_ERROR`):**
   - Reject unknown type names.
   - Verify immediate domains: `Int` constants satisfy `(v | 0) === v`; `Bool`
     constants are strictly `0` or `1`.
   - Verify `param.index` is in `[0, params.length - 1]` and matches
     `params[index].type`.
   - Verify every operand type matches the opcode signature and every `if`
     branch `yield` value matches `if.type`.
   - Verify every function `body.terminator.value` matches `returnType`.
4. **Lexical SSA dominance (`DANGLING_BINDING`, `DUPLICATE_BINDING`):**
   - Every referenced binding MUST be previously defined in the current block or
     an enclosing block along the lexical ancestor chain.
   - Bindings defined inside an `if` `then` or `else` block MUST NOT escape into
     the sibling branch or outer block.
   - Binding `id` values MUST NOT be redefined anywhere in the same function.
5. **Control-flow and call-graph well-formedness (`MISSING_RETURN`,
   `INVALID_CONTROL_FLOW`):**
   - Every function `body` MUST end with `{ kind: "return", value }`.
   - Every `if` `then` and `else` block MUST end with `{ kind: "yield", value }`.
   - `call` and `repeat` `callee` indices MUST satisfy `0 <= callee < fnIndex`,
     forbidding direct and mutual recursion by construction.
   - Entry function MUST have `params.length === 0`.
   - `repeat` `callee` MUST take exactly two parameters `[T, Int]` and return `T`.
6. **Bounds and termination progress (`FUEL_BUDGET_ERROR`):**
   - Cap functions at `32768`, total instructions at `65536`, arity at `16`,
     block nesting depth at `32`, and call-graph height at `64`.
   - Every `cost` MUST be an integer in `[0, 10000]`; `charge.cost` MUST be in
     `[1, 10000]`.
   - Every function body MUST have static minimum path fuel cost `>= 1` so no
     call or `repeat` iteration can make zero fuel progress.

## 5. Reference Evaluation Semantics

`ir/evaluator.js` executes a validated module deterministically from `entry`
with an explicit integer `fuel` budget (default `10000`):

1. **Fuel accounting:** Before executing any instruction `inst`, if
   `fuel < inst.cost`, remaining fuel is exhausted (`fuel = 0`) and evaluation
   halts immediately with fault `Limit`. Otherwise `fuel -= inst.cost`.
2. **Checked signed 32-bit arithmetic:**
   - `add`, `sub`, `mul` compute exact mathematical results using arbitrary
     precision; if the result is outside `[-2147483648, 2147483647]`, evaluation
     halts with `Overflow`.
   - `div` checks `rhs === 0` first (fault `Division`), then checks
     `lhs === -2147483648 && rhs === -1` (fault `Overflow`), and otherwise
     truncates toward zero (`Math.trunc(lhs / rhs) | 0`).
3. **Comparisons and negation:** `lt` returns `lhs < rhs ? 1 : 0`; `eq` returns
   `lhs === rhs ? 1 : 0`; `not` returns `1 - operand`.
4. **Lazy `if` semantics:** After checking `if.cost`, ONLY the `then` block
   executes when `cond === 1`, and ONLY the `else` block executes when
   `cond === 0`. Faults and fuel costs in the untaken branch are never observed.
5. **Calls and bounded `repeat`:**
   - `call` invokes `functions[callee]` with evaluated `args` on the shared
     `fuel` counter.
   - `repeat` validates `0 <= count <= 10000` (fault `Limit` otherwise), then
     invokes `functions[callee]` with `[acc, i]` for `i = 0 .. count - 1` on
     the shared `fuel` counter with no extra synthetic per-iteration charge.
6. **Lowering parity with Scalar IR v1:** Lowering an expression `op(a0, ..., an)`
   from `compiler/scalar.js` emits a pre-order `charge(1)` before lowering
   children, followed by the operation with `cost: 0` (leaves `const`/`param`
   emit directly with `cost: 1`). This guarantees exact parity of value, fault
   order, and remaining fuel against `runelle/pure.js` across every fuel budget.

## 6. Semantics-Preserving Optimization Legality Rules

An optimization transforming validated module `M` into validated module `M'` is
**legal** if and only if for every valid fuel budget `F >= 0` and every
reachable invocation of `entry`, `M` and `M'` produce the exact same outcome:
either identical return value and identical remaining fuel, or identical first
fault code (`Overflow`, `Division`, `Limit`).

### Permitted Transformations

1. **Constant folding (non-trapping only):**
   - `not`, `lt`, `eq` on known constant operands MAY fold to `const`, keeping
     the instruction's `cost`.
   - `add`, `sub`, `mul` on known `Int` constants MAY fold to `const` ONLY when
     the exact mathematical result lies within `[-2147483648, 2147483647]`.
   - `div` on known `Int` constants MAY fold to `const` ONLY when `rhs !== 0`
     and NOT (`lhs === -2147483648 && rhs === -1`).
2. **Dead-branch elimination:**
   - An `if` whose `cond` is a known `Bool` constant `1` or `0` MAY be replaced
     by its taken branch, discarding the untaken branch (even if the untaken
     branch contains trapping operations), while preserving `if.cost` before
     the spliced branch instructions.
3. **Copy propagation and dead pure-binding elimination:**
   - Uses of `v1 = copy v0` MAY be rewritten to `v0`.
   - Unused pure bindings (`const`, `param`, `copy`, `lt`, `eq`, `not`) MAY be
     removed ONLY if their `cost` is preserved in place (as `charge(cost)` when
     `cost > 0`, coalesced forward into an immediately following instruction,
     or coalesced backward into an immediately preceding pure instruction when
     `c1 + c2 <= 10000`, never crossing a trapping operation).

### Explicitly Forbidden Transformations

1. **Folding trapping operations:** NEVER fold `add`/`sub`/`mul` that overflow
   32-bit signed integers, NEVER fold `div(x, 0)`, and NEVER fold
   `div(-2147483648, -1)`.
2. **Dropping dead trapping operations:** NEVER remove unused `add`, `sub`,
   `mul`, `div`, `call`, `repeat`, or non-constant `if` instructions.
3. **Reordering trapping operations:** NEVER move any trapping operation past
   another trapping operation or across a control-flow boundary (e.g.
   `add(div(0, 0), add(2147483647, 1))` MUST remain `Division`, never
   `Overflow`).
4. **Hoisting or speculating branch code:** NEVER evaluate or hoist operations
   out of an `if` branch before its condition is known.
5. **Dropping or moving fuel charges past traps:** NEVER delete a positive fuel
   charge or move a fuel charge from before a trapping operation to after it.
