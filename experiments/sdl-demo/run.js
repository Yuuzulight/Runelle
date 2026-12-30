'use strict';
const child = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { runResult } = require('../../runelle/pure');
const { check } = require('../../runelle/check');
const frame = require('../sdl-frame/frame');
const pcm = require('../sdl-pcm/pcm');
const manifest = require('./manifest.json');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const faults = new Map([
  ['--cancel', 'Cancelled after verified cleanup'],
  ['--failure', 'Queue abort after verified cleanup'],
  ['--mismatch', 'Protocol'],
]);

function preflight() {
  function source(kind, file) {
    const bytes = fs.readFileSync(path.join(__dirname, '../sdl-' + kind, file));
    if (digest(bytes) !== manifest[kind].sources[file]) throw Error('Source mismatch ' + file);
    return bytes.toString('utf8');
  }
  check(source('frame', 'render.runelle'));
  check(source('pcm', 'submit.runelle'));
  const tile = runResult(source('frame', 'tile.runelle'), undefined, 'Frame');
  const block = runResult(source('pcm', 'probes.runelle'), undefined, 'Pcm');
  const samples = digest(pcm.encode(block));
  if (digest(frame.encode(tile)) !== manifest.frame.payloadSha256 ||
      digest(frame.reference(tile.pixels)) !== manifest.frame.receiptSha256 ||
      samples !== manifest.pcm.payloadSha256 || samples !== manifest.pcm.receiptSha256)
    throw Error('Payload or receipt mismatch');
}

function plan(args) {
  let i = 0;
  const jobs = [];
  for (let slot = 0; slot < 2; slot++) {
    const start = i;
    const driver = args[i++];
    const kind = driver === '--allow-dummy-video' ? 'frame' :
      driver === '--allow-dummy-audio' ? 'pcm' : null;
    if (!kind || jobs.some(job => job.kind === kind) || args[i++] !== '--allow-' + kind ||
        args[i++] !== manifest[kind].payloadSha256) throw Error('Denied');
    const mode = faults.has(args[i]) ? args[i++] : undefined;
    if (mode && (jobs[0]?.mode || (kind === 'frame' && mode === '--failure'))) throw Error('Denied');
    jobs.push({kind, mode, flags:args.slice(start, i)});
  }
  if (i !== args.length) throw Error('Denied');
  return jobs;
}

function run(args) {
  const jobs = plan(args);
  preflight();
  return jobs.map(({kind, mode, flags}) => {
    const cli = kind === 'frame' ? require.resolve('../sdl-frame/run') : require.resolve('../sdl-pcm/run');
    const out = child.spawnSync(process.execPath, [cli, ...flags], {
      cwd:path.resolve(__dirname, '../..'), env:{PATH:'/usr/bin:/bin'},
      timeout:12000, killSignal:'SIGINT', maxBuffer:1024,
    });
    const fault = faults.get(mode);
    const expected = manifest[kind].receiptSha256;
    if (out.error || out.signal || out.status !== (fault ? 1 : 0) ||
        !out.stderr.equals(Buffer.from(fault ? fault + '\n' : '')) ||
        !out.stdout.equals(Buffer.from(fault ? '' : expected + '\n')))
      throw Error('Unverified ' + kind + ' outcome');
    return fault ? {job:kind, fault} : {job:kind, sha256:out.stdout.toString('ascii').trimEnd()};
  });
}

if (require.main === module) {
  try {
    const results = run(process.argv.slice(2));
    console.log(JSON.stringify(results));
    if (results.some(job => job.fault)) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
module.exports = { run, preflight };
