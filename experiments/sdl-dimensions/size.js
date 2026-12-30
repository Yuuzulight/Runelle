'use strict';
const fs = require('node:fs');
const { run } = require('../../runelle/pure');

/** @returns {Readonly<{width:number, height:number}>} */
function dimensions(w, h) {
  // No conversion of signs, whitespace, fractions, or wrapped bytes.
  for (const text of [w, h])
    if (typeof text !== 'string' || text.length !== 2 || !/^[0-9]{2}$/.test(text))
      throw Error('Invalid dimensions');
  const source = fs.readFileSync(require.resolve('./size.runelle'), 'utf8');
  const encoded = run(source, Buffer.from([Number(w), Number(h)]));
  const width = Math.floor(encoded / 256), height = encoded % 256;
  if (!Number.isSafeInteger(encoded) || width !== Number(w) || height !== Number(h) ||
      width < 16 || width > 64 || height < 16 || height > 64)
    throw Error('Invalid dimensions');
  return Object.freeze({width, height});
}

// Bind native readback to this job before forwarding the unchanged audio
// receipt to the checked host. Never accept a prior size or partial prefix.
function receipt(size, bytes) {
  const prefix = size.width + 'x' + size.height + ' ';
  if (!bytes.equals(Buffer.from(prefix + '1024 1 768 256\n'))) throw Error('Wrong receipt');
  return bytes.subarray(prefix.length);
}

module.exports = { dimensions, receipt };
