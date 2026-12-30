'use strict';
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const sha=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
function read(name,digest) {
  const text=readFileSync(join(__dirname,'../../../../stdlib',name+'.runelle'),'utf8').replaceAll('\r\n','\n');
  assert.equal(sha(text),digest);
  return text;
}
const entry=read('examples/negative','e3cda874659465e82f38caf3b5d138bf01053e95593f969e37a8ac84eb79ee9f');
const sources=[
  read('decimal','813671b72b85994cc454810d4e8751cd820d88de61771249d093ca578783ddbb'),
  read('ascii','4efee914a1c52af4f813ababc5722fe42ea2825e3903c7e25f55be0350fc6c4e'),
  read('bounds','534820e0e0e014cb8c0500c6daacf7b84d06659d44f2253b2bcaaf5fdc1f3cd9'),
  read('scalar','10da2f6dbbd9fe84d9e6526d83047912ceef56615564260db0c50eb411b2eb07')
];
// Pin exactly the three transitively used declarations. Keep all calls.
const declarations=sources.slice(0,3).reverse().map(s=>s.split('export fn ')[1].split('\nfn ')[0].trim()).map(s=>'fn '+s);
const source=entry.replace('import decimal.decodeDigit',declarations.join('\n'));
module.exports={entry,sources,source,sha};
