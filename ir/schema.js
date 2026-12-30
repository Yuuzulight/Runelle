'use strict';

const IR_VERSION = 'runelle-typed-ir/1';
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const DEFAULT_FUEL = 10000;
const MAX_FUEL = 10000;
const MAX_FUNCTIONS = 32768;
const MAX_INSTRUCTIONS = 65536;
const MAX_ARITY = 16;
const MAX_DEPTH = 32;
const MAX_HEIGHT = 64;
const MAX_REPEAT = 10000;

const VALID_TYPES = new Set(['Int', 'Bool']);
const PURE_OPS = new Set(['const', 'param', 'copy', 'lt', 'eq', 'not']);
const TRAPPING_OPS = new Set(['add', 'sub', 'mul', 'div', 'call', 'repeat', 'if']);
const BINARY_ARITH_OPS = new Set(['add', 'sub', 'mul', 'div']);
const BINARY_CMP_OPS = new Set(['lt', 'eq']);

const MODULE_KEYS = new Set(['version', 'entry', 'functions']);
const FUNCTION_KEYS = new Set(['name', 'params', 'returnType', 'body']);
const PARAM_KEYS = new Set(['name', 'type']);
const BLOCK_KEYS = new Set(['instructions', 'terminator']);
const TERMINATOR_KEYS = new Set(['kind', 'value']);

const INSTRUCTION_KEYS = Object.freeze({
  charge: new Set(['op', 'cost']),
  const: new Set(['op', 'id', 'type', 'value', 'cost']),
  param: new Set(['op', 'id', 'type', 'index', 'cost']),
  copy: new Set(['op', 'id', 'type', 'src', 'cost']),
  not: new Set(['op', 'id', 'type', 'operand', 'cost']),
  add: new Set(['op', 'id', 'type', 'lhs', 'rhs', 'cost']),
  sub: new Set(['op', 'id', 'type', 'lhs', 'rhs', 'cost']),
  mul: new Set(['op', 'id', 'type', 'lhs', 'rhs', 'cost']),
  div: new Set(['op', 'id', 'type', 'lhs', 'rhs', 'cost']),
  lt: new Set(['op', 'id', 'type', 'lhs', 'rhs', 'cost']),
  eq: new Set(['op', 'id', 'type', 'lhs', 'rhs', 'cost']),
  if: new Set(['op', 'id', 'type', 'cond', 'then', 'else', 'cost']),
  call: new Set(['op', 'id', 'type', 'callee', 'args', 'cost']),
  repeat: new Set(['op', 'id', 'type', 'callee', 'count', 'seed', 'cost']),
});

const IDENTIFIER_RE = /^[A-Za-z_]\w*$/;

function isInt32(value) {
  return typeof value === 'number' && Number.isInteger(value) && (value | 0) === value;
}

function isBoolWord(value) {
  return value === 0 || value === 1;
}

function checkedArith(op, a, b) {
  const x = BigInt(a);
  const y = BigInt(b);
  if (op === 'div') {
    if (b === 0) return { ok: false, fault: 'Division' };
    if (a === INT32_MIN && b === -1) return { ok: false, fault: 'Overflow' };
    return { ok: true, value: Math.trunc(a / b) | 0 };
  }
  let exact;
  if (op === 'add') exact = x + y;
  else if (op === 'sub') exact = x - y;
  else if (op === 'mul') exact = x * y;
  else throw new Error('Unsupported arithmetic op: ' + op);
  if (exact < BigInt(INT32_MIN) || exact > BigInt(INT32_MAX)) {
    return { ok: false, fault: 'Overflow' };
  }
  return { ok: true, value: Number(exact) | 0 };
}

