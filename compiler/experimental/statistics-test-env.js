'use strict';

// CI exports MSVC paths for the bootstrap and other native suites.
// Statistics must discover its own tools. Isolate just these test children,
// preserving explicit overrides from the refusal and interpreter cases.
module.exports = function statisticsTestEnv(overrides) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (['RUNELLE_LINK','RUNELLE_KERNEL32'].includes(key.toUpperCase())) delete env[key];
  }
  return { ...env, ...overrides };
};
