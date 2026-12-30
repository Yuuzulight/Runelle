'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {main}=require('./repro-check');

test('Linux x64 3-stage self-hosting reaches bit-identical fixed point across two builds',
  {skip:process.platform!=='linux'||process.arch!=='x64'},()=>{
    const report=main();
    assert.equal(report.status,'ok');
    assert.equal(report.stage2EqualsStage3,true);
    assert.equal(report.pack2EqualsPack3,true);
    assert.equal(report.runAEqualsRunB,true);
    assert.equal(report.noNodeOrRustInStages123,true);
    assert.equal(report.noGnuAsForPackagerEmission,true);
    assert.equal(report.provenanceVerified,true);
    assert.equal(report.artifacts.nativeDriverVerified,true);
    assert(report.artifacts.conformanceChecks>=24);
  });