// Convert Scalar IR v1 (from compiler/scalar.js or lowering/nested/int32/wide bridges)
// into a normative Typed IR v1 module with exact pre-order fuel accounting.
function fromScalarIR(scalarIr) {
  const { verify } = require('../compiler/scalar');
  verify(scalarIr);

  const functions = scalarIr.map(([paramTypes, returnType, bodyNode], fnIndex) => {
    let nextId = 0;
    const fresh = () => 'v' + nextId++;

    function lowerExpr(node, targetInstructions) {
      const [op, type, imm, args] = node;
      if (op === 'const') {
        const id = fresh();
        targetInstructions.push({ op: 'const', id, type, value: imm, cost: 1 });
        return id;
      }
      if (op === 'param') {
        const id = fresh();
        targetInstructions.push({ op: 'param', id, type, index: imm, cost: 1 });
        return id;
      }
      // Pre-order entry fuel charge matching runelle/pure.js visit() before children.
      targetInstructions.push({ op: 'charge', cost: 1 });
      if (op === 'if') {
        const cond = lowerExpr(args[0], targetInstructions);
        const thenInstrs = [];
        const thenVal = lowerExpr(args[1], thenInstrs);
        const elseInstrs = [];
        const elseVal = lowerExpr(args[2], elseInstrs);
        const id = fresh();
        targetInstructions.push({
          op: 'if',
          id,
          type,
          cond,
          then: {
            instructions: thenInstrs,
            terminator: { kind: 'yield', value: thenVal },
          },
          else: {
            instructions: elseInstrs,
            terminator: { kind: 'yield', value: elseVal },
          },
          cost: 0,
        });
        return id;
      }
      const loweredArgs = args.map(child => lowerExpr(child, targetInstructions));
      const id = fresh();
      if (op === 'not') {
        targetInstructions.push({ op: 'not', id, type, operand: loweredArgs[0], cost: 0 });
      } else if (BINARY_ARITH_OPS.has(op) || BINARY_CMP_OPS.has(op)) {
        targetInstructions.push({
          op,
          id,
          type,
          lhs: loweredArgs[0],
          rhs: loweredArgs[1],
          cost: 0,
        });
      } else if (op === 'call') {
        targetInstructions.push({
          op: 'call',
          id,
          type,
          callee: imm,
          args: loweredArgs,
          cost: 0,
        });
      } else if (op === 'repeat') {
        targetInstructions.push({
          op: 'repeat',
          id,
          type,
          callee: imm,
          count: loweredArgs[0],
          seed: loweredArgs[1],
          cost: 0,
        });
      } else {
        throw new Error('Unexpected scalar IR opcode: ' + op);
      }
      return id;
    }

    const instructions = [];
    const resultId = lowerExpr(bodyNode, instructions);
    return {
      name: fnIndex === scalarIr.length - 1 ? 'main' : 'f' + fnIndex,
      params: paramTypes.map((type, index) => ({ name: 'p' + index, type })),
      returnType,
      body: {
        instructions,
        terminator: { kind: 'return', value: resultId },
      },
    };
  });

  return {
    version: IR_VERSION,
    entry: functions.length - 1,
    functions,
  };
}

function cloneBlock(block) {
  return {
    instructions: block.instructions.map(inst => {
      if (inst.op === 'if') {
        return {
          ...inst,
          then: cloneBlock(inst.then),
          else: cloneBlock(inst.else),
        };
      }
      if (inst.op === 'call') {
        return { ...inst, args: inst.args.slice() };
      }
      return { ...inst };
    }),
    terminator: { ...block.terminator },
  };
}

function cloneModule(mod) {
  return {
    version: mod.version,
    entry: mod.entry,
    functions: mod.functions.map(fn => ({
      name: fn.name,
      params: fn.params.map(p => ({ ...p })),
      returnType: fn.returnType,
      body: cloneBlock(fn.body),
    })),
  };
}

const BYTES_IR_VERSION = 'runelle-typed-bytes-ir/1';
const BYTES_VALID_TYPES = new Set(['Int', 'Bool', 'Bytes']);
const BYTES_INSTRUCTION_KEYS = Object.freeze({
  ...INSTRUCTION_KEYS,
  input: new Set(['op', 'id', 'type', 'cost']),
  length: new Set(['op', 'id', 'type', 'input', 'cost']),
  byte: new Set(['op', 'id', 'type', 'input', 'index', 'cost']),
});

