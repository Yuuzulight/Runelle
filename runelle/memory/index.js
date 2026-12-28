'use strict';

const { check } = require('../check');
const { DEFAULT_MEMORY_LIMITS, resolveMemoryLimits, MemoryBudget, BoundedArena } = require('./budget');
const { LifetimeEnv } = require('./lifetime');
const { verifyOwnership } = require('./ownership');

function verifyMemory(program, options = {}) {
  return verifyOwnership(program, options);
}

// Bridge Runelle's checked job core (runelle/check.js) directly into M9's
// ownership, borrow, lifetime, and copy/live/traversal verifier.
function verifyRunelleJob(source, options = {}) {
  const job = check(source);
  const body = [];
  let borrowCounter = 0;
  const liveCap = Math.min(job.live, options.limits?.maxLiveBytes ?? DEFAULT_MEMORY_LIMITS.maxLiveBytes);
  const slotSizes = new Map();
  let currentLive = 0;

  for (const step of job.steps) {
    if (step.op === 'parallel') {
      for (const child of step.children) {
        body.push({ op: 'alloc', name: child.id, size: child.max, line: child.at });
        slotSizes.set(child.id, child.max);
        currentLive += child.max;
      }
      continue;
    }
    if (step.op === 'drop') {
      body.push({ op: 'drop', target: step.id, line: step.at });
      currentLive = Math.max(0, currentLive - (slotSizes.get(step.id) ?? 0));
      slotSizes.delete(step.id);
      continue;
    }
    if (step.op === 'compare') {
      const b0 = '_cmp_a_' + (++borrowCounter);
      const b1 = '_cmp_b_' + (++borrowCounter);
      const reserve = Math.max(0, liveCap - currentLive);
      body.push({ op: 'borrow', mode: 'shared', target: step.args[0], as: b0, line: step.at });
      body.push({ op: 'borrow', mode: 'shared', target: step.args[1], as: b1, line: step.at });
      body.push({ op: 'read', target: b0, line: step.at });
      body.push({ op: 'read', target: b1, line: step.at });
      body.push({ op: 'endBorrow', name: b1, line: step.at });
      body.push({ op: 'endBorrow', name: b0, line: step.at });
      body.push({ op: 'alloc', name: step.id, size: reserve, line: step.at });
      slotSizes.set(step.id, reserve);
      currentLive += reserve;
      continue;
    }
    if (step.id) {
      body.push({ op: 'alloc', name: step.id, size: step.max, line: step.at });
      slotSizes.set(step.id, step.max);
      currentLive += step.max;
    }
  }

  const limits = {
    ...(options.limits ?? {}),
    maxLiveBytes: liveCap,
  };

  const report = verifyOwnership(
    {
      body,
      return: { kind: 'owned', target: job.result },
    },
    { ...options, limits },
  );

  return Object.freeze({
    job,
    memory: report,
  });
}

module.exports = {
  DEFAULT_MEMORY_LIMITS,
  resolveMemoryLimits,
  MemoryBudget,
  BoundedArena,
  LifetimeEnv,
  verifyOwnership,
  verifyMemory,
  verifyRunelleJob,
};
