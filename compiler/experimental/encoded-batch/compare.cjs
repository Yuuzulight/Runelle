'use strict';
const resultFrame=require('./result');
// Only the external reference harness has filesystem access.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {run}=require('../../../runelle/pure');
const {pack,open}=require('./model');
const ir=require('./ir');
const wire=ir.lower(24);
const bytes=Buffer.alloc(2772);
assert.equal(fs.readSync(0,bytes,0,bytes.length,null),2771);
const source=bytes.subarray(0,2771);
assert.equal(createHash('sha256').update(source).digest('hex'),
  'd4b4fc64cdfd092f14cacea048467c0eca08109187d72941f0df60fd6440769c');
const temp=fs.mkdtempSync('/tmp/runelle-batch-');
const path=join(temp,'oracle.cjs');
let normalize;
try {
  fs.writeFileSync(path,source);
  normalize=require(path).normalizeAnalysisOutputs;
} finally {
  fs.rmSync(temp,{recursive:true,force:true});
}
const chart=fs.readFileSync(join(__dirname,'../chart-witness/chart.runelle'),'utf8');
let batches=0,entries=0,valid=0,invalid=0,absent=0,charts=0;
function compare(...texts) {
  const frame=pack(...texts);
  const outcome=ir.prepare(wire,frame).run(256);
  assert.deepEqual(outcome,open(frame).scan(24,256));
  const layout=resultFrame.prepare(wire,frame,256);
  assert.deepEqual(layout.read(layout.write()),outcome);
  const {kind,results}=outcome;
  assert.equal(kind,'Complete');
  // Unique legal names expose the actual decoder's acceptance, even
  // for empty data. The synthetic domain cannot hit Mana's byte caps.
  const files=texts.map((data,i)=>({name:'f'+i,data}));
  const kept=normalize({files}).files;
  const expectedCharts=[];
  for (const [i,result] of results.entries()) {
    const original=kept.find(f=>f.name===files[i].name);
    if (!original) {
      assert.deepEqual(result,{kind:texts[i]===null?'Absent':'Invalid'});
      if (texts[i]===null) absent++;
      else invalid++;
    } else {
      assert.equal(original.data,texts[i]);
      const decoded=Buffer.from(original.data,'base64');
      assert.deepEqual(result,{kind:'Valid',length:decoded.length,prefix:[...decoded.subarray(0,24)]});
      if (run(chart,Uint8Array.from(result.prefix))) expectedCharts.push({
        name:'Analysis chart',dataUrl:'data:image/png;base64,'+original.data
      });
      valid++;
    }
    entries++;
  }
  const actual=normalize({charts:texts.map(data=>({data}))});
  assert.deepEqual(actual,{charts:expectedCharts,files:[],tables:[]});
  charts+=actual.charts.length;
  batches++;
}
require('./corpus')(compare);
assert.equal(batches,1471);
assert.equal(entries,5684);
assert(charts>0 && absent>0 && valid+invalid+absent===entries);
console.log(JSON.stringify({batches,entries,valid,invalid,absent,charts}));
