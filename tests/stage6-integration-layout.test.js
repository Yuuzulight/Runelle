'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Stage 6 shared compiler arena separates debugger, optimizer, Wasm and record reservations', () => {
  const src = fs.readFileSync(path.join(__dirname,
    '../bootstrap/linux/x64/stage6/runellec6-selfhost.runelle'), 'utf8');
  function cell(name) {
    const match = src.match(new RegExp('^const ' + name + ': i64 = (\\d+)\\b', 'm'));
    assert.ok(match, 'missing constant ' + name);
    return Number(match[1]);
  }
  const functions = cell('MAX_FN'), ir = cell('MAX_IR');
  // Debug buffer in 32-bit cells, with a distinct CFI event tail.
  assert.equal(cell("D_TRACE"), 65536 * 8);
  const frames = cell('D_TRACE') + 65536 * 4;
  assert.equal(frames * 4, 3145728);
  const bytes = Number(src.match(/puth\(D_VARS, r6_alloc\((\d+)u64\)\)/)[1]);
  const [, limit, start] = src.match(/let n = get\(D_EVENTS\)\s+chk\(n < (\d+)\)\s+ds\((\d+) \+ n,/);
  assert.equal(Number(start), frames);
  assert.equal(Number(limit), 131072);
  assert.equal((frames + Number(limit)) * 4, bytes);
  assert.deepEqual(Array.from(src.matchAll(/dv\((\d+) \+ event\)/g), m => Number(m[1])),
    [frames, frames]);
  // Sizes are counts of arena cells, with an exclusive upper bound.
  const ranges = [
    ['G_SAVED_SUF', 1], ['G_WASM_MEMORY', 1], ['G_FMT_FID', 1], ['FMT_ARGS', 8],
    ['G_FMT8_FID', 1], ['FMT_RHS', 8], ['FMT_OP', 8], ['OBJ_FN', functions], ['F_GUARD_ARITH', 1], ['CLOS_CAP_BASE', 2048 * 20],
    ['TYSUB_SYM_BASE', 16], ['TYSUB_TY_BASE', 16], ['VR_MIN_BASE', 8192],
    ['VR_MAX_BASE', 8192], ['VR_HAS_RNG_BASE', 8192], ['VR_LOOP_LIM_BASE', 8192],
    ['ESC_H_BASE', 256 * 8], ['TY_ARG_STK_BASE', 512], ['D_CV', 4 * functions],
    ['G_WASM_INPUT', 1], ['G_C_PAIR', 1], ['G_C_IMPORT', 1], ['GPU_BODY', functions * 8],
    ['FN_LEAF_BASE', functions], ['IR_TMP_BASE', 6 * ir], ['D_POS', 11], ['D_STOP', 1],
    ['D_EVENTS', 1], ['D_RECOVER', 1], ['D_CLEAN', 768], ['D_MACH', 6], ['D_VARS', 3], ['D_MACH', 2, 14],
    ['ESC_USE_BASE', ir], ['D_IR', ir], ['D_TMP', ir], ['D_LINE', 200000],
    ['D_ROW', 131072 * 4], ['D_DIE', functions],
    ['NOMINAL_PARAM', 65536], ['CLEAN_BASE', 768 * 3], ['OBJ_TRAIT', 128], ['OBJ_TYPE', 128],
  ].map(([name, count, offset = 0]) => ({name, start: cell(name) + offset, end: cell(name) + offset + count}))
    .sort((a, b) => a.start - b.start);
  for (const [i, range] of ranges.entries()) {
    assert.ok(range.end <= 3000000, range.name);
    if (i) assert.ok(ranges[i - 1].end <= range.start,
      ranges[i - 1].name + ' overlaps ' + range.name);
  }
});
