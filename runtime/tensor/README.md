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

## Reducing several axes together

Use `reduce(input, 'sum', {axis: [0, 2]})` or `reduce(input, 'max',
{axis: [0, 2]})` to combine several dimensions in one pass. For instance,
summarize two batches of two channels with two readings per channel.

```js
const { Tensor, reduce } = require('./runtime/tensor');
const readings = Tensor.from([1,2,3,4,5,6,7,8], [2,2,2], {dtype:'i32'});
const totals = reduce(readings, 'sum', {axis:[0,2]});
const peaks = reduce(readings, 'max', {axis:[2,0]});
console.log(totals.shape, totals.toArray()); // [2] [14, 22]
console.log(peaks.toArray()); // [6, 8]
```

The axis list is a nonempty set of distinct zero-based integers within
the input rank. The result is a fresh tensor with the input dtype. It
drops the selected axes and preserves the order of the others. Selecting
all axes returns a rank-zero tensor whose value is available through
`at()`. Omitting the axis still returns a number. Single integer axes
retain all previous operations. Lists only support sum and max. Other
operations, empty lists, duplicates and out-of-range axes raise
`DimensionError`. A scalar has no axis to select.

The runtime finishes each output in row-major order. Within an output
it visits the contributing source values in row-major order regardless
of axis list order. Sum starts at zero and checks every addition for
i32 overflow or a nonfinite f64 result. Max starts at the first value.
For example, summing [1e16, 1, -1e16, 1] together gives 1. Summing two
pairs first and then their rounded subtotals gives 0.

As with single-axis reduction, fuel costs one unit per input element.
The fuel check precedes axis validation. The output element cap applies
before arithmetic or numeric allocation. Offsets use at most four axes,
with no copies of input slices. The output and its private constructor
copy together use at most 512 KiB of i32 or 1 MiB of f64 numeric storage.

## Elementwise broadcasting

Use `{broadcast: true}` with `add`, `sub` or `mul` to reuse a tensor across
compatible dimensions. For example, scale and shift three channels for
every position and batch.

```js
const { Tensor, add, mul } = require('./runtime/tensor');
const x = Tensor.from([2,-1,3,4,0,5], [1,2,3]);
const factors = Tensor.vector([2,-1,3]);
const bias = Tensor.vector([1,5,-2]);
const scaled = mul(x, factors, {broadcast:true});
const result = add(scaled, bias, {broadcast:true});
console.log(result.shape);     // [1, 2, 3]
console.log(result.toArray()); // [5, 6, 7, 9, 5, 13]
```

By default both shapes must match exactly. The flag follows the same
own-boolean convention as `batchedMatmul`. For elementwise operations all
axes align from the right. Missing dimensions count as one. Each pair must
match or contain a one. The larger dimension determines the result size.
For example, [2,1,4,1] and [3,1,5] yield [2,3,4,5]. A rank-zero tensor
can be reused at every position. Both operands must be tensors of the
same dtype. Subtraction always computes left minus right.

Broadcasting reads the original private storage by stride, without
expanding either input. The full output shape must fit `maxElements`
(default 4096, maximum 65536). Fuel costs one unit per output element.
Both checks precede allocation and arithmetic in broadcast mode. The
first overflowing i32 or nonfinite f64 result in row-major order raises
`Overflow` or `NonFinite` respectively. Success returns a new immutable
tensor. The result buffer and constructor copy together occupy at most
512 KiB for i32 or 1 MiB for f64, excluding JS object overhead.

## Axis-wise softmax

Use `softmax(scores, {axis, maxElements, maxFuel})` to turn each slice of
finite f64 logits into probabilities. The result is a fresh immutable f64
tensor with the same shape. The options object is optional. The axis
defaults to the last dimension and must be one zero-based integer in range.
Scalars, null axes and axis lists raise `DimensionError`. An i32 tensor
raises `DTypeMismatch`. Construction rejects empty dimensions and nonfinite
inputs.

