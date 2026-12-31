'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  Tensor, TensorFault, add, reduce, matmul,
  MAX_RANK, DEFAULT_MAX_ELEMENTS, DEFAULT_MAX_FUEL,
} = require('../../runtime/tensor');
const { Fault } = require('../../runelle/check');
const { dot: f32DotPairs } = require('../../tools/float32-dot');

const MAX_BYTES = 256 * 1024;
const HEX_F32_RE = /^[0-9a-fA-F]{8}$/;

const KERNELS = Object.freeze([
  { name: 'add_i32', op: 'add', dtype: 'i32', launch: '1d-scalar', notes: 'Checked i32 elementwise add (zero wraparound)' },
  { name: 'add_i32_vec4', op: 'add', dtype: 'i32', launch: '1d-vec4-int4', notes: '128-bit int4 checked i32 add with warp-coalesced shared-memory transpose, scalar tail & unaligned fallback' },
  { name: 'row_sum_i32', op: 'row-sum', dtype: 'i32', launch: '1d-per-row', notes: 'Strict left-to-right prefix overflow checked i32 row sum' },
  { name: 'dot_f32_batch', op: 'f32-dot', dtype: 'f32', launch: '1d-per-dot-seq', notes: 'Ordered non-fused IEEE binary32 dot product (+0.0 canon, subnormals preserved, NaN/Inf reject)' },
  { name: 'matmul_i32', op: 'matmul', dtype: 'i32', launch: '1d-per-output', notes: 'Strict non-broadcast batched i32 matmul (b-i-j-k order, checked mul+add)' },
  { name: 'matmul_i32_tiled', op: 'matmul', dtype: 'i32', launch: '2d-16x16-smem-3d-batch', notes: '16x16 shared-memory tiled checked i32 batched matmul preserving strict sequential k=0..K-1 order' },
  { name: 'matmul_f32', op: 'matmul', dtype: 'f32', launch: '1d-per-output-seq', notes: 'Strict non-broadcast batched f32 matmul (ordered non-fused binary32, +0.0 canon, no FTZ)' },
  { name: 'matmul_f32_tiled', op: 'matmul', dtype: 'f32', launch: '2d-16x16-smem-3d-batch', notes: '16x16 shared-memory tiled checked f32 batched matmul preserving strict non-fused order and input-fault precedence' },
]);

function assertShape(shape, maxElements = DEFAULT_MAX_ELEMENTS) {
  if (!Array.isArray(shape)) throw new TensorFault('DimensionError');
  if (shape.length < 0 || shape.length > MAX_RANK) throw new TensorFault('RankLimit');
  let size = 1;
  for (let i = 0; i < shape.length; ++i) {
    const dim = shape[i];
    if (!Number.isSafeInteger(dim) || dim < 1) throw new TensorFault('DimensionError');
    if (size > Math.floor(maxElements / dim)) throw new TensorFault('ElementLimit');
    size *= dim;
  }
  return { shape: shape.slice(), size };
}

function parseI32Operand(tuple) {
  if (!Array.isArray(tuple) || tuple.length !== 3 || !Array.isArray(tuple[2])) {
    throw new TensorFault('InvalidOperand');
  }
  const [dtype, shape, data] = tuple;
  if (dtype !== 'i32') throw new TensorFault('DTypeMismatch');
  return new Tensor(shape, data, 'i32');
}

function parseF32Operand(tuple) {
  if (!Array.isArray(tuple) || tuple.length !== 3 || !Array.isArray(tuple[2])) {
    throw new TensorFault('InvalidOperand');
  }
  const [dtype, shape, words] = tuple;
  if (dtype !== 'f32') throw new TensorFault('DTypeMismatch');
  const { shape: validated, size } = assertShape(shape);
  if (words.length !== size) throw new TensorFault('ShapeMismatch');
  const normalized = new Array(size);
  for (let i = 0; i < size; ++i) {
    const w = words[i];
    if (typeof w !== 'string' || !HEX_F32_RE.test(w)) {
      throw new TensorFault('InvalidFloatWord');
    }
    normalized[i] = w.toLowerCase();
  }
  return { dtype: 'f32', shape: validated, size, words: normalized };
}

