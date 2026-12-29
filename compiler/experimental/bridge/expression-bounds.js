'use strict';
// Standalone storage proof over all ordered unary/binary shapes.
// No source, program bytes, assembler or native execution.
const assert=require('node:assert/strict');
const inventory=require('./expression-inventory');
inventory.fixtures();

// Each bound is an independent maximum for a shape. A literal takes
// five bytes while a reference needs one temporary compiler cell.
// Unary calls cost 22 bytes and a push, binary calls two pushes and
// 22 bytes. Arithmetic needs one push and at most 17 closing bytes.
// Direct calls dominate both the arithmetic size and trap stack.
function* shapes(nodes,levels) {
  if (nodes===1) {
    yield {bytes:5,cells:1,words:0};
    return;
  }
  if (!levels) return;
  for (const child of shapes(nodes-1,levels-1)) {
    yield {bytes:23+child.bytes,cells:3+child.cells,words:Math.max(child.words,3)};
  }
  for (let left=1;left<nodes-1;left++) {
    for (const a of shapes(left,levels-1)) for (const b of shapes(nodes-1-left,levels-1)) {
      // Retain the first result while evaluating the second. Both
      // arguments, the return PC and saved frame coexist at transfer.
      yield {bytes:24+a.bytes+b.bytes,cells:3+Math.max(a.cells,b.cells),
        words:Math.max(a.words,1+b.words,4)};
    }
  }
}
function limits(n,d) {
  let count=0,image=0,slots=0,stack=0;
  for (let i=2;i<=n;i++) for (const shape of shapes(i,d)) {
    count++;
    image=Math.max(image,75+shape.bytes);
    slots=Math.max(slots,shape.cells);
    stack=Math.max(stack,40+8*shape.words);
  }
  return {count,image,slots,stack};
}
const wide=limits(9,5);
assert.deepEqual([wide.image,wide.slots,wide.stack],[247,16,96]);
assert.equal(limits(10,5).image,270);
assert.equal(limits(9,6).slots,19);
assert(96<104);
const cellsEnd=4*(4096+248);
const traceEnd=17408+24+248+116+8*16;
assert(cellsEnd<=17408 && traceEnd===17924 && traceEnd+4<=18944);
assert(18944+8211<=27200);
console.log('WIDE storage maxima',wide);
