'use strict';

// Test-only oracle for add(mul(x, weight), bias). In units of 2^-149,
// each finite binary32 magnitude has an exact integer representation.
const unit = 1n << 149n;
const max = 0x7f7fffff;
function magnitude(bits) {
  const exp = bits >>> 23;
  const fraction = BigInt(bits & 0x7fffff);
  return exp === 0 ? fraction : (0x800000n + fraction) << BigInt(exp - 1);
}
function decode(bits) {
  const abs = bits & 0x7fffffff;
  if (abs > max) throw Error(abs === max + 1 ? 'FloatInfinity' : 'FloatNaN');
  return bits >>> 31 ? -magnitude(abs) : magnitude(abs);
}

// Locate adjacent magnitudes by binary search, then compare exact distances.
// The conceptual neighbor above max is 2^128 and rounds to infinity.
function nearest(numerator, denominator) {
  const x = numerator < 0n ? -numerator : numerator;
  let lo = 0, hi = max + 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (magnitude(mid) * denominator <= x) lo = mid;
    else hi = mid;
  }
  const midpoint = (magnitude(lo) + magnitude(hi)) * denominator;
  const abs = 2n*x > midpoint || (2n*x === midpoint && lo%2) ? hi : lo;
  if (abs > max) throw Error('FloatInfinity');
  return abs && numerator < 0n ? 0x80000000 + abs : abs;
}

function score(words) {
  const [x, weight, bias] = words.map(word => decode(Number.parseInt(word,16)));
  const product = nearest(x * weight, unit);
  return nearest(decode(product) + bias, 1n);
}
module.exports = { score };
