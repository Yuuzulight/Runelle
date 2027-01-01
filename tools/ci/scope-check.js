'use strict';
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

function decode(png, hz) {
  assert.equal(png.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 128);
  assert.equal(png.readUInt16BE(24), 0x0806);
  const chunks = [];
  for (let i=8; i<png.length;) {
    const end = i + 8 + png.readUInt32BE(i);
    assert.ok(end+4 <= png.length);
    if (zlib.crc32) assert.equal(zlib.crc32(png.subarray(i+4,end)),png.readUInt32BE(end));
    if (png.toString('ascii',i+4,i+8)==='IDAT') chunks.push(png.subarray(i+8,end));
    i = end+4;
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  assert.equal(raw.length, 128*1025);
  const rgba = Buffer.alloc(128*1024);
  for (let y=0; y<128; y++) {
    assert.equal(raw[y*1025],0);
    raw.copy(rgba,y*1024,y*1025+1,(y+1)*1025);
  }
  const pixel = (x,y) => rgba.readUInt32BE((y*256+x)*4);
  assert.equal(pixel(0,0),0x0b1726ff);
  assert.equal(pixel(32,24),0x223a4dff);
  assert.equal(pixel(64,8),hz===125 ? 0xffb753ff : 0x223a4dff);
  assert.equal(pixel(192,8),hz===250 ? 0xffb753ff : 0x223a4dff);
  for (let x=0;x<256;x++) {
    const y = 72-Math.trunc(45*Math.sin(2*Math.PI*hz*x/8000));
    assert.equal(pixel(x,y),0x6af4c5ff,`trace ${hz} Hz at ${x}`);
  }
  return rgba;
}

function pcm(wav,hz) {
  assert.equal(wav.length,556);
  assert.equal(wav.subarray(0,44).toString('hex'),
    '524946462402000057415645666d74201000000001000100401f0000803e0000020010006461746100020000');
  for(let i=0;i<256;i++){
    const expected=Math.round(32767*0.75*Math.sin(2*Math.PI*hz*i/8000));
    assert.equal(wav.readInt16LE(44+i*2),expected || 0);
  }
  return wav.subarray(44);
}

function verifyExporter(invoke){
  for(const args of [[],['--png'],['--other','125'],['--wav','0'],['--png','250','extra']])
    invoke('scope',args,2);
  let hash=14695981039346656037n;
  for(const hz of [125,250]){
    const output=flag=>invoke('scope',[flag,String(hz)]);
    const rgba=decode(output('--png'),hz);
    const samples=pcm(output('--wav'),hz);
    for(const data of [rgba,samples])
      for(const b of data) hash=BigInt.asUintN(64,(hash^BigInt(b))*1099511628211n);
  }

  assert.equal(hash,16599367774752304053n);
  return hash;
}

function verifyMonitor(invoke,hash){
  for(const args of [[],['--video'],['--dummy','extra']])invoke('monitor',args,2);
  for(const name of ['monitor','cancel','monitor']){
    const result=invoke(name,['--dummy'],name==='cancel'?4:0);
    if(name==='monitor') assert.equal(result.toString().replace(/\r\n/g,'\n'),hash+'\n');
  }
}
module.exports={verifyExporter,verifyMonitor};
