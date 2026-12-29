'use strict';

// Test-only. Cross-emission has no host dependency. The entire native
// phase, including temporary directory creation, belongs behind this gate.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { lower, verify } = require('../scalar');
const { sysvText, sysvPairText } = require('../x64');
const { compile, compilePair } = require('./linux-x64');
const { assembly } = require('./reference');
const { validate } = require('./validate');

function nativeOnly(platform,arch,stage) {
  if (platform !== 'linux' || arch !== 'x64')
    throw new Error('Unsupported native host: '+platform+'-'+arch);
  return stage();
}

function qualifyHost(sources,pair,stage,mode) {
  const compileSource = pair ? compilePair : compile;
  const text = pair ? sysvPairText : sysvText;
  const hosts = [['win32','x64'],['darwin','arm64'],['darwin','x64'],['linux','arm64']];
  const native = process.platform === 'linux' && process.arch === 'x64';
  if (!native) hosts.push([process.platform,process.arch]);
  let staged = 0;
  for (const [platform,arch] of hosts) {
    const target = platform+'-'+arch;
    assert.throws(()=>compileSource(sources[0],target),/^Error: Unsupported target$/);
    assert.throws(()=>nativeOnly(platform,arch,()=>{ staged++; }),/Unsupported native host/);
  }
  assert.equal(staged,0);
  for (const target of [undefined,null,'','linux-x64-extra','linux-x64\0'])
    assert.throws(()=>compileSource(sources[0],target),/^Error: Unsupported target$/);

  // Pin the #126 backend output, including typed trees, independent symbolic
  // listings and complete ELF bytes. The encoder here is shared with
  // compileSource. Only the Linux phase invokes an independent assembler.
  const digest = createHash('sha256');
  for (const source of sources) {
    const ir = lower(source);
    verify(ir);
    const again = lower(source);
    assert.deepEqual(again,ir);
    const listing = assembly(ir,pair);
    assert.equal(assembly(again,pair),listing);
    const {object,type} = compileSource(source,'linux-x64');
    assert.equal(type,ir.at(-1)[1]);
    assert.deepEqual(compileSource(source,'linux-x64'),{object,type});
    const code = text(ir);
    validate(object,code,pair);
    assert.throws(()=>validate(object,code,!pair),assert.AssertionError);
    for (const at of [18,196,414,471,480,object.length-1]) {
      const corrupt = Buffer.from(object);
      corrupt[at] ^= 1;
      assert.throws(()=>validate(corrupt,code,pair),assert.AssertionError);
    }
    digest.update(JSON.stringify(ir)).update(listing).update(object);
  }
  assert.equal(sources.length,pair ? 26 : 61);
  assert.equal(digest.digest('hex'),pair ? '2d5bd11a3fcf1fd8bfa86f66e689ecf16ba0d4a1255a5cad301b37127eb8d3ed' :
    'fec65dfbe0eaabe021cd4c52ad0c71327d54ce47188bb2fafc81142d702542eb');
  if (mode === undefined) console.log(sources.length,'verified Linux x64 IR, listings and ELF objects in memory');

  const run = () => nativeOnly(process.platform,process.arch,stage);
  if (native || mode !== undefined) return run();
  // Default foreign tests assert rejection. Explicit native modes above
  // must propagate rejection to their caller, never print benchmark data.
  assert.throws(run,/Unsupported native host/);
  console.log('Rejected native execution before staging on',process.platform,process.arch);
}

module.exports = { qualifyHost };
