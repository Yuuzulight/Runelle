'use strict';

const { StdlibFault } = require('./errors');

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const SAFE_MIN = Number.MIN_SAFE_INTEGER;
const SAFE_MAX = Number.MAX_SAFE_INTEGER;

const INT32_MIN_BI = BigInt(INT32_MIN);
const INT32_MAX_BI = BigInt(INT32_MAX);
const SAFE_MIN_BI = BigInt(SAFE_MIN);
const SAFE_MAX_BI = BigInt(SAFE_MAX);

const POW10_BI = Array.from({ length: 19 }, (_, i) => 10n ** BigInt(i));

function assertSafeInt(value, name = 'value') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new StdlibFault('MathType', `${name} must be a safe integer`);
  }
  return value === 0 ? 0 : value;
}

function assertInt32(value, name = 'value') {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new StdlibFault('MathType', `${name} must be an integer`);
  }
  if (value < INT32_MIN || value > INT32_MAX) {
    throw new StdlibFault('MathOverflow', `${name} outside signed 32-bit range`);
  }
  return value | 0;
}

function checkedFromBigInt(bi, minBi = SAFE_MIN_BI, maxBi = SAFE_MAX_BI) {
  if (bi < minBi || bi > maxBi) {
    throw new StdlibFault('MathOverflow', 'integer arithmetic overflow');
  }
  const num = Number(bi);
  return Object.is(num, -0) ? 0 : num;
}

// --- Checked Safe-Integer Operations ---

function checkedAdd(a, b) {
  return checkedFromBigInt(BigInt(assertSafeInt(a, 'a')) + BigInt(assertSafeInt(b, 'b')));
}

function checkedSub(a, b) {
  return checkedFromBigInt(BigInt(assertSafeInt(a, 'a')) - BigInt(assertSafeInt(b, 'b')));
}

function checkedMul(a, b) {
  return checkedFromBigInt(BigInt(assertSafeInt(a, 'a')) * BigInt(assertSafeInt(b, 'b')));
}

function checkedDiv(a, b) {
  const x = assertSafeInt(a, 'a');
  const y = assertSafeInt(b, 'b');
  if (y === 0) throw new StdlibFault('MathDivision', 'division by zero');
  return checkedFromBigInt(BigInt(x) / BigInt(y));
}

function checkedRem(a, b) {
  const x = assertSafeInt(a, 'a');
  const y = assertSafeInt(b, 'b');
  if (y === 0) throw new StdlibFault('MathDivision', 'remainder by zero');
  return checkedFromBigInt(BigInt(x) % BigInt(y));
}

function checkedAbs(a) {
  const x = BigInt(assertSafeInt(a, 'a'));
  return checkedFromBigInt(x < 0n ? -x : x);
}

// --- Checked Signed 32-Bit Integer Operations (Runelle Int parity) ---

function add32(a, b) {
  return checkedFromBigInt(BigInt(assertInt32(a, 'a')) + BigInt(assertInt32(b, 'b')), INT32_MIN_BI, INT32_MAX_BI);
}

function sub32(a, b) {
  return checkedFromBigInt(BigInt(assertInt32(a, 'a')) - BigInt(assertInt32(b, 'b')), INT32_MIN_BI, INT32_MAX_BI);
}

function mul32(a, b) {
  return checkedFromBigInt(BigInt(assertInt32(a, 'a')) * BigInt(assertInt32(b, 'b')), INT32_MIN_BI, INT32_MAX_BI);
}

function div32(a, b) {
  const x = assertInt32(a, 'a');
  const y = assertInt32(b, 'b');
  if (y === 0) throw new StdlibFault('MathDivision', 'division by zero');
  if (x === INT32_MIN && y === -1) throw new StdlibFault('MathOverflow', 'INT32_MIN / -1 overflow');
  return (x / y) | 0;
}

function rem32(a, b) {
  const x = assertInt32(a, 'a');
  const y = assertInt32(b, 'b');
  if (y === 0) throw new StdlibFault('MathDivision', 'remainder by zero');
  if (x === INT32_MIN && y === -1) return 0;
  const r = x % y;
  return r === 0 ? 0 : r;
}

function abs32(a) {
  const x = assertInt32(a, 'a');
  if (x === INT32_MIN) throw new StdlibFault('MathOverflow', 'abs(INT32_MIN) overflow');
  return x < 0 ? -x : x;
}

// --- Core Numeric Functions ---