function validateBatchedMatmulShape(shapeA, shapeB, maxElements = DEFAULT_MAX_ELEMENTS, maxFuel = DEFAULT_MAX_FUEL) {
  if (shapeA.length < 2 || shapeB.length < 2) throw new TensorFault('ShapeMismatch');
  if (shapeA.length > MAX_RANK || shapeB.length > MAX_RANK) throw new TensorFault('RankLimit');
  if (shapeA.length !== shapeB.length) throw new TensorFault('ShapeMismatch');
  let batches = 1;
  for (let i = 0; i < shapeA.length - 2; ++i) {
    // Strict non-broadcasting batch dimensions matching runtime/tensor contract.
    if (shapeA[i] !== shapeB[i]) throw new TensorFault('ShapeMismatch');
    batches *= shapeA[i];
  }
  const m = shapeA[shapeA.length - 2];
  const k1 = shapeA[shapeA.length - 1];
  const k2 = shapeB[shapeB.length - 2];
  const n = shapeB[shapeB.length - 1];
  if (k1 !== k2) throw new TensorFault('ShapeMismatch');
  const outShape = [...shapeA.slice(0, -2), m, n];
  const { size: outSize } = assertShape(outShape, maxElements);
  const ops = BigInt(batches) * BigInt(m) * BigInt(n) * BigInt(k1);
  if (ops > BigInt(maxFuel)) throw new TensorFault('FuelExhausted');
  return { batches, m, k: k1, n, outShape, outSize };
}

function hexFromU32(bits) {
  return (bits >>> 0).toString(16).padStart(8, '0');
}

function runF32DotWords(wordsA, wordsB) {
  const lines = new Array(wordsA.length);
  for (let i = 0; i < wordsA.length; ++i) lines[i] = wordsA[i] + ' ' + wordsB[i];
  return hexFromU32(f32DotPairs(lines.join('\n')));
}

