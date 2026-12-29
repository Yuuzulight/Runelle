# Scalar constants in the pure interpreter

[Offset example](examples/constants/offset.runelle) uses a forward reference,
a checked multiplication and a boolean condition. The expected result of
`node cli.js run examples/constants/offset.runelle` is 96.

Write `const stride:Int = mul(words,4);` after imports and before data types
or functions. The type and semicolon are required. Names are private to
each source unit. Imports, types, functions, parameters and match bindings
cannot reuse a constant name in that unit.

## Evaluation

The checker collects headers before checking expressions. Each reference
uses the declared type. Initializers accept Int and Bool literals, references
to constants in the same unit, add, sub, mul, div, lt, eq, not and lazy if.
There are no calls to user functions, loops, aggregate operations, byte reads,
host callbacks, file reads or network requests in constant evaluation.

The checker visits dependencies in source order, rejects cycles even through
unselected branches, then evaluates each declaration once in dependency order.
Unused declarations must also succeed. Both branches must type-check. Only
the selected branch of an initializer can raise an arithmetic fault, although
a separately declared dependency is always evaluated in its own right.

Arithmetic uses the interpreter's signed 32-bit checks and truncating division.
Each use in runtime code costs one literal visit. The initializer consumes
none of the program's 10000 runtime fuel units or collection slots.

## Bounds and diagnostics

Each unit allows 32 declarations and 256 initializer expression nodes in
total, counting references and unselected branches. A reference reads a
previously computed literal without expanding its initializer. With no
calls or loops, the number of evaluated initializer nodes is bounded by
the static count. Existing source, module and expression depth limits apply.

- ConstantLimit signals excess declarations or nodes. ConstantCycle reports
  the dependency that closes a cycle.
- ConstantType rejects a non-scalar declaration or mismatched result.
  Existing Type, Range, Duplicate, Unknown and Syntax diagnostics still apply.
- ConstantEffect rejects `repeat` in every initializer, even for zero
  iterations or in an unselected branch. It also rejects user-defined
  function calls and byte input operations.
  ConstantOverflow and ConstantDivision identify the faulting declaration.
- Scalar proof search, replay and the shared scalar emitter (`emitPure`)
  reject otherwise valid standalone constant programs with
  `UnsupportedConstants` in the default APIs. Module sources and importing entries retain
  `UnsupportedModules`.
- The separate job entry points `emitRust` and `compileWasm` reject the
  pure `program` grammar with `Syntax` before compilation. Runtime constants
  carry no proof guarantee.

The focused fixtures are in constants.test.js. Open work includes exporting
constants, aggregate values, bounded user-function evaluation and proof rules.
The separate experimental API-only compiled literal profile is documented in
[COMPILED_CONSTANTS_EXPERIMENT.md](COMPILED_CONSTANTS_EXPERIMENT.md).