function clamp(value, min, max) {
  const x = assertSafeInt(value, 'value');
  const lo = assertSafeInt(min, 'min');
  const hi = assertSafeInt(max, 'max');
  if (lo > hi) throw new StdlibFault('MathRange', 'clamp requires min <= max');
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}

function clamp32(value, min, max) {
  const x = assertInt32(value, 'value');
  const lo = assertInt32(min, 'min');
  const hi = assertInt32(max, 'max');
  if (lo > hi) throw new StdlibFault('MathRange', 'clamp requires min <= max');
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}

function gcdBigInt(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function gcd(a, b) {
  const g = gcdBigInt(BigInt(assertSafeInt(a, 'a')), BigInt(assertSafeInt(b, 'b')));
  return checkedFromBigInt(g);
}

function gcd32(a, b) {
  const g = gcdBigInt(BigInt(assertInt32(a, 'a')), BigInt(assertInt32(b, 'b')));
  return checkedFromBigInt(g, INT32_MIN_BI, INT32_MAX_BI);
}

function lcm(a, b) {
  const x = BigInt(assertSafeInt(a, 'a'));
  const y = BigInt(assertSafeInt(b, 'b'));
  if (x === 0n || y === 0n) return 0;
  const ax = x < 0n ? -x : x;
  const ay = y < 0n ? -y : y;
  const g = gcdBigInt(ax, ay);
  return checkedFromBigInt((ax / g) * ay);
}

function lcm32(a, b) {
  const x = BigInt(assertInt32(a, 'a'));
  const y = BigInt(assertInt32(b, 'b'));
  if (x === 0n || y === 0n) return 0;
  const ax = x < 0n ? -x : x;
  const ay = y < 0n ? -y : y;
  const g = gcdBigInt(ax, ay);
  return checkedFromBigInt((ax / g) * ay, INT32_MIN_BI, INT32_MAX_BI);
}

function powBounded(base, exp, minBi, maxBi) {
  if (exp < 0) throw new StdlibFault('MathDomain', 'negative exponent is unsupported for integer pow');
  if (exp === 0) return 1;
  if (base === 0) return 0;
  if (base === 1) return 1;
  if (base === -1) return (exp % 2 === 0) ? 1 : -1;
  let result = 1n;
  let factor = BigInt(base);
  let e = BigInt(exp);
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result *= factor;
      if (result < minBi || result > maxBi) {
        throw new StdlibFault('MathOverflow', 'pow overflow');
      }
    }
    e >>= 1n;
    if (e > 0n) {
      factor *= factor;
      if (factor < minBi || factor > maxBi) {
        throw new StdlibFault('MathOverflow', 'pow overflow');
      }
    }
  }
  return checkedFromBigInt(result, minBi, maxBi);
}

function pow(base, exp) {
  return powBounded(assertSafeInt(base, 'base'), assertSafeInt(exp, 'exp'), SAFE_MIN_BI, SAFE_MAX_BI);
}

function pow32(base, exp) {
  return powBounded(assertInt32(base, 'base'), assertInt32(exp, 'exp'), INT32_MIN_BI, INT32_MAX_BI);
}

function isqrtBigInt(n) {
  if (n < 0n) throw new StdlibFault('MathDomain', 'isqrt requires non-negative integer');
  if (n < 2n) return n;
  // Exact binary-search / Newton convergence in BigInt (no IEEE-754 rounding errors).
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  for (;;) {
    const next = (x + n / x) >> 1n;
    if (next >= x) return x;
    x = next;
  }
}

function isqrt(n) {
  const x = assertSafeInt(n, 'n');
  if (x < 0) throw new StdlibFault('MathDomain', 'isqrt requires n >= 0');
  return Number(isqrtBigInt(BigInt(x)));
}

function isqrt32(n) {
  const x = assertInt32(n, 'n');
  if (x < 0) throw new StdlibFault('MathDomain', 'isqrt requires n >= 0');
  return Number(isqrtBigInt(BigInt(x)));
}

// --- Checked Fixed-Point Helpers ---

function assertScale(scale) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 9) {
    throw new StdlibFault('MathRange', 'fixed-point scale must be an integer between 0 and 9');
  }
  return scale;
}

function scaleFactorBigInt(scale) {
  return POW10_BI[assertScale(scale)];
}

const VALID_ROUNDING_MODES = new Set(['trunc', 'floor', 'ceil', 'half-even']);

function assertRounding(rounding) {
  if (!VALID_ROUNDING_MODES.has(rounding)) {
    throw new StdlibFault('MathOption', `unsupported rounding mode: ${rounding}`);
  }
  return rounding;
}

