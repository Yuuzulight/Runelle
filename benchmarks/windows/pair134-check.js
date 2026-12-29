'use strict';
// Baseline instruction block from Windows job 162377943482, DUMPBIN
// 14.52.37032.0. The byte-free column below is a synthetic witness.
// Test only the pinned checkout and the fixed trusted listing.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {parseListing}=require('./pair134-listing');
const src=path.resolve(process.argv[2],'compiler/experimental/windows-pair');
const fixture=require(src+'-fixtures').fixtures.find(f=>f.name==='repeat-mixed-threshold');
const {validateObject,decode}=require(src+'-validate');
const leaf=validateObject(require(src).compilePair(fixture.source,'windows-x64').object);
assert.equal(require('node:crypto').createHash('sha256').update(leaf).digest('hex'),
  '54d7d4be3624b392fbc90dc27ccd3b97da854bb187e379c8c7fb9ea967be6642');
const listing=fs.readFileSync(path.join(__dirname,'pair134-baseline.txt'),'utf8').replaceAll('\r\n','\n');
const plain=listing.replace(/^ {20}00\n/gm,'').replace(/^(  [0-9A-F]{16}: ).{19}/gm,'$1');
const va=0x140001000n;
const result=parseListing(listing,plain,va,leaf);
assert.deepEqual(result.instructions.map(i=>i.instruction.split(' ')[0]),decode(leaf).map(s=>s.split(' ')[0]));
assert.equal(result.rawRows.length,33);
assert.deepEqual(result.instructions.filter(i=>i.bytes.length===14).map(i=>i.offset),[6,23]);
assert.deepEqual(parseListing(listing.replaceAll('\n','\r\n'),plain,va,leaf),result);
const tail=' '.repeat(20)+'00';
const malformed=[
  [tail+'\n',''],[tail,tail+'\n'+tail],[tail,tail+' 00'],[tail,tail+' cmp'],
  [tail,tail.slice(1)],[tail,tail.slice(0,-1)],[tail,tail+'0'],[tail,'\n'+tail],
  [tail,tail+'\n '],[tail,tail+'\n  Summary'],[tail,' '.repeat(20)+'FF'],
  ['44 8B C1','44 8B C2'],['44 8B C1','44 8B  C1'],['44 8B C1','44 8B CX'],
  ['100D:','100C:'],['100D:','100E:'],['100D:','1006:'],['100D:','000D:'],
  ['cmp ','add '],['2710h','2711h'],['cmp ','db '],['cmp ','00  cmp '],
  ['  Summary',tail+'\n  Summary'],['  Summary',''],['  Summary','  Summary\n'+tail],
  ['  0000000140001000:',tail+'\n  0000000140001000:'],
  ['  0000000140001003:',tail+'\n  0000000140001003:'],
  ['  000000014000105B: C3                 ret\n','']
];
for(const [from,to] of malformed){
  assert.ok(listing.includes(from));
  assert.throws(()=>parseListing(listing.replace(from,to),plain,va,leaf),assert.AssertionError);
}
assert.throws(()=>parseListing(listing,plain.replace('100D:','100C:'),va,leaf),assert.AssertionError);
assert.throws(()=>parseListing(listing,plain,va,leaf.subarray(0,-1)),assert.AssertionError);
assert.throws(()=>parseListing(listing,plain,va,Buffer.concat([leaf,Buffer.of(0)])),assert.AssertionError);
// Same flattened bytes but the last 00 is attributed to the next row.
// Even a shifted next address must fail against the byte-free boundaries.
const moved=listing.replace(tail+'\n','').replace('100D: 77 47   ','100C: 00 77 47');
assert.throws(()=>parseListing(moved,plain,va,leaf),assert.AssertionError);
console.log('92 bytes, 31 instructions, two wrapped compares,',malformed.length+4,'negative controls passed');
