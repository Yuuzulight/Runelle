'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Tensor, TensorFault, add } = require('../../runtime/tensor');

const MAX_BYTES = 128 * 1024;

function operand(tuple) {
  if (!Array.isArray(tuple) || tuple.length !== 3 || !Array.isArray(tuple[2])) {
    throw new TensorFault('InvalidOperand');
  }
  const [dtype, shape, data] = tuple;
  if (dtype !== 'i32') throw new TensorFault('DTypeMismatch');
  return new Tensor(shape, data, dtype);
}

function check(source) {
  let request;
  try {
    request = JSON.parse(source);
  } catch {
    throw new TensorFault('InvalidJSON');
  }
  if (!Array.isArray(request) || request.length !== 3 || request[0] !== 'add') {
    throw new TensorFault('UnsupportedOperation');
  }
  // A decimal or exponent can silently round to an integer during JSON parsing.
  // Only the operation and dtype strings are legal in this tuple format.
  if (/\.|[0-9][eE]/.test(source)) throw new TensorFault('InvalidIntegerLiteral');
  const left = operand(request[1]);
  const right = operand(request[2]);
  return { left, right, result: add(left, right) };
}

function emit({ left, right, result }) {
  const literals = tensor => tensor.toArray().join(', ');
  return fs.readFileSync(path.join(__dirname, 'verify.cu.in'), 'utf8')
    .replaceAll('\r\n', '\n')
    .replace('@SHAPE@', JSON.stringify(result.shape))
    .replace('@COUNT@', result.size)
    .replace('@LEFT@', literals(left))
    .replace('@RIGHT@', literals(right))
    .replace('@EXPECTED@', literals(result));
}

async function main(args) {
  const cpu = args.length === 1 && args[0] === '--cpu';
  const cuda = args.length === 2 && args[0] === '--emit-cuda' && args[1] === '--allow-cuda-source';
  if (!cpu && !cuda) throw new TensorFault('UnsupportedProfile');

  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new TensorFault('InputLimit');
    chunks.push(chunk);
  }
  const job = check(Buffer.concat(chunks).toString('utf8'));
  process.stdout.write(cpu ? JSON.stringify(job.result) + '\n' : emit(job));
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof TensorFault ? error.detail.code : error.message);
    process.exitCode = 1;
  });
}