```js
const { Tensor, softmax, reduce } = require('./runtime/tensor');
const logits = Tensor.from([1000, 1001, 1002, -1000, -1000, -1000], [2, 3]);
const probabilities = softmax(logits, {axis: 1, maxFuel: 18});
console.log(reduce(probabilities, 'argmax', {axis: 1}).toArray()); // [2, 0]
```

Each slice takes three passes in increasing axis order. Find the maximum,
compute `Math.exp(x - maximum)` and accumulate with Kahan compensation,
then divide each weight by the sum. The maximum contributes one. Before
subtracting opposite-sign extremes the runtime directly assigns zero if
either magnitude exceeds 746, since the weight is then below half the
smallest f64 subnormal. Other small weights or probabilities may also round
to zero. Sums approximate one. Traversal is fixed, but JavaScript math
libraries can round exponentials differently across hosts. Compare with
tolerances when moving between engines.

The full shape must fit `maxElements` (default 4096, maximum 65536).
Fuel costs three units per element, including singleton slices. Both limits
are checked before numeric allocation. One temporary weight buffer doubles
as the normalized output before the constructor copies it. Together these
two buffers use at most 1 MiB, excluding the input and JS object overhead.

## Axis-wise layer normalization

`layerNorm(input, {epsilon, axis, maxElements, maxFuel})` returns a fresh
immutable f64 tensor of the same shape. For each slice along one axis it
computes `(x - mean) / sqrt(populationVariance + epsilon)`, dividing the
sum of squared deviations by the slice length. Singleton and constant
slices yield positive zeros. To apply learned scale and bias, use the
existing broadcast operations separately.

```js
const { Tensor, layerNorm, mul, add } = require('./runtime/tensor');
const input = Tensor.from([1, 3, 4, 4], [2, 2]);
const normalized = layerNorm(input, {axis: 1, epsilon: 1e-5, maxFuel: 16});
const scaled = mul(normalized, Tensor.vector([2, 4]), {broadcast: true});
const output = add(scaled, Tensor.vector([1, 3]), {broadcast: true});
console.log(output.toArray().map(x => x.toFixed(4))); // ['-1.0000', '7.0000', '1.0000', '3.0000']
```

Supply a positive finite f64 epsilon. Missing or nonnumeric epsilon and
non-f64 tensors raise `DTypeMismatch`. Nonfinite numbers raise `NonFinite`.
Nonpositive epsilon, scalars and invalid axes raise `DimensionError`.
The axis defaults to the last dimension and accepts one zero-based
integer. Tensor construction rejects empty dimensions.

The four passes visit each slice in increasing axis order. First find
the range. Shift same-sign values by the minimum before scaling to retain
small differences. For values spanning zero use zero as the origin to
avoid overflowing subtraction. Divide offsets by the larger of their
maximum magnitude and the square root of epsilon. Then compute the scaled
mean and centered population variance in separate passes using compensated
sums. Finally divide the centered values by the square root of the scaled
variance plus the squared ratio of the epsilon root to the scale.
This avoids squaring raw extremes. If the ratio rounds to zero, the
scaled range is at least one. Tiny terms can round away. Use numerical
tolerances for cross-host comparisons.

The shape must fit `maxElements` (4096 by default, at most 65536). Fuel
costs four units per element even for constant slices. Both checks precede
numeric allocation. One work buffer and the constructor copy together use
at most 1 MiB excluding input storage and JS overhead.

## Scaled dot-product attention

`scaledDotProductAttention(q, k, v, {causal, maxElements, maxFuel})` computes
attention independently for each batch and optional head. Omit the
options object or set `causal: false` for unmasked attention. Custom
masks, dropout, custom scaling, epsilon and broadcasting are
unsupported. All inputs must be finite f64 tensors. Let P be the shared
prefix [batch] or [batch, heads]. Every dimension must be positive.

