'use strict';

// Test-only binary32 oracle. A finite value is an integer multiple of 2^-149.
// No floating-point arithmetic, Runelle helpers or host float conversions.
const unit = 1n << 149n;
const hidden = 1n << 23n;
const largest = (2n * hidden - 1n) << 253n;

function decode(word) {
  const bits = BigInt('0x' + word);
  const exponent = (bits >> 23n) & 255n;
  const fraction = bits & (hidden - 1n);
  if (exponent === 255n) throw Error(fraction ? 'FloatNaN' : 'FloatInfinity');
  const magnitude = exponent ? (hidden + fraction) << (exponent - 1n) : fraction;
  return bits >> 31n ? -magnitude : magnitude;
}

// Round signed numerator / denominator in units of 2^-149. The spacing is
// one unit for subnormals and doubles whenever the significand reaches 2^24.
function round(numerator, denominator) {
  const magnitude = numerator < 0n ? -numerator : numerator;
  let spacing = 1n;
  while (magnitude >= 2n * hidden * spacing * denominator) spacing *= 2n;
  const divisor = spacing * denominator;
  const q = magnitude / divisor;
  const twice = 2n * (magnitude % divisor);
  const up = twice > divisor || (twice === divisor && (q & 1n) === 1n);
  const rounded = (up ? q + 1n : q) * spacing;
  if (rounded > largest) throw Error('FloatInfinity');
  return numerator < 0n ? -rounded : rounded;
}

function exact(pairs) {
  const decoded = pairs.map(pair => pair.map(decode));
  let sum = 0n;
  for (const [a, b] of decoded) sum = round(sum + round(a * b, unit), 1n);
  let magnitude = sum < 0n ? -sum : sum;
  let shift = 0n;
  while (magnitude >= 2n * hidden) {
    magnitude >>= 1n;
    shift++;
  }
  // The hidden bit contributes one exponent step for every normal.
  return Number((sum < 0n ? 1n << 31n : 0n) + shift * hidden + magnitude);
}

module.exports = { exact };