// Convert Bytes-capable Scalar IR (from compiler/scalar.js lowerModulesBytes)
// into a normative Typed Bytes IR v1 module with exact pre-order fuel accounting.
function fromScalarBytesIR(scalarIr) {
  const { verifyBytes } = require('../compiler/scalar');
  verifyBytes(scalarIr);

  const functions = scalarIr.map(([paramTypes, returnType, bodyNode], fnIndex) => {
    let nextId = 0;
    const fresh = () => 'v' + nextId++;

    function lowerExpr(node, targetInstructions) {
      const [op, type, imm, args] = node;
      if (op === 'const') {
        const id = fresh();
        targetInstructions.push({ op: 'const', id, type, value: imm, cost: 1 });
        return id;
      }
      if (op === 'param') {
        const id = fresh();
        targetInstructions.push({ op: 'param', id, type, index: imm, cost: 1 });
        return id;
      }
      if (op === 'input') {
        const id = fresh();
        targetInstructions.push({ op: 'input', id, type: 'Bytes', cost: 1 });
        return id;
      }
      // Pre-order entry fuel charge matching runelle/pure.js visit() before children.
      targetInstructions.push({ op: 'charge', cost: 1 });
      if (op === 'if') {
        const cond = lowerExpr(args[0], targetInstructions);
        const thenInstrs = [];
        const thenVal = lowerExpr(args[1], thenInstrs);
        const elseInstrs = [];
        const elseVal = lowerExpr(args[2], elseInstrs);
        const id = fresh();
        targetInstructions.push({
          op: 'if',
          id,
          type,
          cond,
          then: {
            instructions: thenInstrs,
            terminator: { kind: 'yield', value: thenVal },
          },
          else: {
            instructions: elseInstrs,
            terminator: { kind: 'yield', value: elseVal },
          },
          cost: 0,
        });
        return id;
      }
      const loweredArgs = args.map(child => lowerExpr(child, targetInstructions));
      const id = fresh();
      if (op === 'not') {
        targetInstructions.push({ op: 'not', id, type, operand: loweredArgs[0], cost: 0 });
      } else if (op === 'length') {
        targetInstructions.push({ op: 'length', id, type: 'Int', input: loweredArgs[0], cost: 0 });
      } else if (op === 'byte') {
        targetInstructions.push({ op: 'byte', id, type: 'Int', input: loweredArgs[0], index: loweredArgs[1], cost: 0 });
      } else if (BINARY_ARITH_OPS.has(op) || BINARY_CMP_OPS.has(op)) {
        targetInstructions.push({
          op,
          id,
          type,
          lhs: loweredArgs[0],
          rhs: loweredArgs[1],
          cost: 0,
        });
      } else if (op === 'call') {
        targetInstructions.push({
          op: 'call',
          id,
          type,
          callee: imm,
          args: loweredArgs,
          cost: 0,
        });
      } else if (op === 'repeat') {
        targetInstructions.push({
          op: 'repeat',
          id,
          type,
          callee: imm,
          count: loweredArgs[0],
          seed: loweredArgs[1],
          cost: 0,
        });
      } else {
        throw new Error('Unexpected scalar bytes IR opcode: ' + op);
      }
      return id;
    }

    const instructions = [];
    const resultId = lowerExpr(bodyNode, instructions);
    return {
      name: fnIndex === scalarIr.length - 1 ? 'main' : 'f' + fnIndex,
      params: paramTypes.map((type, index) => ({ name: 'p' + index, type })),
      returnType,
      body: {
        instructions,
        terminator: { kind: 'return', value: resultId },
      },
    };
  });

  return {
    version: BYTES_IR_VERSION,
    entry: functions.length - 1,
    functions,
  };
}

module.exports = {
  IR_VERSION,
  BYTES_IR_VERSION,
  INT32_MIN,
  INT32_MAX,
  DEFAULT_FUEL,
  MAX_FUEL,
  MAX_FUNCTIONS,
  MAX_INSTRUCTIONS,
  MAX_ARITY,
  MAX_DEPTH,
  MAX_HEIGHT,
  MAX_REPEAT,
  VALID_TYPES,
  BYTES_VALID_TYPES,
  PURE_OPS,
  TRAPPING_OPS,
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
  checkedArith,
  fromScalarIR,
  fromScalarBytesIR,
  cloneBlock,
  cloneModule,
};