function runJob(source) {
  if (typeof source !== 'string') throw new TensorFault('InvalidJSON');
  if (Buffer.byteLength(source) > MAX_BYTES) throw new TensorFault('InputLimit');
  let request;
  try {
    request = JSON.parse(source);
  } catch {
    throw new TensorFault('InvalidJSON');
  }
  if (!Array.isArray(request) || request.length < 2) {
    throw new TensorFault('UnsupportedOperation');
  }
  const op = request[0];

  // For integer ops, forbid decimals or exponents so JSON.parse cannot silently round.
  if (op === 'add' || op === 'row-sum') {
    if (/\.|[0-9][eE]/.test(source)) throw new TensorFault('InvalidIntegerLiteral');
  }

  if (op === 'add') {
    if (request.length !== 3) throw new TensorFault('UnsupportedOperation');
    const left = parseI32Operand(request[1]);
    const right = parseI32Operand(request[2]);
    const result = add(left, right);
    return {
      op: 'add', dtype: 'i32', shape: [...result.shape],
      left: left.toArray(), right: right.toArray(), expected: result.toArray(),
      cpuResult: result.toJSON(),
    };
  }

  if (op === 'row-sum') {
    if (request.length !== 2) throw new TensorFault('UnsupportedOperation');
    const input = parseI32Operand(request[1]);
    if (input.shape.length !== 2) throw new TensorFault('ShapeMismatch');
    const result = reduce(input, 'sum', { axis: 1 });
    return {
      op: 'row-sum', dtype: 'i32', rows: input.shape[0], cols: input.shape[1],
      shape: [...result.shape], data: input.toArray(), expected: result.toArray(),
      cpuResult: result.toJSON(),
    };
  }

  if (op === 'f32-dot') {
    if (request.length !== 3) throw new TensorFault('UnsupportedOperation');
    const left = parseF32Operand(request[1]);
    const right = parseF32Operand(request[2]);
    if (left.shape.length !== 1 || right.shape.length !== 1 || left.size !== right.size) {
      throw new TensorFault('ShapeMismatch');
    }
    const word = runF32DotWords(left.words, right.words);
    return {
      op: 'f32-dot', dtype: 'f32', shape: [],
      left: left.words, right: right.words, expected: [word],
      cpuResult: { backend: 'cpu', dtype: 'f32', shape: [], data: [word] },
    };
  }

  if (op === 'matmul') {
    if (request.length !== 3 || !Array.isArray(request[1]) || !Array.isArray(request[2])) {
      throw new TensorFault('UnsupportedOperation');
    }
    const dtypeA = request[1][0];
    const dtypeB = request[2][0];
    if (dtypeA !== dtypeB) throw new TensorFault('DTypeMismatch');
    if (dtypeA === 'i32') {
      if (/\.|[0-9][eE]/.test(source)) throw new TensorFault('InvalidIntegerLiteral');
      const a = parseI32Operand(request[1]);
      const b = parseI32Operand(request[2]);
      const info = validateBatchedMatmulShape(a.shape, b.shape);
      let expected;
      if (a.shape.length === 2) {
        expected = matmul(a, b).toArray();
      } else {
        const aData = a.toArray();
        const bData = b.toArray();
        expected = [];
        for (let batch = 0; batch < info.batches; ++batch) {
          const aOff = batch * info.m * info.k;
          const bOff = batch * info.k * info.n;
          const tA = new Tensor([info.m, info.k], aData.slice(aOff, aOff + info.m * info.k), 'i32');
          const tB = new Tensor([info.k, info.n], bData.slice(bOff, bOff + info.k * info.n), 'i32');
          expected.push(...matmul(tA, tB).toArray());
        }
      }
      return {
        op: 'matmul', dtype: 'i32', ...info, shape: info.outShape,
        left: a.toArray(), right: b.toArray(), expected,
        cpuResult: { backend: 'cpu', dtype: 'i32', shape: info.outShape, data: expected },
      };
    }
    if (dtypeA === 'f32') {
      const a = parseF32Operand(request[1]);
      const b = parseF32Operand(request[2]);
      const info = validateBatchedMatmulShape(a.shape, b.shape);
      const expected = [];
      for (let batch = 0; batch < info.batches; ++batch) {
        const aBatch = batch * info.m * info.k;
        const bBatch = batch * info.k * info.n;
        for (let i = 0; i < info.m; ++i) {
          const rowWords = a.words.slice(aBatch + i * info.k, aBatch + (i + 1) * info.k);
          for (let j = 0; j < info.n; ++j) {
            const colWords = new Array(info.k);
            for (let p = 0; p < info.k; ++p) colWords[p] = b.words[bBatch + p * info.n + j];
            expected.push(runF32DotWords(rowWords, colWords));
          }
        }
      }
      return {
        op: 'matmul', dtype: 'f32', ...info, shape: info.outShape,
        left: a.words, right: b.words, expected,
        cpuResult: { backend: 'cpu', dtype: 'f32', shape: info.outShape, data: expected },
      };
    }
    throw new TensorFault('DTypeMismatch');
  }

  throw new TensorFault('UnsupportedOperation');
}

function fmtHexList(words) {
  return words.map(w => '0x' + w + 'u').join(', ');
}

function defaultKernelForJob(job) {
  if (job.op === 'add') return 'add_i32';
  if (job.op === 'row-sum') return 'row_sum_i32';
  if (job.op === 'f32-dot') return 'dot_f32_batch';
  if (job.op === 'matmul') return job.dtype === 'f32' ? 'matmul_f32' : 'matmul_i32';
  throw new TensorFault('UnsupportedOperation');
}

