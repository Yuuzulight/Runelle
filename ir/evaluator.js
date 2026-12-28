'use strict';

const { DEFAULT_FUEL, MAX_REPEAT, checkedArith } = require('./schema');
const { validateModule } = require('./validator');

class IRFault extends Error {
  constructor(code) {
    super(code);
    this.name = 'IRFault';
    this.code = code;
  }
}

function evaluateModule(mod, options = {}) {
  validateModule(mod);
  const initialFuel = options.fuel === undefined ? DEFAULT_FUEL : options.fuel;
  if (!Number.isInteger(initialFuel) || initialFuel < 0) {
    throw new RangeError('Fuel budget must be a non-negative integer');
  }
  const args = options.args === undefined ? [] : options.args;
  const fnIndex = options.fnIndex === undefined ? mod.entry : options.fnIndex;
  if (!Number.isInteger(fnIndex) || fnIndex < 0 || fnIndex >= mod.functions.length) {
    throw new RangeError('Function index out of range');
  }
  const targetFn = mod.functions[fnIndex];
  if (!Array.isArray(args) || args.length !== targetFn.params.length) {
    throw new RangeError('Argument count mismatch');
  }

  let fuel = initialFuel;

  function charge(cost) {
    if (fuel < cost) {
      fuel = 0;
      throw new IRFault('Limit');
    }
    fuel -= cost;
  }

  function execBlock(block, paramValues, outerEnv) {
    const env = new Map(outerEnv);
    for (const inst of block.instructions) {
      charge(inst.cost);
      if (inst.op === 'charge') continue;

      let value;
      switch (inst.op) {
        case 'const':
          value = inst.value;
          break;
        case 'param':
          value = paramValues[inst.index];
          break;
        case 'copy':
          value = env.get(inst.src);
          break;
        case 'not':
          value = 1 - env.get(inst.operand);
          break;
        case 'lt':
          value = env.get(inst.lhs) < env.get(inst.rhs) ? 1 : 0;
          break;
        case 'eq':
          value = env.get(inst.lhs) === env.get(inst.rhs) ? 1 : 0;
          break;
        case 'add':
        case 'sub':
        case 'mul':
        case 'div': {
          const res = checkedArith(inst.op, env.get(inst.lhs), env.get(inst.rhs));
          if (!res.ok) throw new IRFault(res.fault);
          value = res.value;
          break;
        }
        case 'if': {
          const cond = env.get(inst.cond);
          value = execBlock(cond !== 0 ? inst.then : inst.else, paramValues, env);
          break;
        }
        case 'call': {
          const callArgs = inst.args.map(name => env.get(name));
          value = execFunction(inst.callee, callArgs);
          break;
        }
        case 'repeat': {
          const count = env.get(inst.count);
          let acc = env.get(inst.seed);
          if (count < 0 || count > MAX_REPEAT) throw new IRFault('Limit');
          for (let i = 0; i < count; i++) {
            acc = execFunction(inst.callee, [acc, i]);
          }
          value = acc;
          break;
        }
        default:
          throw new Error('Unexpected opcode during evaluation: ' + inst.op);
      }
      env.set(inst.id, value);
    }
    return env.get(block.terminator.value);
  }

  function execFunction(index, paramValues) {
    const fn = mod.functions[index];
    return execBlock(fn.body, paramValues, new Map());
  }

  try {
    const raw = execFunction(fnIndex, args);
    const value = targetFn.returnType === 'Bool' ? Boolean(raw) : raw;
    return {
      ok: true,
      raw,
      value,
      returnType: targetFn.returnType,
      fuelUsed: initialFuel - fuel,
      fuelRemaining: fuel,
    };
  } catch (err) {
    if (err instanceof IRFault) {
      return {
        ok: false,
        fault: err.code,
        fuelUsed: initialFuel - fuel,
        fuelRemaining: fuel,
      };
    }
    throw err;
  }
}

module.exports = {
  IRFault,
  evaluateModule,
};
