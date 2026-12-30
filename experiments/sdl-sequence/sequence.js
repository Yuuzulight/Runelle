'use strict';
const { check } = require('../../runelle/check');

const grants = ['--allow-dummy-video', '--allow-dummy-audio', '--allow-synthetic-events'];
const failures = new Map([
  ['--deny', 'Denied'],
  ['--cancel', 'Cancelled CooperativeCancel calls=1'],
  ['--timeout', 'Unavailable CooperativeTimeout calls=1'],
  ['--failure', 'Unavailable LostClose calls=1'],
]);

// Validate the entire finite plan before starting even the first job.
// No omitted grant is supplied from a previous slot.
function plan(args) {
  let i = 0;
  function take(expected) {
    if (args[i++] !== expected) throw Error('Invalid job grants or order');
  }
  function slot(name, mode) {
    const start = i;
    if (mode !== '--deny') for (const grant of grants) take(grant);
    return {name, mode, flags:args.slice(start, i)};
  }
  take('--first');
  const first = slot('first');
  take('--second');
  const mode = args[i++];
  if (!failures.has(mode)) throw Error('Expected a denial or failure case');
  const jobs = [first, slot('second', mode)];
  if (i < args.length) {
    take('--recover');
    jobs.push(slot('recovery'));
  }
  if (i !== args.length) throw Error('Unexpected argument');
  return jobs;
}

function budget(source) {
  const job = check(source);
  if (job.steps.length !== 2 || job.steps[0].op !== 'cue' || job.steps[1].op !== 'read' ||
      job.steps[1].max !== 32 || job.steps[1].id !== job.result ||
      job.required.join(',') !== 'cue,read' || job.count !== 2 || job.elapsed !== 8000 ||
      job.live !== 32 || job.total !== 0) throw Error('Unexpected job budget or operations');
}

function validate(job, result) {
  const error = failures.get(job.mode);
  const expected = error ? '' : '1024 1 768 256\n';
  if (result.error || result.signal || result.status !== (error ? 1 : 0) ||
      !result.stdout.equals(Buffer.from(expected)) ||
      !result.stderr.equals(Buffer.from(error ? error + '\n' : '')))
    throw Error(job.name + ' returned an unexpected outcome');
  if (!error) return {job:job.name, calls:2, receipt:result.stdout.toString('ascii').trimEnd()};
  return {job:job.name, calls:job.mode === '--deny' ? 0 : 1, fault:error.split(' calls=')[0]};
}

function sequence(args, source, launch) {
  const jobs = plan(args);
  budget(source);
  return jobs.map(job => validate(job, launch(job)));
}

module.exports = { sequence };