function emitStandaloneCuda(job, opts = {}) {
  const selectedKernel = opts.kernel || defaultKernelForJob(job);
  const meta = KERNELS.find(k => k.name === selectedKernel);
  if (!meta || meta.op !== job.op || meta.dtype !== job.dtype) {
    throw new TensorFault('UnsupportedProfile');
  }
  const oracleHeader = fs.readFileSync(path.join(__dirname, 'oracle.h'), 'utf8').replaceAll('\r\n', '\n');
  const lines = [
    '// Standalone Runelle CUDA verification unit emitted by compiler/cuda-kit/index.js.',
    `// Operation: ${job.op} (${job.dtype}), kernel: ${selectedKernel}, output shape: ${JSON.stringify(job.shape)}`,
    '// Contains embedded inputs and reference; regenerate on any input change.',
    oracleHeader,
    '#include <cstdio>',
    'using namespace runelle_cuda_kit;',
    '',
  ];

  const isF32 = job.dtype === 'f32';
  const outCount = job.expected.length;
  lines.push(`constexpr uint32_t OUT_COUNT = ${outCount}u;`);
  lines.push('[[maybe_unused]] constexpr int32_t BLOCKS = static_cast<int32_t>((OUT_COUNT + DEFAULT_THREADS - 1u) / DEFAULT_THREADS);');

  if (job.op === 'add') {
    lines.push(`constexpr int32_t LHS[] = { ${job.left.join(', ')} };`);
    lines.push(`constexpr int32_t RHS[] = { ${job.right.join(', ')} };`);
    lines.push(`constexpr int32_t EXPECTED[] = { ${job.expected.join(', ')} };`);
  } else if (job.op === 'row-sum') {
    lines.push(`constexpr uint32_t ROWS = ${job.rows}u;`);
    lines.push(`constexpr uint32_t COLS = ${job.cols}u;`);
    lines.push(`constexpr int32_t DATA[] = { ${job.data.join(', ')} };`);
    lines.push(`constexpr int32_t EXPECTED[] = { ${job.expected.join(', ')} };`);
  } else if (job.op === 'f32-dot') {
    lines.push(`constexpr uint32_t LEN = ${job.left.length}u;`);
    lines.push(`constexpr uint32_t LHS[] = { ${fmtHexList(job.left)} };`);
    lines.push(`constexpr uint32_t RHS[] = { ${fmtHexList(job.right)} };`);
    lines.push(`constexpr uint32_t EXPECTED[] = { ${fmtHexList(job.expected)} };`);
  } else if (job.op === 'matmul' && !isF32) {
    lines.push(`constexpr MatmulShape SHAPE{ ${job.batches}, ${job.m}, ${job.k}, ${job.n} };`);
    lines.push(`constexpr int32_t LHS[] = { ${job.left.join(', ')} };`);
    lines.push(`constexpr int32_t RHS[] = { ${job.right.join(', ')} };`);
    lines.push(`constexpr int32_t EXPECTED[] = { ${job.expected.join(', ')} };`);
  } else if (job.op === 'matmul' && isF32) {
    lines.push(`constexpr MatmulShape SHAPE{ ${job.batches}, ${job.m}, ${job.k}, ${job.n} };`);
    lines.push(`constexpr uint32_t LHS[] = { ${fmtHexList(job.left)} };`);
    lines.push(`constexpr uint32_t RHS[] = { ${fmtHexList(job.right)} };`);
    lines.push(`constexpr uint32_t EXPECTED[] = { ${fmtHexList(job.expected)} };`);
  }

  lines.push('');
  lines.push('#ifndef RUNELLE_HOST_TEST');
  lines.push('#define CK(call) do { cudaError_t e_ = (call); if (e_ != cudaSuccess) { std::fprintf(stderr, "%s: %s\\n", #call, cudaGetErrorString(e_)); return 1; } } while (0)');
  lines.push('#endif');
  lines.push('');
  lines.push('int main() {');
  if (isF32) {
    lines.push('    LaneF32 oracle[OUT_COUNT] = {};');
    lines.push('    LaneF32 result[OUT_COUNT] = {};');
    lines.push('    for (uint32_t i = 0; i < OUT_COUNT; ++i) result[i] = { SENTINEL_F32, STATUS_UNWRITTEN, -99, 0 };');
  } else {
    lines.push('    LaneI32 oracle[OUT_COUNT] = {};');
    lines.push('    LaneI32 result[OUT_COUNT] = {};');
    lines.push('    for (uint32_t i = 0; i < OUT_COUNT; ++i) result[i] = { SENTINEL_I32, STATUS_UNWRITTEN, -99, 0 };');
  }

  if (job.op === 'add' && selectedKernel === 'add_i32_vec4') {
    lines.push('    constexpr uint32_t VEC_COUNT = (OUT_COUNT + 3u) / 4u;');
    lines.push('    constexpr int32_t VEC_BLOCKS = static_cast<int32_t>((VEC_COUNT + DEFAULT_THREADS - 1u) / DEFAULT_THREADS);');
    lines.push('    oracle_add_i32_vec4(OUT_COUNT, LHS, RHS, oracle);');
    lines.push('#ifdef RUNELLE_HOST_TEST');
    lines.push('    for (uint32_t vi = 0; vi < static_cast<uint32_t>(VEC_BLOCKS) * DEFAULT_THREADS; ++vi) add_i32_vec4_at(vi, OUT_COUNT, LHS, RHS, result);');
    lines.push('#else');
    lines.push('    int32_t *da = nullptr, *db = nullptr; LaneI32* dout = nullptr;');
    lines.push('    CK(cudaMalloc(&da, sizeof(LHS))); CK(cudaMalloc(&db, sizeof(RHS))); CK(cudaMalloc(&dout, sizeof(result)));');
    lines.push('    CK(cudaMemcpy(da, LHS, sizeof(LHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(db, RHS, sizeof(RHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(dout, result, sizeof(result), cudaMemcpyHostToDevice));');
    lines.push('    kernel_add_i32_vec4<<<VEC_BLOCKS, DEFAULT_THREADS>>>(OUT_COUNT, da, db, dout);');
    lines.push('    CK(cudaGetLastError()); CK(cudaDeviceSynchronize());');
    lines.push('    CK(cudaMemcpy(result, dout, sizeof(result), cudaMemcpyDeviceToHost));');
    lines.push('    cudaFree(dout); cudaFree(db); cudaFree(da);');
    lines.push('#endif');
  } else if (job.op === 'add') {
    lines.push('    oracle_add_i32(OUT_COUNT, LHS, RHS, oracle);');
    lines.push('#ifdef RUNELLE_HOST_TEST');
    lines.push('    for (uint32_t i = 0; i < static_cast<uint32_t>(BLOCKS) * DEFAULT_THREADS; ++i) add_i32_at(i, OUT_COUNT, LHS, RHS, result);');
    lines.push('#else');
    lines.push('    int32_t *da = nullptr, *db = nullptr; LaneI32* dout = nullptr;');
    lines.push('    CK(cudaMalloc(&da, sizeof(LHS))); CK(cudaMalloc(&db, sizeof(RHS))); CK(cudaMalloc(&dout, sizeof(result)));');
    lines.push('    CK(cudaMemcpy(da, LHS, sizeof(LHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(db, RHS, sizeof(RHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(dout, result, sizeof(result), cudaMemcpyHostToDevice));');
    lines.push('    kernel_add_i32<<<BLOCKS, DEFAULT_THREADS>>>(OUT_COUNT, da, db, dout);');
    lines.push('    CK(cudaGetLastError()); CK(cudaDeviceSynchronize());');
    lines.push('    CK(cudaMemcpy(result, dout, sizeof(result), cudaMemcpyDeviceToHost));');
    lines.push('    cudaFree(dout); cudaFree(db); cudaFree(da);');
    lines.push('#endif');
  } else if (job.op === 'row-sum') {
    lines.push('    oracle_row_sum_i32(ROWS, COLS, DATA, oracle);');
    lines.push('#ifdef RUNELLE_HOST_TEST');
    lines.push('    for (uint32_t i = 0; i < static_cast<uint32_t>(BLOCKS) * DEFAULT_THREADS; ++i) row_sum_i32_at(i, ROWS, COLS, DATA, result);');
    lines.push('#else');
    lines.push('    int32_t* dd = nullptr; LaneI32* dout = nullptr;');
    lines.push('    CK(cudaMalloc(&dd, sizeof(DATA))); CK(cudaMalloc(&dout, sizeof(result)));');
    lines.push('    CK(cudaMemcpy(dd, DATA, sizeof(DATA), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(dout, result, sizeof(result), cudaMemcpyHostToDevice));');
    lines.push('    kernel_row_sum_i32<<<BLOCKS, DEFAULT_THREADS>>>(ROWS, COLS, dd, dout);');
    lines.push('    CK(cudaGetLastError()); CK(cudaDeviceSynchronize());');
    lines.push('    CK(cudaMemcpy(result, dout, sizeof(result), cudaMemcpyDeviceToHost));');
    lines.push('    cudaFree(dout); cudaFree(dd);');
    lines.push('#endif');
  } else if (job.op === 'f32-dot') {
    lines.push('    oracle_dot_f32_batch(1u, LEN, LHS, RHS, oracle);');
    lines.push('#ifdef RUNELLE_HOST_TEST');
    lines.push('    for (uint32_t i = 0; i < static_cast<uint32_t>(BLOCKS) * DEFAULT_THREADS; ++i) dot_f32_batch_at(i, 1u, LEN, LHS, RHS, result);');
    lines.push('#else');
    lines.push('    uint32_t *da = nullptr, *db = nullptr; LaneF32* dout = nullptr;');
    lines.push('    CK(cudaMalloc(&da, sizeof(LHS))); CK(cudaMalloc(&db, sizeof(RHS))); CK(cudaMalloc(&dout, sizeof(result)));');
    lines.push('    CK(cudaMemcpy(da, LHS, sizeof(LHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(db, RHS, sizeof(RHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(dout, result, sizeof(result), cudaMemcpyHostToDevice));');
    lines.push('    kernel_dot_f32_batch<<<BLOCKS, DEFAULT_THREADS>>>(1u, LEN, da, db, dout);');
    lines.push('    CK(cudaGetLastError()); CK(cudaDeviceSynchronize());');
    lines.push('    CK(cudaMemcpy(result, dout, sizeof(result), cudaMemcpyDeviceToHost));');
    lines.push('    cudaFree(dout); cudaFree(db); cudaFree(da);');
    lines.push('#endif');
  } else if (job.op === 'matmul' && !isF32 && selectedKernel === 'matmul_i32_tiled') {
    lines.push('    constexpr int32_t GRID_X = (SHAPE.n + MATMUL_TILE - 1) / MATMUL_TILE;');
    lines.push('    constexpr int32_t GRID_Y = (SHAPE.m + MATMUL_TILE - 1) / MATMUL_TILE;');
    lines.push('    oracle_matmul_i32_tiled(SHAPE, LHS, RHS, oracle);');
    lines.push('#ifdef RUNELLE_HOST_TEST');
    lines.push('    for (int32_t b = 0; b < SHAPE.batches; ++b) for (int32_t by = 0; by < GRID_Y; ++by) for (int32_t bx = 0; bx < GRID_X; ++bx) matmul_i32_tiled_block_host(bx, by, b, SHAPE.batches, SHAPE.m, SHAPE.k, SHAPE.n, LHS, RHS, result);');
    lines.push('#else');
    lines.push('    int32_t *da = nullptr, *db = nullptr; LaneI32* dout = nullptr;');
    lines.push('    CK(cudaMalloc(&da, sizeof(LHS))); CK(cudaMalloc(&db, sizeof(RHS))); CK(cudaMalloc(&dout, sizeof(result)));');
    lines.push('    CK(cudaMemcpy(da, LHS, sizeof(LHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(db, RHS, sizeof(RHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(dout, result, sizeof(result), cudaMemcpyHostToDevice));');
    lines.push('    dim3 block(static_cast<unsigned>(MATMUL_TILE), static_cast<unsigned>(MATMUL_TILE), 1u);');
    lines.push('    dim3 grid(static_cast<unsigned>(GRID_X), static_cast<unsigned>(GRID_Y), static_cast<unsigned>(SHAPE.batches));');
    lines.push('    kernel_matmul_i32_tiled<<<grid, block>>>(SHAPE.batches, SHAPE.m, SHAPE.k, SHAPE.n, da, db, dout);');
    lines.push('    CK(cudaGetLastError()); CK(cudaDeviceSynchronize());');
    lines.push('    CK(cudaMemcpy(result, dout, sizeof(result), cudaMemcpyDeviceToHost));');
    lines.push('    cudaFree(dout); cudaFree(db); cudaFree(da);');
    lines.push('#endif');
  } else if (job.op === 'matmul' && !isF32) {
    lines.push('    oracle_matmul_i32(SHAPE, LHS, RHS, oracle);');
    lines.push('#ifdef RUNELLE_HOST_TEST');
    lines.push('    for (uint32_t i = 0; i < static_cast<uint32_t>(BLOCKS) * DEFAULT_THREADS; ++i) matmul_i32_at(i, SHAPE.batches, SHAPE.m, SHAPE.k, SHAPE.n, LHS, RHS, result);');
    lines.push('#else');
    lines.push('    int32_t *da = nullptr, *db = nullptr; LaneI32* dout = nullptr;');
    lines.push('    CK(cudaMalloc(&da, sizeof(LHS))); CK(cudaMalloc(&db, sizeof(RHS))); CK(cudaMalloc(&dout, sizeof(result)));');
    lines.push('    CK(cudaMemcpy(da, LHS, sizeof(LHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(db, RHS, sizeof(RHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(dout, result, sizeof(result), cudaMemcpyHostToDevice));');
    lines.push('    kernel_matmul_i32<<<BLOCKS, DEFAULT_THREADS>>>(SHAPE.batches, SHAPE.m, SHAPE.k, SHAPE.n, da, db, dout);');
    lines.push('    CK(cudaGetLastError()); CK(cudaDeviceSynchronize());');
    lines.push('    CK(cudaMemcpy(result, dout, sizeof(result), cudaMemcpyDeviceToHost));');
    lines.push('    cudaFree(dout); cudaFree(db); cudaFree(da);');
    lines.push('#endif');
  } else if (job.op === 'matmul' && isF32 && selectedKernel === 'matmul_f32_tiled') {
    lines.push('    constexpr int32_t GRID_X = (SHAPE.n + MATMUL_TILE - 1) / MATMUL_TILE;');
    lines.push('    constexpr int32_t GRID_Y = (SHAPE.m + MATMUL_TILE - 1) / MATMUL_TILE;');
    lines.push('    oracle_matmul_f32_tiled(SHAPE, LHS, RHS, oracle);');
    lines.push('#ifdef RUNELLE_HOST_TEST');
    lines.push('    for (int32_t b = 0; b < SHAPE.batches; ++b) for (int32_t by = 0; by < GRID_Y; ++by) for (int32_t bx = 0; bx < GRID_X; ++bx) matmul_f32_tiled_block_host(bx, by, b, SHAPE.batches, SHAPE.m, SHAPE.k, SHAPE.n, LHS, RHS, result);');
    lines.push('#else');
    lines.push('    uint32_t *da = nullptr, *db = nullptr; LaneF32* dout = nullptr;');
    lines.push('    CK(cudaMalloc(&da, sizeof(LHS))); CK(cudaMalloc(&db, sizeof(RHS))); CK(cudaMalloc(&dout, sizeof(result)));');
    lines.push('    CK(cudaMemcpy(da, LHS, sizeof(LHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(db, RHS, sizeof(RHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(dout, result, sizeof(result), cudaMemcpyHostToDevice));');
    lines.push('    dim3 block(static_cast<unsigned>(MATMUL_TILE), static_cast<unsigned>(MATMUL_TILE), 1u);');
    lines.push('    dim3 grid(static_cast<unsigned>(GRID_X), static_cast<unsigned>(GRID_Y), static_cast<unsigned>(SHAPE.batches));');
    lines.push('    kernel_matmul_f32_tiled<<<grid, block>>>(SHAPE.batches, SHAPE.m, SHAPE.k, SHAPE.n, da, db, dout);');
    lines.push('    CK(cudaGetLastError()); CK(cudaDeviceSynchronize());');
    lines.push('    CK(cudaMemcpy(result, dout, sizeof(result), cudaMemcpyDeviceToHost));');
    lines.push('    cudaFree(dout); cudaFree(db); cudaFree(da);');
    lines.push('#endif');
  } else if (job.op === 'matmul' && isF32) {
    lines.push('    oracle_matmul_f32(SHAPE, LHS, RHS, oracle);');
    lines.push('#ifdef RUNELLE_HOST_TEST');
    lines.push('    for (uint32_t i = 0; i < static_cast<uint32_t>(BLOCKS) * DEFAULT_THREADS; ++i) matmul_f32_at(i, SHAPE.batches, SHAPE.m, SHAPE.k, SHAPE.n, LHS, RHS, result);');
    lines.push('#else');
    lines.push('    uint32_t *da = nullptr, *db = nullptr; LaneF32* dout = nullptr;');
    lines.push('    CK(cudaMalloc(&da, sizeof(LHS))); CK(cudaMalloc(&db, sizeof(RHS))); CK(cudaMalloc(&dout, sizeof(result)));');
    lines.push('    CK(cudaMemcpy(da, LHS, sizeof(LHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(db, RHS, sizeof(RHS), cudaMemcpyHostToDevice));');
    lines.push('    CK(cudaMemcpy(dout, result, sizeof(result), cudaMemcpyHostToDevice));');
    lines.push('    kernel_matmul_f32<<<BLOCKS, DEFAULT_THREADS>>>(SHAPE.batches, SHAPE.m, SHAPE.k, SHAPE.n, da, db, dout);');
    lines.push('    CK(cudaGetLastError()); CK(cudaDeviceSynchronize());');
    lines.push('    CK(cudaMemcpy(result, dout, sizeof(result), cudaMemcpyDeviceToHost));');
    lines.push('    cudaFree(dout); cudaFree(db); cudaFree(da);');
    lines.push('#endif');
  }

  lines.push('    for (uint32_t i = 0; i < OUT_COUNT; ++i) {');
  if (isF32) {
    lines.push('        if (oracle[i].status != STATUS_OK || oracle[i].bits != EXPECTED[i] || result[i].status != STATUS_OK || result[i].bits != EXPECTED[i]) {');
  } else {
    lines.push('        if (oracle[i].status != STATUS_OK || oracle[i].value != EXPECTED[i] || result[i].status != STATUS_OK || result[i].value != EXPECTED[i]) {');
  }
  lines.push('            std::fprintf(stderr, "Mismatch or fault at lane %u\\n", i);');
  lines.push('            return 1;');
  lines.push('        }');
  lines.push('    }');
  lines.push('#ifdef RUNELLE_HOST_TEST');
  lines.push('    std::puts("Host check passed");');
  lines.push('#else');
  lines.push('    std::puts("CUDA check passed");');
  lines.push('#endif');
  lines.push('    return 0;');
  lines.push('}');
  return lines.join('\n') + '\n';
}

