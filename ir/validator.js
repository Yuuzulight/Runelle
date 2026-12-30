'use strict';

const {
  IR_VERSION,
  BYTES_IR_VERSION,
  MAX_FUEL,
  MAX_FUNCTIONS,
  MAX_INSTRUCTIONS,
  MAX_ARITY,
  MAX_DEPTH,
  MAX_HEIGHT,
  VALID_TYPES,
  BINARY_ARITH_OPS,
  BINARY_CMP_OPS,
  MODULE_KEYS,
  FUNCTION_KEYS,
  PARAM_KEYS,
  BLOCK_KEYS,
  TERMINATOR_KEYS,
  INSTRUCTION_KEYS,
  BYTES_INSTRUCTION_KEYS,
  IDENTIFIER_RE,
  isInt32,
  isBoolWord,
} = require('./schema');

class IRValidationError extends Error {
  constructor(code, message, path = '$') {
    super(code + ' at ' + path + ': ' + message);
    this.name = 'IRValidationError';
    this.code = code;
    this.path = path;
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function fail(code, message, path) {
  throw new IRValidationError(code, message, path);
}

function assertAllowedKeys(obj, allowed, path, kind) {
  if (!isPlainObject(obj)) fail('SCHEMA_ERROR', kind + ' must be a plain object', path);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      fail('EXTRA_FIELD', 'Unexpected field "' + key + '" on ' + kind, path + '.' + key);
    }
  }
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
      fail('SCHEMA_ERROR', 'Missing required field "' + key + '" on ' + kind, path + '.' + key);
    }
  }
}

function assertIdentifier(value, path, label) {
  if (typeof value !== 'string' || !IDENTIFIER_RE.test(value)) {
    fail('SCHEMA_ERROR', label + ' must be a valid identifier', path);
  }
}

function assertType(value, path) {
  if (!VALID_TYPES.has(value)) {
    fail('TYPE_ERROR', 'Unknown type "' + String(value) + '"', path);
  }
}

function assertCost(cost, minCost, path) {
  if (typeof cost !== 'number' || !Number.isInteger(cost) || cost < minCost || cost > MAX_FUEL) {
    fail(
      'FUEL_BUDGET_ERROR',
      'Cost must be an integer in [' + minCost + ', ' + MAX_FUEL + ']',
      path
    );
  }
}

