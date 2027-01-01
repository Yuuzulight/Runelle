'use strict';
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const min = -(1n<<63n), max = ~min;

// Enumerate the selected cells with unbounded arithmetic before summing.
// Neither the end formula nor the nested reduction is shared with the source.
function oracle(row) {
  const [start,h,w,pitch] = row.slice(10);
  if (start<0n || h<1n || h>10n || w<1n || pitch<w || pitch>10n) return [0n,2n];
  const cells = [];
  for (let k=0n;k<h*w;k++) {
    const index = start + (k/w)*pitch + k%w;
    if (index>=10n) return [0n,2n];
    cells.push(row[index]);
  }
  let sum = 0n;
  for (const x of cells) {
    sum += x;
    if (sum<min || sum>max) return [0n,3n];
  }
  return [sum,0n];
}

module.exports = function rect(rc,shell) {
  const data = [1n,-2n,4n,-8n,16n,-32n,64n,-128n,256n,-512n];
  const rows = [
    [...data,1n,3n,1n,4n], [...data,0n,2n,5n,5n],
    [max,1n,-1n,...data.slice(3),0n,3n,1n,1n],
    [min,-1n,1n,...data.slice(3),0n,1n,3n,3n],
    [max,max,min,...data.slice(3),0n,2n,1n,2n],
    [max,1n,...data.slice(2),0n,2n,2n,9n]
  ];
  assert.deepEqual(rows.map(oracle),[[-546n,0n],[-341n,0n],[0n,3n],[0n,3n],[-1n,0n],[0n,2n]]);
  for (const x of [min,-1n,11n,1n<<32n,max]) {
    for (let i=0;i<4;i++) {
      const shape = [0n,2n,2n,3n];
      shape[i] = x;
      rows.push([...data,...shape]);
    }
  }
  for (const shape of [[0n,0n,1n,1n],[0n,1n,0n,1n],[0n,2n,2n,1n],[10n,1n,1n,1n]])
    rows.push([...data,...shape]);
  const valid = [], grid = [];
  for (let start=0n;start<10n;start++)
    for (let h=1n;h<=10n;h++)
      for (let w=1n;w<=10n;w++)
        for (let pitch=1n;pitch<=10n;pitch++) {
          const row = [...data,start,h,w,pitch];
          grid.push(row);
          if (oracle(row)[1]===0n) valid.push(row);
        }
  assert.equal(valid.length,550);
  const remaining = 257-rows.length;
  for (let i=0;i<remaining;i++) {
    const shape = valid[Math.floor(i*(valid.length-1)/(remaining-1))].slice(10);
    rows.push([...data.map(x=>x*BigInt(i+1)),...shape]);
  }
  if (rc) {
    const bytes = execFileSync(rc,['--target','wasm32',join(__dirname,'rect.runelle')]);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),'249daa53809d92747fa756d50a73e7cda87c0ddbd75ccdc469fb5be8f1fe8661');
    const payload = JSON.stringify({
      bytes:Array.from(bytes),
      cases:[...rows,...grid].map(row=>[row.map(String),oracle(row).map(String)])
    });
    const result = require('./rect-cases')(JSON.parse(payload));
    assert.deepEqual(result,[780,9475,2]);
    if (shell) {
      assert.match(execFileSync(shell,['--version']).toString().trim(),/^JavaScript-C128\.\d+\.\d+$/);
      const out = execFileSync(shell,[join(__dirname,'rect-cases.js')],{input:payload+'\n',timeout:15000});
      assert.deepEqual(JSON.parse(out),result);
      console.log('V8 and SpiderMonkey matched [returns, range traps, overflow traps]',result);
    }
  }
  const word = x=>'0x'+BigInt.asUintN(64,x).toString(16)+'ULL';
  return {input:rows.map(r=>r.map(word)),expected:rows.map(r=>oracle(r).map(word))};
};

if (require.main===module) {
  assert.equal(process.argv.length,4,'Expected trusted rc6 and js128 paths');
  module.exports(process.argv[2],process.argv[3]);
}
