'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { runResult } = require('../../runelle/pure');
const { check, Fault } = require('../../runelle/check');
const { createRunner } = require('../../runelle');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const read = name => fs.readFileSync(require.resolve(name), 'utf8');
const golden = Buffer.from('0080ff7f0000ffff010000003412ccedfffe0001ff0000ffff7f008000000000', 'hex');

function record(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== null || !Object.isFrozen(value) ||
      Object.keys(value).join(',') !== keys) throw Error('PCM schema');
}

function encode(pcm) {
  record(pcm, 'rate,channels,bits,signed,little,frames');
  if (pcm.rate !== 8000 || pcm.channels !== 2 || pcm.bits !== 16 ||
      pcm.signed !== true || pcm.little !== true) throw Error('PCM format');
  if (!Array.isArray(pcm.frames) || !Object.isFrozen(pcm.frames) || pcm.frames.length !== 8)
    throw Error('PCM length');
  const bytes = Buffer.alloc(32);
  let offset = 0;
  for (const frame of pcm.frames) {
    record(frame, 'left,right');
    for (const sample of [frame.left, frame.right]) {
      if (!Number.isInteger(sample) || sample < -32768 || sample > 32767) throw Error('PCM range');
      offset = bytes.writeInt16LE(sample, offset);
    }
  }
  if (!bytes.equals(golden)) throw Error('PCM fixture');
  return bytes;
}

function prepare(args, submit) {
  const mode = args[3];
  if ((args.length !== 3 && !(args.length === 4 && ['--cancel','--failure','--mismatch'].includes(mode))) ||
      args[0] !== '--allow-dummy-audio' || args[1] !== '--allow-pcm') throw Error('Denied');
  const bytes = encode(runResult(read('./probes.runelle'), undefined, 'Pcm'));
  if (args[2] !== digest(bytes)) throw Error('Denied');
  const source = read('./submit.runelle');
  const job = check(source);
  if (job.steps.length !== 2 || job.steps[0].op !== 'cue' || job.steps[1].op !== 'read' ||
      job.steps[1].max !== 64 || job.steps[1].id !== job.result ||
      job.required.join(',') !== 'cue,read') throw Error('Denied');
  const packet = Buffer.concat([Buffer.from('RPC1'), Buffer.from([64,31,2,16,1,1,8,0]), bytes]);
  let spent = false;
  return async function dispatch(controller) {
    if (spent) throw Error('Denied');
    spent = true;
    let receipt = null, started = false;
    const runner = createRunner({
      limits:{elapsed:8000, live:64, calls:2, tokens:0},
      authorize: op => op === 'cue' || op === 'read',
      completion: async (kind, {signal}) => {
        if (started || kind !== 'Completion') throw new Fault('Denied');
        started = true;
        const echo = await submit(packet, mode, signal, controller);
        if (!Buffer.isBuffer(echo) || !echo.equals(bytes)) throw new Fault('Protocol');
        if (mode) throw new Fault('Unavailable');
        receipt = digest(echo);
        return true;
      },
      note:{read: () => receipt},
    });
    const out = await runner.run(source, {signal:controller.signal});
    await out.drained;
    if (out.stats?.charged !== 0) throw Error('Undrained');
    if (out.error) throw Error(out.error.code);
    if (out.stats.calls !== 2 || out.value !== digest(golden)) throw Error('Protocol');
    return out.value;
  };
}
module.exports = { prepare, encode };