function divRoundBigInt(num, den, rounding = 'trunc') {
  assertRounding(rounding);
  if (den === 0n) throw new StdlibFault('MathDivision', 'fixed-point division by zero');
  let n = num;
  let d = den;
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  switch (rounding) {
    case 'trunc':
      return q;
    case 'floor':
      return n < 0n ? q - 1n : q;
    case 'ceil':
      return n > 0n ? q + 1n : q;
    case 'half-even': {
      const absR2 = (r < 0n ? -r : r) * 2n;
      if (absR2 < d) return q;
      if (absR2 > d) return n < 0n ? q - 1n : q + 1n;
      // Exact half: round to even quotient.
      return (q & 1n) === 0n ? q : (n < 0n ? q - 1n : q + 1n);
    }
    default:
      throw new StdlibFault('MathOption', `unsupported rounding mode: ${rounding}`);
  }
}

function fixedFromInt(integerValue, scale = 6) {
  const x = BigInt(assertSafeInt(integerValue, 'integerValue'));
  const factor = scaleFactorBigInt(scale);
  return checkedFromBigInt(x * factor);
}

function fixedFromDecimal(text, scale = 6) {
  assertScale(scale);
  if (typeof text !== 'string' || text.length === 0 || text.length > 64) {
    throw new StdlibFault('MathFormat', 'invalid decimal string');
  }
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) throw new StdlibFault('MathFormat', `invalid decimal syntax: ${text}`);
  const neg = m[1] === '-';
  const wholeStr = m[2];
  const fracStr = m[3] ?? '';
  if (fracStr.length > scale) {
    throw new StdlibFault('MathPrecision', `decimal fraction exceeds scale (${scale})`);
  }
  const paddedFrac = fracStr.padEnd(scale, '0');
  const combined = BigInt(wholeStr + paddedFrac);
  const signed = neg ? -combined : combined;
  return checkedFromBigInt(signed);
}

function fixedToString(rawValue, scale = 6) {
  assertScale(scale);
  const v = BigInt(assertSafeInt(rawValue, 'rawValue'));
  if (scale === 0) return v.toString();
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const factor = POW10_BI[scale];
  const whole = abs / factor;
  const frac = (abs % factor).toString().padStart(scale, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

function fixedAdd(a, b) {
  return checkedAdd(a, b);
}

function fixedSub(a, b) {
  return checkedSub(a, b);
}

function fixedMul(a, b, scale = 6, rounding = 'trunc') {
  const x = BigInt(assertSafeInt(a, 'a'));
  const y = BigInt(assertSafeInt(b, 'b'));
  const factor = scaleFactorBigInt(scale);
  assertRounding(rounding);
  return checkedFromBigInt(divRoundBigInt(x * y, factor, rounding));
}

function fixedDiv(a, b, scale = 6, rounding = 'trunc') {
  const x = BigInt(assertSafeInt(a, 'a'));
  const y = BigInt(assertSafeInt(b, 'b'));
  const factor = scaleFactorBigInt(scale);
  assertRounding(rounding);
  if (y === 0n) throw new StdlibFault('MathDivision', 'fixed-point division by zero');
  return checkedFromBigInt(divRoundBigInt(x * factor, y, rounding));
}

function fixedClamp(value, min, max) {
  return clamp(value, min, max);
}

function fixedAbs(value) {
  return checkedAbs(value);
}

function fixedSqrt(rawValue, scale = 6) {
  const v = BigInt(assertSafeInt(rawValue, 'rawValue'));
  if (v < 0n) throw new StdlibFault('MathDomain', 'fixedSqrt requires non-negative value');
  const factor = scaleFactorBigInt(scale);
  return checkedFromBigInt(isqrtBigInt(v * factor));
}

module.exports = {
  INT32_MIN,
  INT32_MAX,
  SAFE_MIN,
  SAFE_MAX,
  assertSafeInt,
  assertInt32,
  checkedAdd,
  checkedSub,
  checkedMul,
  checkedDiv,
  checkedRem,
  checkedAbs,
  add32,
  sub32,
  mul32,
  div32,
  rem32,
  abs32,
  clamp,
  clamp32,
  gcd,
  gcd32,
  lcm,
  lcm32,
  pow,
  pow32,
  isqrt,
  isqrt32,
  fixedFromInt,
  fixedFromDecimal,
  fixedToString,
  fixedAdd,
  fixedSub,
  fixedMul,
  fixedDiv,
  fixedClamp,
  fixedAbs,
  fixedSqrt,
};
