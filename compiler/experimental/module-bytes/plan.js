'use strict';

// Opt-in planner for program input Bytes importing pure scalar modules.
// Limits: <= 36 functions, call depth <= 16, branch depth <= 16,
//         instructions per frame <= 256, slots per frame <= 128,
//         params per function <= 8, at most 1 repeat site in entry.
const { lowerModulesBytes } = require('../../scalar');
const { fromScalarBytesIR } = require('../../../ir/schema');
const { validateBytesModule } = require('../../../ir/validator');

const LIMITS = Object.freeze({
  maxFunctions: 36,
  maxCallDepth: 16,
  maxBranchDepth: 16,
  maxInstructions: 256,
  maxSlots: 128,
  maxParams: 8,
  maxRepeats: 1,
});

const EXTENDED_LIMITS = Object.freeze({
  maxFunctions: 128,
  maxCallDepth: 32,
  maxBranchDepth: 32,
  maxInstructions: 512,
  maxSlots: 256,
  maxParams: 16,
  maxRepeats: 64,
});

function resolveLimits(options) {
  if (options === undefined) return LIMITS;
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw Error('Invalid module bytes options');
  }
  for (const key of Object.keys(options)) {
    if (key !== 'profile') {
      throw Error('Unexpected module bytes option: ' + key);
    }
  }
  const profile = options.profile === undefined ? 'default' : options.profile;
  if (profile === 'default') return LIMITS;
  if (profile === 'extended') return EXTENDED_LIMITS;
  throw Error('Unsupported module bytes profile: ' + String(profile));
}

function planBytesFunction(fn, sites = null, limits = LIMITS) {
  const slots = [];
  let count = 0;
  function block(body, outer, depth) {
    if (depth > limits.maxBranchDepth) {
      throw Error('Module bytes branch depth exceeds ' + limits.maxBranchDepth);
    }
    const scope = new Map(outer);
    function read(id) {
      if (!scope.has(id)) throw Error('Unbound slot');
      return scope.get(id);
    }
    const steps = [];
    for (const ins of body.instructions) {
      if (++count > limits.maxInstructions) {
        throw Error('Module bytes instruction limit exceeds ' + limits.maxInstructions);
      }
      const { op, cost } = ins;
      if (op === 'charge') {
        steps.push({ op, cost });
        continue;
      }
      const step = { op, cost };
      switch (op) {
        case 'repeat':
          if (!sites || sites.remaining === 0) {
            throw Error('Unsupported module bytes instruction: repeat');
          }
          sites.remaining--;
          step.count = read(ins.count);
          step.seed = read(ins.seed);
          step.callee = ins.callee;
          break;
        case 'param': step.param = ins.index; break;
        case 'input': break;
        case 'length': step.input = read(ins.input); break;
        case 'byte':
          step.input = read(ins.input);
          step.right = read(ins.index);
          break;
        case 'call':
          step.callee = ins.callee;
          step.args = ins.args.map(read);
          break;
        case 'const': step.value = ins.value; break;
        case 'copy': step.left = read(ins.src); break;
        case 'not': step.left = read(ins.operand); break;
        case 'add': case 'sub': case 'mul': case 'div': case 'eq': case 'lt':
          step.left = read(ins.lhs);
          step.right = read(ins.rhs);
          break;
        case 'if':
          step.left = read(ins.cond);
          step.yes = block(ins.then, scope, depth + 1);
          step.no = block(ins.else, scope, depth + 1);
          break;
        default:
          throw Error('Unsupported module bytes instruction: ' + op);
      }
      if (slots.length >= limits.maxSlots) {
        throw Error('Module bytes slot limit exceeds ' + limits.maxSlots);
      }
      step.out = slots.length;
      slots.push({ id: ins.id, type: ins.type });
      scope.set(ins.id, step.out);
      steps.push(step);
    }
    return { steps, result: read(body.terminator.value) };
  }
  const body = block(fn.body, new Map(), 0);
  return { type: fn.returnType, slots, body };
}

function planBytesModule(mod, options) {
  const limits = resolveLimits(options);
  validateBytesModule(mod);
  if (mod.functions.length > limits.maxFunctions || mod.entry !== mod.functions.length - 1) {
    throw Error('Module bytes profile requires at most ' + limits.maxFunctions + ' functions with entry last');
  }
  const sites = { remaining: limits.maxRepeats };
  const frames = mod.functions.map((fn, index) => {
    if (fn.params.length > limits.maxParams) {
      throw Error('Module bytes parameter limit exceeds ' + limits.maxParams);
    }
    const budget = limits === EXTENDED_LIMITS ? sites : (index === mod.entry ? sites : null);
    return { params: fn.params.map(p => p.type), ...planBytesFunction(fn, budget, limits) };
  });
  const depths = [];
  function depth(block) {
    let peak = 1;
    for (const s of block.steps) {
      if (s.op === 'call' || s.op === 'repeat') peak = Math.max(peak, 1 + depths[s.callee]);
      if (s.op === 'if') peak = Math.max(peak, depth(s.yes), depth(s.no));
    }
    return peak;
  }
  for (const frame of frames) {
    const peak = depth(frame.body);
    if (peak > limits.maxCallDepth) {
      throw Error('Module bytes call depth exceeds ' + limits.maxCallDepth + ' frames');
    }
    depths.push(peak);
  }
  return { entry: mod.entry, frames, depths };
}

function lowerModuleBytes(entry, libs, options) {
  const limits = resolveLimits(options);
  if (typeof entry !== 'string' || !Array.isArray(libs)) {
    throw Error('Invalid module sources');
  }
  if (limits === EXTENDED_LIMITS) {
    const { parseStructModulesBytes } = require('./bytes-linker');
    const { hasStructsInProgram, planStructModule } = require('./struct-sroa');
    const program = parseStructModulesBytes(entry, libs);
    if (program.hasStructDecl || hasStructsInProgram(program)) {
      return { ...planStructModule(program, limits), ir: null, mod: null };
    }
  }
  const ir = lowerModulesBytes(entry, libs);
  const mod = fromScalarBytesIR(ir);
  const plan = planBytesModule(mod, limits === LIMITS ? undefined : { profile: 'extended' });
  return { ...plan, ir, mod };
}

module.exports = { LIMITS, EXTENDED_LIMITS, resolveLimits, planBytesModule, lowerModuleBytes };
