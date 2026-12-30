'use strict';
const fs = require('node:fs');
const path = require('node:path');
const child = require('node:child_process');
const { runResult } = require('../../runelle/pure');
const { receipt } = require('../sdl-dimensions/size');

const proposals = new WeakSet();
const modes = new Map([
  ['--cancel', 'Cancelled CooperativeCancel calls=1'],
  ['--timeout', 'Unavailable CooperativeTimeout calls=1'],
  ['--failure', 'Unavailable LostClose calls=1'],
  ['--cleanup-failure', 'Cancelled CleanupFailed calls=1'],
]);

function prepare(layout, edge, mode) {
  const axis = ['portrait', 'landscape'].indexOf(layout);
  if (axis < 0 || typeof edge !== 'string' || edge.length !== 2 || !/^[0-9]{2}$/.test(edge) ||
      (mode !== undefined && !modes.has(mode))) throw Error('Invalid input');
  const source = fs.readFileSync(require.resolve('./layout.runelle'), 'utf8');
  const size = runResult(source, Buffer.from([axis, Number(edge)]), 'WindowSize');

  // A nominal type check alone does not pin the fields or their meaning.
  const short = Number(edge);
  if (!Object.isFrozen(size) || Object.getPrototypeOf(size) !== null ||
      Object.keys(size).join(',') !== 'width,height' ||
      ![size.width, size.height].every(n => Number.isInteger(n) && n >= 16 && n <= 64) ||
      size.width !== (axis ? short * 2 : short) || size.height !== (axis ? short : short * 2))
    throw Error('Invalid WindowSize');
  const job = Object.freeze({size, mode});
  proposals.add(job);
  return job;
}

function authorize(job, grants) {
  if (!proposals.has(job)) throw Error('Denied');
  const {size, mode} = job;
  if (!Array.isArray(grants) || grants.length !== 5) throw Error('Denied');
  const approved = [grants[0], grants[1], grants[2], grants[3], grants[4]];
  if (approved[0] !== '--allow-dummy-video' ||
      approved[1] !== '--allow-dummy-audio' || approved[2] !== '--allow-synthetic-events' ||
      approved[3] !== '--allow-size' || approved[4] !== size.width + 'x' + size.height)
    throw Error('Denied');

  // Only one permit can be issued per immutable proposal. A wrong job
  // cannot spend it. Mark spent before starting the fixed launcher.
  if (!proposals.delete(job)) throw Error('Denied');
  let spent = false;
  return function dispatch(candidate) {
    if (candidate !== job || spent) throw Error('Denied');
    spent = true;
    const result = child.spawnSync(process.execPath, [
      require.resolve('../sdl-dimensions/run'), ...approved.slice(0, 3),
      String(size.width), String(size.height), ...(mode ? [mode] : []),
    ], {
      cwd:path.resolve(__dirname, '../..'), env:{PATH:'/usr/bin:/bin'},
      timeout:25000, maxBuffer:4096, killSignal:'SIGINT',
    });
    if (result.error || result.signal) throw Error('Interrupted');
    if (result.status !== 0 || result.stderr.length || mode) {
      if (mode && result.status === 1 && !result.stdout.length &&
          result.stderr.equals(Buffer.from(modes.get(mode) + '\n')))
        throw Error(modes.get(mode));
      throw Error('No verified completion');
    }
    receipt(size, result.stdout);
    return result.stdout.toString('ascii').trimEnd();
  };
}

module.exports = { prepare, authorize };
