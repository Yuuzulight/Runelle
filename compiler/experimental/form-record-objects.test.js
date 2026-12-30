'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const ir=require('./form-ir'),native=require('./form-native');

// Ordered, length-prefixed complete ELF objects from frozen #226
// 8ff7960c2208a6ad9decea50c42ee2dd6bd4f0a3. No binaries are loaded.
test('PairInput Linux objects remain byte-identical to the three frozen corpora',()=>{
  for (const [suffix,groups,total,expected] of [
    ['',[require('./form-pair-input-cases'),require('./form-span-input-cases')],8,
      '57cea11106913e26d13db65262c4311cb86562cfc3baed93335b9de73aa970df'],
    ['2',require('./form-pair-derived-cases'),13,
      '09a0cb874949e98403c024ed42847116081168cade70ea1d7ed9404f33539090'],
    ['3',require('./form-pair-variable-cases'),9,
      '3406cfd287f4d87d69863d2caafecaef7291096a68f577271acd7c9c30faf909']
  ]) {
    const hash=createHash('sha256');
    let count=0;
    for(const {programs} of groups) for(const source of programs) {
      const wire=ir['pairInput'+suffix].lower(source);
      const object=native['compilePairInput'+suffix](source,wire,'linux-x64');
      const n=Buffer.alloc(4);
      n.writeUInt32LE(object.length);
      hash.update(n).update(object);
      count++;
    }
    assert.equal(count,total);
    assert.equal(hash.digest('hex'),expected);
  }
});
