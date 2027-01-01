'use strict';
// Preload only in the worker process running the unchanged first test.
const path = require('node:path');
if (process.argv[1]?.endsWith('incremental.test.js')) {
  const dir = path.dirname(path.resolve(process.argv[1]));
  const phases = {};
  let recording = false;
  const round = ms => Math.round(ms * 100) / 100;
  function measure(module, name, report) {
    const original = module[name];
    module[name] = function (...args) {
      if (!recording) return original.apply(this, args);
      const start = performance.now();
      const before = process.resourceUsage();
      const value = original.apply(this, args);
      const after = process.resourceUsage();
      const wall = round(performance.now() - start);
      const cpu = round((after.userCPUTime + after.systemCPUTime - before.userCPUTime - before.systemCPUTime) / 1000);
      phases[name] = [wall, cpu, after.involuntaryContextSwitches - before.involuntaryContextSwitches];
      if (report) report(value);
      return value;
    };
  }
  const store = require(path.join(dir, 'store'));
  for (const name of ['discoverRunelleFiles','loadStore','buildWorkspaceIndex','computeAffected','saveStore'])
    measure(store, name);
  measure(require(path.join(dir, 'checker')), 'checkDefinitions');
  const fast = require(path.join(dir, 'runelle-fast'));
  measure(fast, 'runIncrementalCheck', value => {
    const { elapsedMs, _internal, ...semantic } = value;
    const digest = require('node:crypto').createHash('sha256').update(JSON.stringify(semantic)).digest('hex');
    console.log('SCC_RESULT', JSON.stringify({elapsedMs, digest, checked:value.checkedDefs,
      cached:value.cachedDefs, reparsed:value.filesReparsed, phases}));
  });
  const wrapped = fast.runIncrementalCheck;
  let calls = 0;
  fast.runIncrementalCheck = function (...args) {
    recording = ++calls === 4;
    return wrapped.apply(this, args);
  };
}
