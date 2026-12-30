'use strict';

const { Fault } = require('../../runelle/check');
const {
  bitsToFloat, floatToBits, checkedFloatMul, checkedFloatAdd, FLOAT_POLICIES,
} = require('../../runelle/types');

const MAX_PAIRS = 4096;
const MAX_BYTES = MAX_PAIRS * 20;
const policy = FLOAT_POLICIES.REJECT;

// Each row is one pair of exact binary32 bit patterns, most significant digit first.
function dot(source) {
  if (typeof source !== 'string') throw new Fault('Type');
  if (Buffer.byteLength(source) > MAX_BYTES) throw new Fault('InputLimit');
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length || lines.length > MAX_PAIRS) throw new Fault('ElementLimit');

  const pairs = lines.map((line, i) => {
    if (!/^[0-9a-fA-F]{8} [0-9a-fA-F]{8}$/.test(line)) throw new Fault('InvalidPair', i + 1);
    return line.split(' ').map(word => {
      try {
        return bitsToFloat('Float32', Number.parseInt(word, 16), policy);
      } catch (error) {
        if (error instanceof Fault) throw new Fault(error.detail.code, i + 1);
        throw error;
      }
    });
  });

  let sum = 0;
  for (let i = 0; i < pairs.length; ++i) {
    const [a, b] = pairs[i];
    // The two checks must stay separate. A fused operation could hide overflow.
    try {
      const product = checkedFloatMul('Float32', a, b, policy);
      sum = checkedFloatAdd('Float32', sum, product, policy);
    } catch (error) {
      if (error instanceof Fault) throw new Fault(error.detail.code, i + 1);
      throw error;
    }
  }
  return floatToBits('Float32', sum, policy);
}

async function main(args) {
  if (args.length !== 1 || args[0] !== '--cpu') throw new Fault('ExpectedCPU');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Fault('InputLimit');
    chunks.push(chunk);
  }
  const bits = dot(Buffer.concat(chunks).toString('utf8'));
  process.stdout.write(bits.toString(16).padStart(8, '0') + '\n');
}

module.exports = { dot };
if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    const line = error.detail?.line;
    console.error(line ? error.message + ' at row ' + line : error.message);
    process.exitCode = 1;
  });
}