function checkModule(mod, allowBytes) {
  const expectedVersion = allowBytes ? BYTES_IR_VERSION : IR_VERSION;
  const instKeys = allowBytes ? BYTES_INSTRUCTION_KEYS : INSTRUCTION_KEYS;
  assertAllowedKeys(mod, MODULE_KEYS, '$', 'module');
  if (mod.version !== expectedVersion) {
    fail('SCHEMA_ERROR', 'Unsupported IR version "' + String(mod.version) + '"', '$.version');
  }
  if (!Array.isArray(mod.functions) || mod.functions.length === 0 || mod.functions.length > MAX_FUNCTIONS) {
    fail('SCHEMA_ERROR', 'functions must be a non-empty array within limit', '$.functions');
  }
  if (!Number.isInteger(mod.entry) || mod.entry < 0 || mod.entry >= mod.functions.length) {
    fail('INVALID_CONTROL_FLOW', 'entry index out of range', '$.entry');
  }

  const seenNames = new Set();
  const fnHeights = [];
  let totalInstructions = 0;

  for (let fnIndex = 0; fnIndex < mod.functions.length; fnIndex++) {
    const fn = mod.functions[fnIndex];
    const fnPath = '$.functions[' + fnIndex + ']';
    assertAllowedKeys(fn, FUNCTION_KEYS, fnPath, 'function');
    assertIdentifier(fn.name, fnPath + '.name', 'function name');
    if (seenNames.has(fn.name)) {
      fail('DUPLICATE_BINDING', 'Duplicate function name "' + fn.name + '"', fnPath + '.name');
    }
    seenNames.add(fn.name);

    if (!Array.isArray(fn.params) || fn.params.length > MAX_ARITY) {
      fail('SCHEMA_ERROR', 'params must be an array of at most ' + MAX_ARITY + ' items', fnPath + '.params');
    }
    if (fnIndex === mod.entry && fn.params.length !== 0) {
      fail('INVALID_CONTROL_FLOW', 'Entry function must take zero parameters', fnPath + '.params');
    }

    const paramNames = new Set();
    for (let pIndex = 0; pIndex < fn.params.length; pIndex++) {
      const param = fn.params[pIndex];
      const pPath = fnPath + '.params[' + pIndex + ']';
      assertAllowedKeys(param, PARAM_KEYS, pPath, 'param');
      assertIdentifier(param.name, pPath + '.name', 'parameter name');
      if (paramNames.has(param.name)) {
        fail('DUPLICATE_BINDING', 'Duplicate parameter "' + param.name + '"', pPath + '.name');
      }
      paramNames.add(param.name);
      assertType(param.type, pPath + '.type');
    }

    assertType(fn.returnType, fnPath + '.returnType');

    const definedInFn = new Set();

    function checkBlock(block, scope, expectedTerminator, expectedType, depth, path) {
      if (depth > MAX_DEPTH) {
        fail('FUEL_BUDGET_ERROR', 'Block nesting depth exceeds ' + MAX_DEPTH, path);
      }
      if (!isPlainObject(block)) {
        fail('INVALID_CONTROL_FLOW', 'Block must be a plain object', path);
      }
      if (!Object.prototype.hasOwnProperty.call(block, 'terminator') || block.terminator == null) {
        fail(
          expectedTerminator === 'return' ? 'MISSING_RETURN' : 'INVALID_CONTROL_FLOW',
          'Block is missing required ' + expectedTerminator + ' terminator',
          path + '.terminator'
        );
      }
      assertAllowedKeys(block, BLOCK_KEYS, path, 'block');
      if (!Array.isArray(block.instructions)) {
        fail('SCHEMA_ERROR', 'instructions must be an array', path + '.instructions');
      }

      const localScope = new Map(scope);
      let minCost = 0;
      let maxHeight = 0;

      function requireRef(name, refPath, requiredType) {
        if (typeof name !== 'string' || !localScope.has(name)) {
          fail('DANGLING_BINDING', 'Reference to undefined binding "' + String(name) + '"', refPath);
        }
        const actual = localScope.get(name);
        if (requiredType && actual !== requiredType) {
          fail(
            'TYPE_ERROR',
            'Expected operand of type ' + requiredType + ', got ' + actual,
            refPath
          );
        }
        return actual;
      }

      function bindId(id, type, idPath) {
        assertIdentifier(id, idPath, 'binding id');
        if (definedInFn.has(id)) {
          fail('DUPLICATE_BINDING', 'Binding "' + id + '" is already defined in function', idPath);
        }
        definedInFn.add(id);
        localScope.set(id, type);
      }

      for (let i = 0; i < block.instructions.length; i++) {
        const inst = block.instructions[i];
        const iPath = path + '.instructions[' + i + ']';
        if (++totalInstructions > MAX_INSTRUCTIONS) {
          fail('FUEL_BUDGET_ERROR', 'Total instruction count exceeds ' + MAX_INSTRUCTIONS, iPath);
        }
        if (!isPlainObject(inst)) {
          fail('SCHEMA_ERROR', 'Instruction must be a plain object', iPath);
        }
        if (typeof inst.op !== 'string' || !Object.prototype.hasOwnProperty.call(instKeys, inst.op)) {
          fail('UNKNOWN_OPCODE', 'Unknown opcode "' + String(inst.op) + '"', iPath + '.op');
        }
        assertAllowedKeys(inst, instKeys[inst.op], iPath, 'instruction "' + inst.op + '"');

        if (inst.op === 'charge') {
          assertCost(inst.cost, 1, iPath + '.cost');
          minCost += inst.cost;
          continue;
        }

        if (allowBytes && inst.op === 'input') {
          if (inst.type !== 'Bytes') {
            fail('TYPE_ERROR', 'input must produce Bytes', iPath + '.type');
          }
        } else {
          assertType(inst.type, iPath + '.type');
        }
        assertCost(inst.cost, 0, iPath + '.cost');
        let instMinCost = inst.cost;
        let instHeight = 1;

        switch (inst.op) {
          case 'input':
            break;
          case 'const':
            if (inst.type === 'Bool') {
              if (!isBoolWord(inst.value)) {
                fail('TYPE_ERROR', 'Bool constant must be 0 or 1', iPath + '.value');
              }
            } else if (!isInt32(inst.value)) {
              fail('TYPE_ERROR', 'Int constant must be a signed 32-bit integer', iPath + '.value');
            }
            break;

          case 'param':
            if (!Number.isInteger(inst.index) || inst.index < 0 || inst.index >= fn.params.length) {
              fail('DANGLING_BINDING', 'Parameter index out of range', iPath + '.index');
            }
            if (fn.params[inst.index].type !== inst.type) {
              fail(
                'TYPE_ERROR',
                'Parameter type mismatch: expected ' + fn.params[inst.index].type,
                iPath + '.type'
              );
            }
            break;

          case 'copy': {
            const srcType = requireRef(inst.src, iPath + '.src');
            if (srcType !== inst.type) {
              fail('TYPE_ERROR', 'copy type mismatch: ' + srcType + ' vs ' + inst.type, iPath + '.type');
            }
            break;
          }

          case 'not':
            if (inst.type !== 'Bool') {
              fail('TYPE_ERROR', 'not must produce Bool', iPath + '.type');
            }
            requireRef(inst.operand, iPath + '.operand', 'Bool');
            break;

          case 'add':
          case 'sub':
          case 'mul':
          case 'div':
          case 'lt':
          case 'eq': {
            const expectedResult = BINARY_CMP_OPS.has(inst.op) ? 'Bool' : 'Int';
            if (inst.type !== expectedResult) {
              fail('TYPE_ERROR', inst.op + ' must produce ' + expectedResult, iPath + '.type');
            }
            requireRef(inst.lhs, iPath + '.lhs', 'Int');
            requireRef(inst.rhs, iPath + '.rhs', 'Int');
            break;
          }

          case 'if': {
            requireRef(inst.cond, iPath + '.cond', 'Bool');
            const thenRes = checkBlock(
              inst.then,
              localScope,
              'yield',
              inst.type,
              depth + 1,
              iPath + '.then'
            );
            const elseRes = checkBlock(
              inst.else,
              localScope,
              'yield',
              inst.type,
              depth + 1,
              iPath + '.else'
            );
            instMinCost += Math.min(thenRes.minCost, elseRes.minCost);
            instHeight = 1 + Math.max(thenRes.height, elseRes.height);
            break;
          }

          case 'call': {
            if (!Number.isInteger(inst.callee) || inst.callee < 0 || inst.callee >= fnIndex) {
              fail(
                'INVALID_CONTROL_FLOW',
                'call callee must refer to an earlier function index (< ' + fnIndex + ')',
                iPath + '.callee'
              );
            }
            const calleeFn = mod.functions[inst.callee];
            if (inst.type !== calleeFn.returnType) {
              fail(
                'TYPE_ERROR',
                'call result type mismatch: expected ' + calleeFn.returnType,
                iPath + '.type'
              );
            }
            if (!Array.isArray(inst.args) || inst.args.length !== calleeFn.params.length) {
              fail(
                'TYPE_ERROR',
                'call argument count mismatch: expected ' + calleeFn.params.length,
                iPath + '.args'
              );
            }
            for (let a = 0; a < inst.args.length; a++) {
              requireRef(inst.args[a], iPath + '.args[' + a + ']', calleeFn.params[a].type);
            }
            instHeight = 1 + fnHeights[inst.callee];
            break;
          }

          case 'repeat': {
            if (!Number.isInteger(inst.callee) || inst.callee < 0 || inst.callee >= fnIndex) {
              fail(
                'INVALID_CONTROL_FLOW',
                'repeat callee must refer to an earlier function index (< ' + fnIndex + ')',
                iPath + '.callee'
              );
            }
            const stepFn = mod.functions[inst.callee];
            if (
              stepFn.params.length !== 2 ||
              stepFn.params[0].type !== inst.type ||
              stepFn.params[1].type !== 'Int' ||
              stepFn.returnType !== inst.type
            ) {
              fail(
                'INVALID_CONTROL_FLOW',
                'repeat callee must have signature (' + inst.type + ', Int) -> ' + inst.type,
                iPath + '.callee'
              );
            }
            requireRef(inst.count, iPath + '.count', 'Int');
            requireRef(inst.seed, iPath + '.seed', inst.type);
            instHeight = 1 + fnHeights[inst.callee];
            break;
          }

          case 'length':
            if (inst.type !== 'Int') {
              fail('TYPE_ERROR', 'length must produce Int', iPath + '.type');
            }
            requireRef(inst.input, iPath + '.input', 'Bytes');
            break;

          case 'byte':
            if (inst.type !== 'Int') {
              fail('TYPE_ERROR', 'byte must produce Int', iPath + '.type');
            }
            requireRef(inst.input, iPath + '.input', 'Bytes');
            requireRef(inst.index, iPath + '.index', 'Int');
            break;

          default:
            fail('UNKNOWN_OPCODE', 'Unhandled opcode "' + inst.op + '"', iPath + '.op');
        }

        if (instHeight > MAX_HEIGHT) {
          fail('FUEL_BUDGET_ERROR', 'Call/expression height exceeds ' + MAX_HEIGHT, iPath);
        }
        maxHeight = Math.max(maxHeight, instHeight);
        minCost += instMinCost;
        bindId(inst.id, inst.type, iPath + '.id');
      }

      const termPath = path + '.terminator';
      assertAllowedKeys(block.terminator, TERMINATOR_KEYS, termPath, 'terminator');
      if (block.terminator.kind !== expectedTerminator) {
        fail(
          expectedTerminator === 'return' ? 'MISSING_RETURN' : 'INVALID_CONTROL_FLOW',
          'Expected terminator kind "' + expectedTerminator + '", got "' + String(block.terminator.kind) + '"',
          termPath + '.kind'
        );
      }
      requireRef(block.terminator.value, termPath + '.value', expectedType);
      return { minCost, height: Math.max(1, maxHeight) };
    }

    const bodyCheck = checkBlock(
      fn.body,
      new Map(),
      'return',
      fn.returnType,
      1,
      fnPath + '.body'
    );
    if (bodyCheck.minCost < 1) {
      fail(
        'FUEL_BUDGET_ERROR',
        'Function body must have static minimum fuel cost >= 1 to guarantee termination progress',
        fnPath + '.body'
      );
    }
    fnHeights.push(bodyCheck.height);
  }

  return {
    ok: true,
    stats: {
      functions: mod.functions.length,
      instructions: totalInstructions,
      entry: mod.entry,
    },
  };
}

function validateModule(mod) {
  return checkModule(mod, false);
}

function validateBytesModule(mod) {
  return checkModule(mod, true);
}

module.exports = {
  IRValidationError,
  validateModule,
  validateBytesModule,
};
