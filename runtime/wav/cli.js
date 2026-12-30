'use strict';

const { encodeWav, decodeWav, WavFault, MAX_SAMPLES, MAX_BYTES } = require('./index');

async function convert() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !['encode', 'decode'].includes(mode)) {
    throw new WavFault('Usage: node runtime/wav/cli.js encode|decode');
  }
  if (process.stdin.isTTY || process.stdout.isTTY) throw new WavFault('BinaryPipeRequired');
  const input = Buffer.alloc(mode === 'encode' ? MAX_SAMPLES * 2 : MAX_BYTES);
  let size = 0;
  for await (const chunk of process.stdin) {
    if (chunk.length > input.length - size) throw new WavFault('ByteLimit');
    size += chunk.copy(input, size);
  }
  if (mode === 'encode') {
    if (!size || size % 2) throw new WavFault('DataSize');
    const samples = [];
    for (let i = 0; i < size; i += 2) samples.push(input.readInt16LE(i));
    return encodeWav(samples);
  }
  const samples = decodeWav(input.subarray(0, size));
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(samples[i], i * 2);
  return out;
}

function fail(error) {
  process.exitCode = 1;
  console.error(error instanceof WavFault ? error.code : 'StreamError');
}
process.stdout.on('error', fail);
convert().then(bytes => process.stdout.write(bytes)).catch(fail);
