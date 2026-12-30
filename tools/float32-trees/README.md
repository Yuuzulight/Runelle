# Ordered Float32 trees in direct Wasm

This experimental CLI uses the existing [Float32 source resolver](../float32-source/README.md).
From the repository root, use Node with WebAssembly and BigInt (tested with
Node 24.22.3 on Linux x64). Use a binary-safe shell for redirection.

```sh
node tools/float32-trees run tools/float32-trees/projection.runelle 3f800000 40000000 40400000 40800000 bf800000
node tools/float32-trees emit tools/float32-trees/projection.runelle > projection.wasm
node --test tools/float32-trees/trees.test.js tools/float32-source/source.test.js tests/m8-types.test.js
```

The [example](projection.runelle) computes (1 × 3 + 2 × 4) + (−1).
Expect `41200000` (10.0) and a 547-byte module with SHA-256
`f29813386fc2699e46482e0b5c67af6fb33bf5f6d604c04246e191f4864c5822`.
The unchanged ordinary checker exits 1 with `Type projection line 2`.

```sh
node cli.js check-modules tools/float32-source/import.runelle tools/float32-trees/projection.runelle
```

## Bounds and order

* Use one regular UTF-8 source file up to 8192 bytes. The resolver checks
  one export with 1–16 Float32 parameters and a Float32 result. A leaf is
  a parameter. Either operand of add or mul may be any accepted subtree.
  Repeated, reordered and unused parameters are allowed. No literals,
  conversions, imported calls or other operators.
* The source depth limit is 32 including leaves, root at depth 1. This
  backend accepts 0–62 binary calls. The 63rd completed call gives TreeLimit
  within the resolver's own limits. This keeps the largest local index
  at 77 and the smallest fault status at −64, both single-byte LEBs.
  The decoder caps the entire module at 5120 bytes.
* After source checking, the CLI checks arity then every eight-digit hex
  word before dispatch. Arity and InvalidBits are framing errors. For
  well-formed words, the module rejects the first nonfinite input in
  declaration order, even for unused parameters. It inspects magnitude
  bits before floating arithmetic. Both signs of infinity and every NaN
  payload are refused.
* Evaluate the entire left subtree, then the right subtree, then the
  parent. Each call produces a fresh local. Each f32.add or f32.mul rounds
  once to IEEE binary32, nearest with ties to even and gradual underflow.
  Canonicalize either signed zero to +0 on input and after each call.
  Stop on the first nonfinite result, including overflow before cancellation.
  Finite add and multiply cannot produce NaN. No fusion, reassociation,
  fast-math, shared subexpression evaluation or JS arithmetic fallback.

## Binary contract and verification

The only export is run, with one i32 per parameter and one i64 return.
Use raw binary32 bits. A nonnegative result is the zero-extended 32-bit
word. −1 signals FloatNaN and −2 signals input FloatInfinity. For one-based
postorder operation k, −(2+k) signals FloatInfinity at that operation.
The CLI maps the position to the operator's source line, exits 1 and
prints only a stderr diagnostic on failure. Names, line numbers and
runtime inputs are absent from module bytes.

The emitter reduces checked calls at closing parentheses. Before V8
validation and compilation, a separate decoder walks the resolved source
recursively and checks all section lengths, canonical constants, locals,
operand indices, opcodes, guards, fault positions and the final return.
It permits no other sections, imports, start code, tables or memory.
The CLI never accepts supplied bytecode. Both passes share the source
resolver and tokenizer. The decoder is specific to this profile.

Tests render 128 distinct seeded trees with independent line tracking.
For 32 input sets per tree, the original interpreter and Wasm are checked
against an exact BigInt nearest-neighbor oracle evaluated on the original
generated tree. Multiplication by one or addition of zero isolates each
operation in the frozen oracle. Additional tests cover both nesting orders,
non-fusion, rounding ties, subnormals, first faults, limits and a one-bit
mutation at every byte position in the example. Mutations only reach the
decoder. Native backends remain limited to their existing fixed shapes.
