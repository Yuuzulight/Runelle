'use strict';
const assert=require('node:assert/strict');
const {hash}=require('./corpus');

// Recognize exactly the reviewed wasm-ld output, including its unused
// default memory and stack global. Only the function body is retained.
function isolate(b) {
  assert.equal(hash(b),'010bb8719b2266270e87d731b257d3481b881dda806ac222bf36fbcc7f057998','Link');
  const prefix='0061736d0100000001070160027f7f017e03020100';
  const linkerFields='05030100020608017f01418088040b071702066d656d6f72790200';
  const name='0a70617274735f776f72640000';
  const header=Buffer.from(prefix+linkerFields+name,'hex');
  assert(b.subarray(0,header.length).equals(header));
  const code=b.subarray(header.length);
  // Closed instruction sequence. No calls, memory, table or global access.
  const reference=Buffer.from([
    '0a8a0101870102037e017f', // one function, three i64 locals and one i32
    '024020014180807e6a41ffff7b4d0d00', // branch to trap if y is outside i16
    '420021020240024020010d00', // remainder zero, test divisor
    '4280808080808080012103420021040c010b', // Division
    '02402000418080808078470d002001417f470d00', // INT_MIN and -1
    '42808080808080c0002103420021040c010b', // Overflow
    '2000200020016d220520016c6b41ffff0371ad4220862102', // (x - q*y) low 16 << 32
    '2005ad2104420021030b20042002842003840f0b000b' // unsigned q | r | status
  ].join(''),'hex');
  assert(code.equals(reference),'Instructions');
  const image=Buffer.concat([Buffer.from(prefix+'070e01'+name,'hex'),code]);
  assert.equal(hash(image),'d8cfb0e3ae726531dc0aa45f0722326c15e30b6b3993d1affaed7d78432a9f40','Module');
  return image;
}
module.exports={isolate};
