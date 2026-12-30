'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');

test('pinned offline archive builds twice, moves, verifies and removes only intact installs', t => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),'Runelle offline archive ')));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3}));
  const env = {PATH:tmp,TEMP:tmp,TMP:tmp,TMPDIR:tmp};
  if (process.platform==='win32') env.WINDIR = env.SystemRoot = process.env.SystemRoot;
  function node(args, status=0, input, cwd=tmp) {
    const p = spawnSync(process.execPath,args,{env,cwd,input,timeout:15000,maxBuffer:65536});
    if (p.error) throw p.error;
    assert.equal(p.status,status,String(p.stderr));
    if (status) assert.equal(p.stdout.length,0);
    return p.stdout;
  }
  const source = path.join(__dirname,'archive.cjs');
  const copy = path.join(tmp,'offline tool.cjs');
  const archive = path.join(tmp,'offline pack');
  const fresh = path.join(tmp,'new install');
  const moved = path.join(tmp,'moved install');
  const run = (...args) => node([copy,...args]);
  const refuse = (...args) => node([copy,...args],1);
  const hash = b => createHash('sha256').update(b).digest('hex');
  const pin = '3a899e39cb233064f0e19daf681d854d21dbba1d32f498cfa81afcba9dfc94e3';
  node([source,'build',archive]);
  node([source,'build','second']);
  const bytes = fs.readFileSync(archive);
  assert.equal(bytes.length,59661);
  assert.equal(hash(bytes),pin);
  assert.deepEqual(bytes,fs.readFileSync(path.join(tmp,'second')));
  node([source,'build',archive],1);
  fs.copyFileSync(source,copy);
  // From here use only the copied trusted tool and an archive, no checkout.
  run('verify',archive);
  const edited = Buffer.from(bytes);
  edited[edited.length-1] ^= 1;
  for (const invalid of [edited, bytes.subarray(1), Buffer.concat([bytes,Buffer.of(0)])]) {
    fs.writeFileSync(path.join(tmp,'bad'),invalid);
    refuse('verify','bad');
    refuse('install','bad',fresh);
    assert(!fs.existsSync(fresh));
  }
  run('install',archive,fresh);
  refuse('install',archive,fresh);
  fs.renameSync(fresh,moved);
  run('check',moved);
  const limited = ['--permission','--allow-fs-read=.','--no-global-search-paths'];
  const tensor = "const t=require('./runtime/tensor');console.log(t.reduce(t.Tensor.vector([2,3]),'sum',{axis:0}).toArray())";
  assert.equal(String(node([...limited,'-e',tensor],0,undefined,moved)).trim(),'[ 5 ]');
  const raw = Buffer.from('0080ff7f0000ffff','hex');
  const wav = mode => [...limited,'runtime/wav/cli.js',mode+'-pcm16','48000-stereo'];
  const encoded = node(wav('encode'),0,raw,moved);
  assert.equal(encoded.length,52);
  assert.deepEqual(node(wav('decode'),0,encoded,moved),raw);
  const cli = path.join(moved,'runtime/wav/cli.js');
  const original = fs.readFileSync(cli);
  function protectedTree() {
    refuse('check',moved);
    refuse('remove',moved);
    assert(fs.existsSync(path.join(moved,'runtime/tensor/index.js')));
  }
  const extra = path.join(moved,'user notes');
  fs.writeFileSync(extra,'keep');
  protectedTree();
  assert.equal(fs.readFileSync(extra,'utf8'),'keep');
  fs.unlinkSync(extra);
  fs.writeFileSync(cli,Buffer.alloc(original.length));
  protectedTree();
  fs.unlinkSync(cli);
  protectedTree();
  if (process.platform !== 'win32') {
    fs.symlinkSync(copy,cli);
    protectedTree();
    fs.unlinkSync(cli);
  }
  fs.writeFileSync(cli,original);
  const marker = path.join(moved,'RUNELLE-LIBRARIES.sha256');
  const manifest = fs.readFileSync(marker);
  fs.unlinkSync(marker);
  protectedTree();
  fs.writeFileSync(marker,manifest);
  run('remove',moved);
  assert(!fs.existsSync(moved));
  assert.equal(hash(fs.readFileSync(archive)),pin);
  refuse('remove',moved);
});
