'use strict';
const {verify}=require('./ir');

// Pure projections resolve to slot IDs. The verified effect chain visits
// each active slot once. Both entry points share the same quartet body.
function emitProgram(wire,batch) {
  const {cap,rows,end}=verify(wire);
  for (let i=0;i<(batch?4:1);i++) {
    const scan=rows[end[3][i]];
    if (scan[0]!=='base64' || rows[scan[3]][3]!==i || scan[4]!==i || scan[5]!==i+1)
      throw Error('Invalid scan');
  }
  const bytes=[],labels=new Map(),fix=[];
  const put=(...xs)=>bytes.push(...xs);
  const mark=name=>labels.set(name,bytes.length);
  function jump(to,cc) {
    if (cc===undefined) put(0xe9);
    else put(15,0x80+cc);
    fix.push([bytes.length,to]);
    put(0,0,0,0);
  }
  const eq=4,ne=5,below=2,above=7,atLeast=3;
  function clear(offset) { put(0xf3,15,0x7f,0x46,offset); }
  function read() {
    put(0x41,0x39,0xd1); jump('limit',atLeast);
    put(0x42,15,0xb7,0x44,0x4f,16,0x41,0xff,0xc1);
  }
  function emit(shift) {
    const skip='skip'+shift;
    put(0x41,0x39,0xcb); jump(skip,atLeast);
    put(0x44,0x89,0xd0,0xc1,0xe8,shift,0x42,0x88,0x44,0x1e,20);
    mark(skip);
    put(0x41,0xff,0xc3);
  }
  // Preserve input/output bases and the current slot across the inner loop.
  if (batch) put(0x41,0x54,0x41,0x55,0x41,0x56,0x49,0x89,0xfc,
    0x49,0x89,0xf5,0x45,0x31,0xf6);
  put(0x66,15,0xef,0xc0,0xf3,15,0x7f,6);
  for (let i=16;i<128;i+=16) clear(i);
  put(0x81,0xfa,0,1,0,0); jump('refuse',above);
  put(0x83,0xf9,cap); jump('refuse',ne);
  put(0x81,0x3f,69,66,48,49); jump('refuse',ne);
  if (batch) {
    put(0x83,0x7f,4,4); jump('refuse',above);
    put(0x66,0x89,0x56,8);
    mark('slot');
    put(0x45,0x3b,0x74,0x24,4); jump('finish',atLeast);
    put(0x47,15,0xb7,0x44,0x74,8);
  } else {
    put(0x83,0x7f,4,1); jump('refuse',ne);
    put(0x44,15,0xb7,0x47,8);
  }
  put(0x45,0x31,0xc9,0x45,0x31,0xdb);
  put(0x41,0x81,0xf8,255,255,0,0); jump('absent',eq);
  put(0x41,0x81,0xf8,128,0,0,0); jump('refuse',above);
  if (batch) {
    put(0x4a,0x8d,4,0x47,0x4d,0x8d,0x94,0x24,0,2,0,0,0x4c,0x39,0xd0);
    jump('refuse',above);
  }
  put(0x41,0xf6,0xc0,3); jump('invalid',ne);
  mark('group');
  put(0x45,0x39,0xc1); jump('valid',eq);
  put(0x45,0x31,0xd2);
  mark('unit');
  read();
  for (const [c,cc,target] of [
    ['=',eq,'pad'],['+',eq,'plus'],['/',eq,'slash'],['0',below,'invalid'],
    ['9',6,'digit'],['A',below,'invalid'],['Z',6,'upper'],
    ['a',below,'invalid'],['z',above,'invalid']
  ]) {
    put(0x83,0xf8,c.charCodeAt(0)); jump(target,cc);
  }
  put(0x83,0xe8,97-26); jump('append');
  mark('upper'); put(0x83,0xe8,65); jump('append');
  mark('digit'); put(0x83,0xc0,52-48); jump('append');
  mark('plus'); put(0xb8,62,0,0,0); jump('append');
  mark('slash'); put(0xb8,63,0,0,0);
  mark('append');
  put(0x41,0xc1,0xe2,6,0x41,9,0xc2,0x41,0xf6,0xc1,3); jump('unit',ne);
  emit(16); emit(8); emit(0); jump('group');

  mark('pad');
  put(0x45,0x39,0xc1); jump('one',eq);
  put(0x41,0x8d,0x41,1,0x44,0x39,0xc0); jump('invalid',ne);
  read(); // Final '=' must be read before testing unused bits.
  put(0x83,0xf8,61); jump('invalid',ne);
  put(0x41,0xf6,0xc2,15); jump('invalid',ne);
  emit(4); jump('valid');
  mark('one');
  put(0x41,0xf6,0xc2,3); jump('invalid',ne);
  emit(10); emit(2);

  mark('valid');
  put(0xc6,0x46,16,3,0x44,0x88,0x5e,17,0x41,0x39,0xcb,
    0x44,15,0x47,0xd9,0x44,0x88,0x5e,18);
  jump('complete');
  mark('absent');
  if (batch) put(0x45,0x31,0xc0);
  put(0xc6,0x46,16,1); jump('complete');
  // Two overlapping stores cover exactly one 28-byte item.
  mark('invalid'); clear(16); clear(batch?28:32); put(0xc6,0x46,16,2);
  if (batch) {
    mark('complete');
    // Subtract consumed units but advance the payload by declared length.
    put(0x44,0x29,0xca,0x4a,0x8d,0x3c,0x47,0x48,0x83,0xc6,28,0x41,0xff,0xc6);
    jump('slot');
    mark('finish');
    put(0x4c,0x89,0xee,0xc6,0x46,4,1,0x44,0x88,0x76,5,
      0x44,15,0xb7,0x4e,8,0x41,0x29,0xd1);
    jump('done');
    mark('limit');
    put(0x4c,0x89,0xee);
    for (let i=16;i<128;i+=16) clear(i);
    put(0xc6,0x46,4,2,0x44,0x88,0x76,12,0x44,0x88,0x4e,13,0x44,15,0xb7,0x4e,8);
    mark('done');
    put(0xc7,6,69,82,48,49,0x88,0x4e,6,0x66,0x44,0x89,0x4e,10,0x31,0xc0);
    jump('restore');
    mark('refuse');
    put(0x4c,0x89,0xee,0xf3,15,0x7f,6);
    for (let i=16;i<128;i+=16) clear(i);
    put(0xb8,1,0,0,0);
    mark('restore');
    put(0x41,0x5e,0x41,0x5d,0x41,0x5c,0xc3);
  } else {
    mark('complete'); put(0x66,0xc7,0x46,4,1,1); jump('done');
    mark('limit'); clear(16); clear(32); put(0xc6,0x46,4,2,0x44,0x88,0x4e,13);
    mark('done');
    put(0xc7,6,69,82,48,49,0x88,0x4e,6,0x66,0x89,0x56,8,
      0x66,0x44,0x89,0x4e,10,0x31,0xc0,0xc3);
    mark('refuse'); put(0xb8,1,0,0,0,0xc3);
  }
  const code=Buffer.from(bytes);
  for (const [at,name] of fix) {
    if (!labels.has(name)) throw Error('Missing target');
    code.writeInt32LE(labels.get(name)-at-4,at);
  }
  const header=Buffer.from(require('./leaf')().subarray(0,480));
  for (const offset of [160,424]) header.writeBigUInt64LE(BigInt(code.length),offset);
  return Buffer.concat([header,code]);
}
module.exports={compile:wire=>emitProgram(wire,false),compileBatch:wire=>emitProgram(wire,true)};
