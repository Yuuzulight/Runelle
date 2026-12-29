'use strict';
function checked(n) {
  if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647) throw new RangeError(n);
  return n;
}
let x = 7;
for (let i = 0; i < 512; ++i) {
  x = i < 256 ? checked(x + checked(i * 3)) : checked(x - Math.trunc(i / 3));
}
console.log(x);
