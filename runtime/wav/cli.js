'use strict';

const { decodeWav, encodePcm16Wav, decodePcm16Wav, WavFault, PCM16_FORMATS } = require('./index');

async function convert() {
  const mode = process.argv[2];
  const extended = mode === 'encode-pcm16' || mode === 'decode-pcm16';
  if (extended && process.argv.length !== 4) {
    throw new WavFault('Usage: node runtime/wav/cli.js encode-pcm16|decode-pcm16 PROFILE');
  }
  if (!extended && (process.argv.length !== 3 || !['encode', 'decode'].includes(mode))) {
    throw new WavFault('Usage: node runtime/wav/cli.js encode|decode');
  }
  if (process.stdin.isTTY || process.stdout.isTTY) throw new WavFault('BinaryPipeRequired');
  const f = PCM16_FORMATS.find(item => item.profile === (extended ? process.argv[3] : '8000-mono'));
  if (!f) throw new WavFault('UnsupportedFormat');
  const encoding = mode === 'encode' || mode === 'encode-pcm16';
  const input = Buffer.alloc(encoding ? f.maxFrames * f.alignment : f.maxBytes);
  let size = 0;
  for await (const chunk of process.stdin) {
    if (chunk.length > input.length - size) throw new WavFault('ByteLimit');
    size += chunk.copy(input, size);
  }
  if (encoding) {
    if (!size || size % f.alignment) throw new WavFault('DataSize');
    const samples = [];
    for (let i = 0; i < size; i += 2) samples.push(input.readInt16LE(i));
    return encodePcm16Wav(f.profile, samples);
  }
  const bytes = input.subarray(0, size);
  let samples;
  if (extended) {
    const block = decodePcm16Wav(bytes);
    if (block.profile !== f.profile) throw new WavFault('UnsupportedFormat');
    samples = block.samples;
  } else {
    samples = decodeWav(bytes);
  }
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