async function main(args) {
  if (args.length === 1 && args[0] === '--list-kernels') {
    process.stdout.write(JSON.stringify(KERNELS, null, 2) + '\n');
    return;
  }
  const cpu = args.length === 1 && args[0] === '--cpu';
  let emit = false;
  let kernel = null;
  if (args.length === 2 && args[0] === '--emit-cuda' && args[1] === '--allow-cuda-source') {
    emit = true;
  } else if (
    args.length === 4 &&
    args[0] === '--emit-cuda' &&
    args[1] === '--allow-cuda-source' &&
    args[2] === '--kernel' &&
    args[3]
  ) {
    emit = true;
    kernel = args[3];
  }
  if (!cpu && !emit) throw new TensorFault('UnsupportedProfile');

  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new TensorFault('InputLimit');
    chunks.push(chunk);
  }
  const job = runJob(Buffer.concat(chunks).toString('utf8'));
  process.stdout.write(cpu ? JSON.stringify(job.cpuResult) + '\n' : emitStandaloneCuda(job, { kernel }));
}

module.exports = { KERNELS, runJob, emitStandaloneCuda, validateBatchedMatmulShape };

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    if (error instanceof TensorFault || error instanceof Fault) {
      console.error(error.detail?.code || error.message);
    } else {
      console.error(error.message);
    }
    process.exitCode = 1;
  });
}
