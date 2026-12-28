'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const single = require('../lowering/single');
const { lowerFiles } = require('./cli');
const original = single.compile;
const args = ['source', 'out'];
const sentinel = Buffer.from([255, 0, 17]);
let calls = 0;
let input;

function inspect(expected) {
  assert.deepEqual(fs.readdirSync('.').sort(), expected ? ['out','source'] : ['source']);
  assert.deepEqual(fs.readFileSync('source'), input);
  if (expected) assert.deepEqual(fs.readFileSync('out'), expected);
}

function cli(status, stderr, preload = false) {
  const flags = preload ? ['--require', require.resolve('./fixture-late')] : [];
  const child = spawnSync(process.execPath, [...flags, require.resolve('./lower'), ...args],
    { timeout: 10000, encoding: 'utf8' });
  assert.ifError(child.error);
  assert.equal(child.status, status, child.stderr);
  assert.equal(child.stdout, '');
  assert.match(child.stderr, stderr);
}

async function fixtures() {
  const cwd = process.cwd();
  const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lower-'));
  try {
    process.chdir(scratch);
    single.compile = bytes => {
      calls++;
      assert.deepEqual(bytes, input);
      return original(bytes);
    };
    for (const text of ['program return 007','program return add(1,0)',
      'program return add ( 001 , 02 ) ']) {
      input = Buffer.from(text);
      fs.writeFileSync('source', input);
      const { records } = original(input);
      assert.ok(records);
      const expected = Buffer.from(JSON.stringify({ records }) + '\n');
      calls = 0;
      await lowerFiles(args);
      assert.equal(calls, 1);
      inspect(expected);
      fs.unlinkSync('out');
      cli(0, /^$/);
      inspect(expected);
      fs.writeFileSync('out', sentinel);
      cli(1, /^NotCommitted EEXIST/);
      inspect(sentinel);
      fs.unlinkSync('out');
      cli(2, /^Committed CleanupFailed\r?\nCleanup unlink UnlinkFault /, true);
      const residue = fs.readdirSync('.').filter(n => n.startsWith('.runelle-'));
      assert.equal(residue.length, 1);
      assert.deepEqual(fs.readFileSync(residue[0]), expected);
      fs.unlinkSync(residue[0]);
      inspect(expected);
      fs.unlinkSync('out');
    }
    for (const [text, code, start, stop] of [
      ['',1,0,0], ['program return add(1 2)',6,21,22],
      ['program return 1\0',10,16,17], ['x'.repeat(256),11,32,256],
      ['program return 1000',13,15,19]
    ]) {
      input = Buffer.from(text);
      fs.writeFileSync('source', input);
      const fault = -((code * 257 + start) * 257 + stop);
      assert.deepEqual(original(input), { fault });
      const diagnostic = JSON.stringify({ fault, code, start, stop });
      calls = 0;
      await assert.rejects(lowerFiles(args), { committed: false, message: diagnostic });
      assert.equal(calls, 1);
      inspect();
      fs.writeFileSync('out', sentinel);
      cli(1, new RegExp('^NotCommitted ' + diagnostic + '\\r?\\n$'));
      inspect(sentinel);
      fs.unlinkSync('out');
    }
    input = Buffer.alloc(257);
    fs.writeFileSync('source', input);
    calls = 0;
    await assert.rejects(lowerFiles(args), /SizeLimit/);
    await assert.rejects(lowerFiles(['source','SOURCE']), /Alias/);
    await assert.rejects(lowerFiles(['source','../out']), /UnsafeName/);
    await assert.rejects(lowerFiles(args, AbortSignal.abort()), /Cancelled/);
    assert.equal(calls, 0);
    inspect();
  } finally {
    single.compile = original;
    process.chdir(cwd);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
fixtures().catch(error => { console.error(error); process.exitCode = 1; });