| Tensor | Shape |
| --- | --- |
| Queries | [...P, M, D] |
| Keys | [...P, N, D] |
| Values | [...P, N, W] |
| Scores and probabilities | [...P, M, N] |
| Result | [...P, M, W] |

The example uses three queries, two keys and two value channels. The
middle query gives both keys equal weight. A separate reduction picks the
first channel on ties.

```js
const { Tensor, scaledDotProductAttention, reduce } = require('./runtime/tensor');
const q = Tensor.from([1, 0, -1], [1, 3, 1]);
const k = Tensor.from([1, -1], [1, 2, 1]);
const v = Tensor.from([4, 0, 0, 4], [1, 2, 2]);
const result = scaledDotProductAttention(q, k, v, {maxElements: 6, maxFuel: 44});
console.log(reduce(result, 'argmax', {axis: 2}).toArray()); // [0, 0, 1]
```

In unmasked mode the runtime transposes K, multiplies Q by the transposed keys, scales
each dot product by `1 / Math.sqrt(D)`, applies softmax along N, then
multiplies those probabilities by V. Both contractions use increasing
index order. Nonfinite products and sums raise `NonFinite` even if later
scaling or cancellation could have made the result finite. Softmax
handles finite extreme scores without an epsilon. Results are immutable.
Use tolerances across engines because math library rounding can differ.

`batchedTranspose(a, {maxElements, maxFuel})` is also available separately
for rank-3 and rank-4 i32 or f64 tensors. It swaps the last two axes,
copies each element once into a work buffer and returns a fresh tensor.
It costs one fuel unit per element. Rank-2 tensors retain `a.transpose()`.

### Attention limits

Let K, S and O denote the element counts of the keys, scores and result.
The runtime checks types, matching shapes, all input and intermediate
sizes and the complete fuel budget before numeric allocation. Mismatches
raise `DTypeMismatch` or `ShapeMismatch`. Unsupported options raise
`DimensionError`. The per-tensor cap defaults to 4096 and cannot exceed
65536. A score matrix or result over the cap raises `ElementLimit` even
when each input fits.

The five unmasked stages cost `K + S*D + S + 3*S + O*N` fuel altogether.
The default and maximum budget is 1,000,000. Insufficient fuel raises
`FuelExhausted`. The optional reduction in the example costs six additional
units under its own budget. Counting work buffers and constructor copies
even without garbage collection, attention allocates at most
`16 * (K + 3*S + O)` bytes of f64 storage, bounded by 5 MiB excluding
caller inputs and JS object overhead.

### Causal attention

Set the own boolean option `causal: true` for equal query and key lengths
M = N = L. Unequal lengths raise `ShapeMismatch`. Batch and head axes
still match exactly. A nonboolean flag or an explicit mask, including an
all-zero mask, raises `DimensionError`. Every row includes itself, so
fully masked rows cannot occur. Empty dimensions remain invalid.

```js
const { Tensor, scaledDotProductAttention } = require('./runtime/tensor');
const q = Tensor.zeros([1, 3, 1]);
const k = Tensor.ones([1, 3, 1]);
const v = Tensor.from([3, 9, 15], [1, 3, 1]);
const output = scaledDotProductAttention(q, k, v, {causal: true, maxFuel: 36});
console.log(output.toArray()); // [3, 6, 9]
```

Within each batch and head, row i visits only keys 0 through i. It
computes checked scaled dots in increasing key and feature order,
normalizes that prefix with the same stable softmax, then accumulates
each value channel in increasing key order. Future entries never enter
the dot products, peak, denominator or value sums. All inputs still
require finite f64 data. A visible overflow raises `NonFinite`.

The logical dense score shape must still fit the element cap. Let B be
the product of the batch and head dimensions. The exact fuel cost is
`B * L * (L + 1) / 2 * (D + 4 + W)` for the visible pairs. One reusable
row and two result buffers require `8 * (L + 2*O)` bytes of additional
f64 storage, excluding JS overhead. No dense mask or score tensor is
allocated.
