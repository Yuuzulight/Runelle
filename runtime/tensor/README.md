# CPU tensor operations

Use the JavaScript library through `require('./runtime/tensor')` from the
repository root. Tensors own private row-major storage. Construction copies
the data and checks the dtype and shape. Shapes have zero to four axes and
each dimension is positive. A rank-zero tensor has one element.

## Batched matrix multiplication

`batchedMatmul(a, b, {broadcast, maxElements, maxFuel})` multiplies each matrix by
its counterpart at the same leading coordinates. The options object may be omitted.

| Left shape | Right shape | Result |
| --- | --- | --- |
| [B, M, K] | [B, K, N] | [B, M, N] |
| [B, H, M, K] | [B, H, K, N] | [B, H, M, N] |

By default all leading axes must match exactly. There is no implicit
transpose. Use `matmul` for two rank-2 matrices. For example, these two
independent score matrices classify one row each. The first row has a tie.

```js
const { Tensor, batchedMatmul, reduce } = require('./runtime/tensor');
const rows = Tensor.from([2, 1, 1, 3], [2, 1, 2]);
const weights = Tensor.from([
  1, 0, 1, 0, 1, 0,
  1, 0, 0, 0, 1, 0,
], [2, 2, 3]);
const scores = batchedMatmul(rows, weights);
console.log(scores.toArray()); // [2, 1, 2, 1, 3, 0]
console.log(reduce(scores, 'argmax', {axis: 2}).toArray()); // [0, 1]
```

### Sharing matrices across batches

Set `broadcast: true` to align the leading axes from the right. A missing
axis or an axis of size one reuses the same matrix at each output position.
Other paired dimensions must match. Either input may be rank 2 if the
other is rank 3 or 4. Two rank-2 inputs still require `matmul`. The final
two axes never broadcast and the two K dimensions must be identical.

| Left shape | Right shape | Result with broadcasting |
| --- | --- | --- |
| [2, 3, 4, 5] | [5, 6] | [2, 3, 4, 6] |
| [2, 3, 4, 5] | [3, 5, 6] | [2, 3, 4, 6] |
| [2, 1, 4, 5] | [1, 3, 5, 6] | [2, 3, 4, 6] |
| [2, 3, 4, 5] | [2, 5, 6] | ShapeMismatch |

For example, reuse one weight matrix for the two rows above.

```js
const shared = Tensor.from([1, 0, 0, 1, 1, 1], [2, 3]);
const both = batchedMatmul(rows, shared, {broadcast: true});
console.log(both.shape); // [2, 1, 3]
console.log(both.toArray()); // [3, 1, 1, 4, 3, 3]
```

The flag must be an own boolean option when supplied. Non-boolean values
raise `DimensionError`. An omitted or inherited flag keeps strict matching.
Limits apply to the full expanded result even when the input is reused.

### Arithmetic and limits

The result is a fresh tensor with the same dtype as both inputs. The
runtime checks operands, shape compatibility, output element cap and fuel
before allocating the numeric output. It visits batches in row-major
order, then rows, columns and increasing K indices. Each product is checked
before addition. An intermediate i32 overflow raises `Overflow` even if
later terms would cancel it. An infinite f64 product or sum raises
`NonFinite`. No partial tensor is returned.

The output cap defaults to 4096 elements and can be raised to 65536.
Previous input allocations retain their own limits. A multiply and add
together cost one fuel unit. Required fuel is the output element count
times K. The default and maximum are 1000000. The kernel uses one output
array plus the constructor's private copy, at most 512 KiB total for i32
or 1 MiB for f64 numeric storage, excluding inputs and JS object overhead.
No per-batch matrix copies are made.

Run `node --test runtime/tensor/*.test.js` from the repository root.
Coverage is for the JavaScript CPU library. No GPU execution, language
syntax or compiler lowering is involved.
