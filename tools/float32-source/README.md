# Experimental Float32 source profile

This standalone CPU tool checks and invokes one exported function from a
Runelle library. It uses the existing pure tokenizer, Fault diagnostics and
checked Float32 arithmetic library. The profile is selected only by running
this tool. The normal compiler and CLI remain unchanged.

## Try it

From the repository root with Node 22 or later run

```sh
node tools/float32-source check tools/float32-source/projection.runelle
node tools/float32-source run tools/float32-source/projection.runelle 3fc00000 40000000 bf000000
node --test tools/float32-source/source.test.js tests/m8-types.test.js
```

The first command prints `OK`. The second invokes the following source
with 1.5, 2 and −0.5 and prints `40200000`, the binary32 bits of 2.5.

```
domain projection
export art score(x: Float32, weight: Float32, bias: Float32) -> Float32 {
  return add(mul(x, weight), bias)
}
```

Each argument is exactly eight hexadecimal digits in most-significant
digit first order. Bind arguments by declaration order. The result is
one lowercase eight-digit word. The CLI supplies values directly to the
export so there is no new source literal or implicit Int conversion.

To verify the default boundary, use the ordinary module checker.

```sh
node cli.js check-modules tools/float32-source/import.runelle tools/float32-source/projection.runelle
```

Expect exit 1 and `Type projection line 2`. The importer references the
export but never invokes it. The default resolver rejects the declaration
itself. Only the isolated profile recognizes Float32 in these type slots.

## Accepted subset and diagnostics

* One classic `module` with `export fn`, or one themed `domain` with
  `export art` or `export fn`. Keep the original identifier spellings.
  The themed permission checks still apply.
* One to sixteen distinct parameters. Every parameter and the return
  annotation must be `Float32`. A different annotation, including
  `Float64` or `Int`, gives `UnsupportedType line N` at that annotation.
* The body returns a parameter or nested binary calls to `add` and
  `mul`. An unsupported operator, literal or unresolved name gives
  `UnsupportedExpression line N`. No imports, extra declarations,
  contracts, recursion or effects. Trailing tokens give `TrailingSource`.
* Regular UTF-8 source file up to 8192 bytes. The tokenizer also enforces
  its 8192 UTF-16 unit bound. Expression depth is at most 32 with root
  depth one, and the function may contain at most 256 arithmetic calls.
* The whole source is resolved before argument checks. Wrong argument
  count gives `Arity`, malformed bits give `InvalidBits`. On failure
  the CLI exits 1 with one stderr diagnostic and empty stdout.

## Execution contract

The private resolver binds parameter names to slots. Each call appends
one Float32 result slot after resolving its left and right operands.
A checked function closes over those instructions. The JS entry point
`resolve(source).invoke(words)` returns an unsigned 32-bit result word.
It accepts no external instruction stream. This is a CPU interpreter
experiment with no production IR, native or Wasm lowering.

All arguments, even unused ones, are decoded left to right before arithmetic.
Use the existing reject policy. NaNs produce `FloatNaN`. Either infinity
produces `FloatInfinity`. Normalize negative zero to positive zero at
input and after each operation. Each multiply and add rounds separately
to IEEE 754 binary32, nearest with ties to even and gradual underflow.
Never fuse or reorder. A rounded infinity fails immediately with
`FloatInfinity line N` at the operator, even if later addition would cancel
it. Input faults have no source line.

The independent test oracle represents values as exact integer multiples
of 2⁻¹⁴⁹ and binary searches adjacent representable magnitudes. It compares
integer distances and resolves midpoint ties by the low bit. Tests compare
exact words or faults for 2048 seeded synthetic triples and targeted
subnormal, overflow and non-fusion cases. They also change source operand
order and nesting to verify actual name binding.
