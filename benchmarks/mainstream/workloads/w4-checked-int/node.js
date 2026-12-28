'use strict';

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

function checked(v) {
  if (v < INT32_MIN || v > INT32_MAX) throw new Error('Overflow');
  return v | 0;
}

function add(a, b) { return checked(a + b); }
function sub(a, b) { return checked(a - b); }
function mul(a, b) { return checked(a * b); }
function div(a, b) {
  if (b === 0) throw new Error('Division');
  if (a === INT32_MIN && b === -1) throw new Error('Overflow');
  return Math.trunc(a / b) | 0;
}

function mix(acc, i) {
  if (sub(i, mul(div(i, 2), 2)) === 0) {
    return add(sub(acc, div(sub(0, add(i, 7)), 2)), mul(sub(i, 200), 3));
  }
  if (i < 200) {
    return sub(add(acc, div(add(i, 11), 3)), sub(i, 100));
  }
  return add(sub(acc, div(add(i, 5), 3)), sub(i, 150));
}

function boundary(v) {
  return add(v, add(div(sub(INT32_MIN, 0), 2), sub(add(INT32_MAX, 0), 1073741823)));
}

function runCase(caseName, iters) {
  switch (caseName) {
    case 'valid': {
      let acc = 17;
      for (let i = 0; i < iters; i++) {
        acc = mix(acc, i);
      }
      return boundary(acc);
    }
    case 'boundary_min': return sub(INT32_MIN, 0);
    case 'boundary_max': return add(INT32_MAX, 0);
    case 'overflow_add': return add(INT32_MAX, 1);
    case 'overflow_sub': return sub(INT32_MIN, 1);
    case 'overflow_mul': return mul(65536, 65536);
    case 'overflow_div_min': return div(INT32_MIN, -1);
    case 'div_zero': return div(1, 0);
    default: throw new Error('Unknown case: ' + caseName);
  }
}

function parseArgs(argv) {
  let caseName = 'valid';
  let iters = 350;
  let repeat = 1;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--case') caseName = argv[++i];
    else if (arg === '--iters') iters = Number(argv[++i]);
    else if (arg === '--repeat') repeat = Number(argv[++i]);
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!Number.isInteger(iters) || iters < 0) throw new Error('Invalid --iters');
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('Invalid --repeat');
  return { caseName, iters, repeat };
}

try {
  const { caseName, iters, repeat } = parseArgs(process.argv.slice(2));
  let last = 0;
  for (let r = 0; r < repeat; r++) {
    last = runCase(caseName, iters);
  }
  console.log(String(last));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
