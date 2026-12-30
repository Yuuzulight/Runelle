'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { runResult } = require('../../runelle/pure');
const { check, Fault } = require('../../runelle/check');
const { createRunner } = require('../../runelle');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const read = name => fs.readFileSync(require.resolve(name), 'utf8');

function record(value, fields) {
  if (!value || Object.getPrototypeOf(value) !== null || !Object.isFrozen(value) ||
      Object.keys(value).join(',') !== fields) throw Error('Frame schema');
}

function encode(frame) {
  record(frame, 'width,height,pixels');
  const {width, height, pixels} = frame;
  if (width !== 4 || height !== 3 || !Array.isArray(pixels) ||
      !Object.isFrozen(pixels) || pixels.length !== 12) throw Error('Frame length');
  const rgba = [];
  for (const pixel of pixels) {
    record(pixel, 'red,green,blue,alpha');
    const channels = [pixel.red, pixel.green, pixel.blue, pixel.alpha];
    if (!channels.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ||
        ![0,255].includes(pixel.alpha)) throw Error('Frame channel');
    rgba.push(...channels);
  }
  return Buffer.from(rgba);
}

// Independent of RDV2 packet offsets and SDL texture pitch.
function reference(pixels) {
  const rgb = Buffer.alloc(64 * 48 * 3);
  for (let y = 0; y < 48; y++) {
    for (let x = 0; x < 64; x++) {
      const p = x >= 30 && x < 34 && y >= 22 && y < 25 ?
        pixels[(y - 22) * 4 + x - 30] : null;
      rgb.set(p && p.alpha ? [p.red, p.green, p.blue] : [13,23,37], (y * 64 + x) * 3);
    }
  }
  return rgb;
}

// Only the trusted CLI supplies the fixed renderer. Each returned function
// closes over a single validated source snapshot and is spent before launch.
function prepare(args, render) {
  const mode = args[3];
  if ((args.length !== 3 && !(args.length === 4 && ['--cancel','--mismatch'].includes(mode))) ||
      args[0] !== '--allow-dummy-video' || args[1] !== '--allow-frame') throw Error('Denied');
  const frame = runResult(read('./tile.runelle'), undefined, 'Frame');
  const rgba = encode(frame);
  if (args[2] !== digest(rgba)) throw Error('Denied');
  const source = read('./render.runelle');
  const job = check(source);
  if (job.steps.length !== 2 || job.steps[0].op !== 'cue' || job.steps[1].op !== 'read' ||
      job.steps[1].max !== 64 || job.steps[1].id !== job.result ||
      job.required.join(',') !== 'cue,read') throw Error('Denied');
  const packet = Buffer.concat([Buffer.from('RDV2'), Buffer.from([1,1,0,0,64,48,13,23,37,30,22,4,3]), rgba]);
  const expected = reference(frame.pixels);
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
        const rgb = await render(packet, mode, signal, controller);
        if (mode === '--cancel' || !Buffer.isBuffer(rgb) || !rgb.equals(expected))
          throw new Fault('Protocol');
        if (mode === '--mismatch') throw new Fault('Unavailable');
        receipt = digest(rgb);
        return true;
      },
      note:{read: () => receipt},
    });
    const out = await runner.run(source, {signal:controller.signal});
    await out.drained;
    if (out.stats?.charged !== 0) throw Error('Undrained');
    if (out.error) throw Error(out.error.code);
    if (out.stats.calls !== 2 || out.value !== digest(expected)) throw Error('Protocol');
    return out.value;
  };
}
module.exports = { prepare, encode, reference };
