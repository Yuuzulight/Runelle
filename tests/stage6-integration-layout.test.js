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
  // Trace rows now use the high MiB of a separate 32-bit debug buffer.
  assert.equal(cell("D_TRACE"), 65536 * 8);
  assert.match(src, /puth\(D_VARS, r6_alloc\(3145728u64\)\)/);
  assert.equal((cell("D_TRACE") + 65536 * 4) * 4, 3145728);
  // Sizes are counts of arena cells, with an exclusive upper bound.
  const ranges = [
    ['G_SAVED_SUF', 1], ['G_WASM_MEMORY', 1], ['G_FMT_FID', 1], ['FMT_ARGS', 8],
    ['G_FMT8_FID', 1], ['FMT_RHS', 8], ['FMT_OP', 8], ['OBJ_FN', functions], ['F_GUARD_ARITH', 1], ['CLOS_CAP_BASE', 2048 * 20],
    ['TYSUB_SYM_BASE', 16], ['TYSUB_TY_BASE', 16], ['VR_MIN_BASE', 8192],
    ['VR_MAX_BASE', 8192], ['VR_HAS_RNG_BASE', 8192], ['VR_LOOP_LIM_BASE', 8192],
    ['ESC_H_BASE', 256 * 8], ['TY_ARG_STK_BASE', 512], ['D_CV', 4 * functions],
    ['FN_LEAF_BASE', functions], ['IR_TMP_BASE', 6 * ir], ['D_POS', 11], ['D_MACH', 6], ['D_VARS', 3],
    ['ESC_USE_BASE', ir], ['D_IR', ir], ['D_TMP', ir], ['D_LINE', 200000],
    ['D_ROW', 131072 * 4], ['D_DIE', functions],
    ['NOMINAL_PARAM', 65536], ['CLEAN_BASE', 768 * 3], ['OBJ_TRAIT', 128], ['OBJ_TYPE', 128],
  ].map(([name, count]) => ({name, start: cell(name), end: cell(name) + count}))
    .sort((a, b) => a.start - b.start);
  for (const [i, range] of ranges.entries()) {
    assert.ok(range.end <= 3000000, range.name);
    if (i) assert.ok(ranges[i - 1].end <= range.start,
      ranges[i - 1].name + ' overlaps ' + range.name);
  }
});
