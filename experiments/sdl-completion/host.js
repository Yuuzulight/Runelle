'use strict';
const { check, Fault } = require('../../runelle/check');
const { createRunner } = require('../../runelle');

// Trusted embedding only. A receipt belongs to one checked job, never to a
// process-wide note. Host permission for this cue is separate from its type.
async function execute(source, authorize, notify, signal) {
  const job = check(source);
  const [cue, read] = job.steps;
  if (job.steps.length !== 2 || cue.op !== 'cue' || read.op !== 'read' ||
      read.max !== 32 || job.result !== read.id) throw new Fault('Denied');

  let receipt = null;
  const runner = createRunner({
    limits: {elapsed:8000, live:32, calls:2, tokens:0},
    authorize: op => (op === 'cue' || op === 'read') && authorize(op) === true,
    completion: async (kind, request) => {
      if (kind !== 'Completion' || receipt !== null) throw new Fault('Denied');
      const result = await notify(request.signal);
      if (result.code !== 0) throw new Fault('Unavailable');
      if (result.stderr.length || !result.stdout.equals(Buffer.from('1024 1 768 256\n')))
        throw new Fault('Protocol');
      receipt = result.stdout.toString('ascii').trimEnd();
      return true;
    },
    note: {read: () => receipt},
  });
  const result = await runner.run(source, {signal});
  await result.drained;
  return result;
}

module.exports = { execute };
