'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Tensor, TensorFault, reduce, DEFAULT_MAX_ELEMENTS } = require('../../runtime/tensor');

const MAX_BYTES = 65536;

function integer(token) {
  // Reject fractions and exponents before conversion can round them to integers.
  if (!/^-?(0|[1-9][0-9]*)$/.test(token)) throw new TensorFault('InvalidInteger');
  const n = Number(token);
  if (!Number.isSafeInteger(n)) throw new TensorFault('Overflow');
  return n;
}

function compile(source, args) {
  const cpu = args.length === 1 && args[0] === '--cpu';
  const emit = args.length === 2 && args[0] === '--emit-cuda' && args[1] === '--allow-cuda-source';
  if (!cpu && !emit) {
    throw new TensorFault('Expected --cpu or --emit-cuda --allow-cuda-source');
  }
  if (Buffer.byteLength(source) > MAX_BYTES) throw new TensorFault('InputLimit');
  const [op, dtype, rows, cols, ...values] = source.trim().split(/\s+/);
  if (op !== 'row-sum' || dtype !== 'i32') throw new TensorFault('UnsupportedOperation');
  const shape = [integer(rows), integer(cols)];
  if (values.length > DEFAULT_MAX_ELEMENTS) throw new TensorFault('ElementLimit');
  const input = new Tensor(shape, values.map(integer), dtype);
  // Prove every prefix fits i32 before emitting any source for this fixed input.
  const expected = reduce(input, 'sum', { axis: 1 });
  if (cpu) return JSON.stringify(expected.toArray()) + '\n';

  const template = fs.readFileSync(path.join(__dirname, 'verify.cu.in'), 'utf8');
  return template
    .replace('@ROWS@', input.shape[0])
    .replace('@COLS@', input.shape[1])
    .replace('@INPUT@', input.toArray().join(', '))
    .replace('@EXPECTED@', expected.toArray().join(', '));
}

async function main() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new TensorFault('InputLimit');
    chunks.push(chunk);
  }
  process.stdout.write(compile(Buffer.concat(chunks).toString('utf8'), process.argv.slice(2)));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
