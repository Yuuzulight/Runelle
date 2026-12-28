'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRunner } = require('../../../../runelle');

const source = fs.readFileSync(path.join(__dirname, 'greet.runelle'), 'utf8');

function parseArgs(argv) {
  const opts = { mode: 'single', iters: 1, caseName: 'ok' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mode') opts.mode = argv[++i];
    else if (arg === '--iters') opts.iters = Number(argv[++i]);
    else if (arg === '--case') opts.caseName = argv[++i];
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!Number.isInteger(opts.iters) || opts.iters < 1) {
    throw new Error('Invalid --iters');
  }
  return opts;
}

function makeHost(caseName) {
  let hostCalls = 0;
  const host = createRunner({
    note: {
      read() {
        hostCalls++;
        if (caseName === 'missing') return null;
        if (caseName === 'limit') return 'x'.repeat(65);
        return 'Hello, Runelle!';
      },
    },
    authorize: op => caseName !== 'denied' && op === 'read',
  });
  return { host, getHostCalls: () => hostCalls };
}

async function runCase(caseName) {
  const { host, getHostCalls } = makeHost(caseName);
  const out = await host.run(source);
  await out.drained;
  if (out.stats && out.stats.charged !== 0) {
    throw new Error('Accounting leak: charged=' + out.stats.charged);
  }
  return { out, hostCalls: getHostCalls() };
}

async function main() {
  const { mode, iters, caseName } = parseArgs(process.argv.slice(2));
  if (mode === 'single') {
    const { out } = await runCase(caseName);
    if (out.error) {
      console.error(out.error.code);
      process.exitCode = 1;
      return;
    }
    console.log(out.value);
    return;
  }
  if (mode === 'loop') {
    const { host, getHostCalls } = makeHost('ok');
    let last = '';
    for (let i = 0; i < iters; i++) {
      const out = await host.run(source);
      await out.drained;
      if (out.error) {
        console.error(out.error.code);
        process.exitCode = 1;
        return;
      }
      if (out.stats.charged !== 0 || out.stats.calls !== 1) {
        throw new Error('Unexpected stats in loop');
      }
      last = out.value;
    }
    if (getHostCalls() !== iters) {
      throw new Error('Host callback mismatch');
    }
    console.log(last);
    return;
  }
  throw new Error('Unknown mode: ' + mode);
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
