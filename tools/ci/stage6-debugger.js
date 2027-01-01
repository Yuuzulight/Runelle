'use strict';

// Fixed two-module proof for the existing trusted Stage-6 Actions bundle.
// No input paths or debugger commands are accepted from its manifest.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const verifyFrames = require('./stage6-win-frames');
const modes = ['optimized', 'unoptimized'];
const sources = {
  'frames.runelle': fs.readFileSync(path.join(__dirname, '../../tests/fixtures/stage6-debug-windows.runelle'), 'utf8'),
  'loops.runelle': fs.readFileSync(path.join(__dirname, '../../tests/fixtures/stage6-debug-loop.runelle'), 'utf8'),
  'calc.runelle': [
    'module calc', 'export fn combine(x: i64) -> i64 {', '  let value = x + 6',
    '  let gone = 123', '  let delta = x * 2', '  return value + delta', '}', '',
  ].join('\n'),
  'caller.runelle': 'import calc\nfn main() -> i64 {\n  return combine(5) - 21\n}\n',
};

// CDB rejects a file:line if the PDB maps several instructions to it.
// Read the first statement PC from the compiler's C13 records. Restrict
// this to the verified fixed objects and known symbols in this proof.
function statement(obj, symbol, line) {
  assert.equal(obj.readUInt16LE(0), 0x8664);
  const count = obj.readUInt16LE(2);
  assert.equal(obj.readUInt16LE(16), 0);
  for (let i = 0; i < count; i++) {
    const h = 20 + 40 * i;
    if (obj.toString('ascii', h, h + 8) !== '.debug$S') continue;
    const base = obj.readUInt32LE(h + 20);
    const end = base + obj.readUInt32LE(h + 16);
    assert.ok(end <= obj.length);
    assert.equal(obj.readUInt32LE(base), 4);
    let proc;
    for (let p = base + 4; p < end;) {
      const kind = obj.readUInt32LE(p);
      const size = obj.readUInt32LE(p + 4);
      p += 8;
      assert.ok(p + size <= end);
      if (kind === 0xf1) {
        assert.equal(obj.readUInt16LE(p + 2), 0x1110);
        const nul = obj.indexOf(0, p + 39);
        assert.ok(nul >= p + 39 && nul < p + size);
        proc = obj.toString('ascii', p + 39, nul);
      } else if (kind === 0xf2 && proc === symbol) {
        const n = obj.readUInt32LE(p + 16);
        assert.equal(size, 24 + n * 12);
        for (let j = 0; j < n; j++) {
          const row = p + 24 + j * 8;
          if (obj.readUInt32LE(row + 4) !== 0x80000000 + line) continue;
          const off = obj.readUInt32LE(row);
          assert.ok(off < obj.readUInt32LE(p + 8));
          return off;
        }
      }
      p += Math.ceil(size / 4) * 4;
    }
  }
  assert.fail('missing statement ' + symbol + ':' + line);
}

function stop(cwd, mode, exe, stem, symbol, line, once = true) {
  const obj = fs.readFileSync(path.join(cwd, mode + '-' + stem + '.obj'));
  const offset = statement(obj, symbol, line);
  return (once ? 'bp /1 ' : 'bp ') + path.basename(exe, '.exe') + '!' + symbol + '+0x' + offset.toString(16);
}

function emit(rc6, target, cwd, env, folder) {
  for (const [name, text] of Object.entries(sources)) fs.writeFileSync(path.join(cwd, name), text);
  const hashes = {};
  for (const mode of modes) {
    const flags = ['--target', target, '-g', ...(mode === 'optimized' ? [] : ['-O0'])];
    for (const stem of ['calc', 'caller', 'loops', ...(target === 'win64-coff' ? ['frames'] : [])]) {
      const name = mode + '-' + stem + '.obj';
      const out = path.resolve(folder, name);
      const args = stem === 'loops' || stem === 'frames' ? [] : stem === 'calc' ? ['--lib', '--emit-rmi', 'calc.rmi'] : ['--import-rmi', 'calc.rmi'];
      execFileSync(rc6, [stem + '.runelle', ...flags, ...args, '-o', out], { cwd, env, timeout: 30000 });
      const data = fs.readFileSync(out);
      assert.ok(data.includes(stem + '.runelle') && !data.includes(cwd));
      if (target === 'win64-coff') {
        const frames = verifyFrames(data);
        if (stem === 'frames') frameStops(frames);
        const stops = { frames: [], calc: [['combine', 3], ['combine', 6]], caller: [['main', 3]], loops: [['walk', 13], ['cleanup', 6]] };
        for (const [symbol, line] of stops[stem]) statement(data, symbol, line);
      }
      hashes[name] = sha(data);
    }
  }
  return hashes;
}

// Numeric calls only, derived from the independently checked fixed fixture.
// PC after each save, a body instruction, then add/pop/ret at every exit.
function frameStops(frames) {
  assert.deepEqual(frames.map(f => f.exits.length), [1, 2, 1]);
  const stops = [];
  for (const [i, {start, end, frame, stores, exits}] of frames.entries()) {
    assert.ok(frame <= 512 && end <= 1024);
    assert.deepEqual(stores.map(s => [s.xmm, s.reg]),
      [[[true, 14], [true, 15]], [[false, 3], [true, 14], [true, 15]], []][i]);
    const stop = (pc, mask = 0, released = 0, popped = 0) => {
      assert.ok(pc >= 0 && pc < end - start);
      stops.push('check_frame(' + [start, end, pc, frame, mask, released, popped].join(',') + ');');
    };
    for (const pc of [0, 1, 4, 11]) stop(pc);
    let mask = 0;
    for (const save of stores) {
      mask |= save.xmm ? (save.reg === 14 ? 2 : 4) : 1;
      stop(save.pc, mask);
    }
    for (const exit of exits) {
      const ret = exit - start;
      stop(ret - 8);
      stop(ret - 1, 0, 1);
      stop(ret, 0, 1, 1);
    }
  }
  return stops;
}

function verify(target, folder, cwd, hashes) {
  const windows = target === 'win64-coff';
  const mac = target === 'arm64-macho';
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, timeout: 45000, encoding: 'utf8' });
  for (const [name, text] of Object.entries(sources)) fs.writeFileSync(path.join(cwd, name), text);
  for (const mode of modes) {
    const objs = ['calc', 'caller', 'loops'].map(stem => {
      const name = mode + '-' + stem + '.obj';
      const data = fs.readFileSync(path.join(folder, name));
      assert.equal(sha(data), hashes[name], name);
      assert.ok(data.includes(stem + '.runelle'));
      fs.writeFileSync(path.join(cwd, name), data);
      return name;
    });
    if (windows) {
      const name = mode + '-frames.obj';
      const data = fs.readFileSync(path.join(folder, name));
      assert.equal(sha(data), hashes[name]);
      const stops = frameStops(verifyFrames(data));
      fs.writeFileSync(path.join(cwd, name), data);
      fs.copyFileSync(path.join(__dirname, 'stage6-win-unwind.c'), path.join(cwd, 'probe.c'));
      fs.writeFileSync(path.join(cwd, 'frame-stops.inc'), stops.join('\n') + '\n');
      run('cl.exe', '/nologo', '/Feprobe.exe', 'probe.c', name, 'kernel32.lib', '/link', '/INCREMENTAL:NO');
      const result = run(path.join(cwd, 'probe.exe')).trim();
      assert.equal(result, 'Windows unwind checks ' + stops.length);
      console.error('[stage6-debugger]', mode, result);
    }
    const link = (stem, objects) => {
      const exe = stem + (windows ? '.exe' : '');
      if (windows) {
        run('cl.exe', '/nologo', '/Fe' + exe, 'runtime-stage6-vheap.obj', ...objects, 'kernel32.lib',
          '/link', '/INCREMENTAL:NO', '/DEBUG:FULL', '/PDBALTPATH:%_PDB%');
      } else {
        run(mac ? 'clang' : 'cc', 'runtime-stage6-vheap.o', ...objects, ...(mac ? [] : ['-Wl,-z,noexecstack']), '-o', exe);
        if (mac) {
          run('dsymutil', exe);
          // dsymutil can succeed with an empty dSYM. Require the linked
          // line tables before launching either native debugger fixture.
          const lines = run('dwarfdump', '--debug-line', exe + '.dSYM');
          for (const obj of objects) {
            const file = obj.slice(mode.length + 1, -4) + '.runelle';
            assert.ok(lines.includes(file), 'missing linked dSYM lines for ' + file);
          }
        }
      }
      assert.equal(run(path.join(cwd, exe)), '');
      return exe;
    };
    const exe = link(mode, objs.slice(0, 2));
    let log;
    const cdb = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      'Windows Kits', '10', 'Debuggers', 'x64', 'cdb.exe');
    if (windows && fs.existsSync(cdb)) {
      fs.writeFileSync(path.join(cwd, 'session.txt'), [
        stop(cwd, mode, exe, 'caller', 'main', 3), 'g', '.frame', 'ln @rip',
        'pc', 't', stop(cwd, mode, exe, 'calc', 'combine', 3), 'g', '.frame', 'ln @rip',
        stop(cwd, mode, exe, 'calc', 'combine', 6), 'g', '.frame', 'ln @rip', 'dv /t', 'k',
        'ln poi(@rbp+8)-1', 'sxe epr', 'g', '.lastevent', 'q', '',
      ].join('\r\n'));
      log = run(cdb, '-lines', '-y', '.', '-srcpath', '.', '-cf', 'session.txt', exe);
      assert.match(log, /caller\.runelle(?:\s*@\s*|\(|:)3[\s\S]*calc\.runelle(?:\s*@\s*|\(|:)3[\s\S]*calc\.runelle(?:\s*@\s*|\(|:)6[\s\S]*caller\.runelle(?:\s*@\s*|\(|:)3/i);
      assert.match(log, /exit process .*code (?:0x)?0+\b/i);
    } else if (mac || windows || process.env.RUNELLE_TEST_LLDB) {
      const cmds = ['settings set target.disable-aslr false', 'breakpoint set -f caller.runelle -l 3',
        'run', 'thread step-in', 'breakpoint set -f calc.runelle -l 6', 'continue', 'frame variable', 'bt', 'continue'];
      log = run(windows ? 'lldb.exe' : 'lldb', '-b', '-x', ...cmds.flatMap(c => ['-o', c]), exe);
      assert.match(log, /frame #0: .*caller\.runelle:3[\s\S]*frame #0: .*calc\.runelle:3[\s\S]*frame #0: .*calc\.runelle:6/);
      assert.match(log, /frame #1: .*caller\.runelle:3/);
      assert.match(log, /exited with status = 0/);
    } else {
      const cmds = ['set disable-randomization off', 'break caller.runelle:3', 'run', 'step',
        'tbreak calc.runelle:6', 'continue', 'info locals', 'bt', 'continue'];
      log = run('gdb', '-nx', '-batch', '-iex', 'set auto-load off', ...cmds.flatMap(c => ['-ex', c]), exe);
      assert.match(log, /Breakpoint 1, .*caller\.runelle:3[\s\S]*combine .*calc\.runelle:3[\s\S]*#0 .*calc\.runelle:6[\s\S]*#1 .*caller\.runelle:3/);
      assert.match(log, /exited normally/);
    }
    assert.match(log, /\bvalue\s*=\s*(?:(?:0n)?11|0x0*b)\b/i);
    assert.match(log, /\bdelta\s*=\s*(?:(?:0n)?10|0x0*a)\b/i);
    if (!windows) assert.match(log, /\bgone\s*=.*optimized out/);
    const loop = link(mode + 'Loops', [objs[2]]);
    inspectLoop(run, cwd, loop, mode, cdb, mac || windows || process.env.RUNELLE_TEST_LLDB, windows);
    console.error('[stage6-debugger]', target, mode, 'loops:13 -> cleanup:6, state$box$q$b=7,11,15');
    console.error('[stage6-debugger]', target, mode, 'caller:3 -> calc:3 -> calc:6, value=11 delta=10, exit 0');
  }
}

function inspectLoop(run, cwd, exe, mode, cdb, lldb, windows) {
  let log;
  if (windows && fs.existsSync(cdb)) {
    fs.writeFileSync(path.join(cwd, 'loops.txt'), [
      stop(cwd, mode, exe, 'loops', 'walk', 13, false), 'g', '.frame', 'dv /t', 'pc', 't',
      stop(cwd, mode, exe, 'loops', 'cleanup', 6), 'g', '.frame', 'ln @rip', 'k', 'ln poi(@rbp+8)-1',
      'g', 'dv /t', 'g', 'dv /t', 'sxe epr', 'g', '.lastevent', 'q', '',
    ].join('\r\n'));
    log = run(cdb, '-lines', '-y', '.', '-srcpath', '.', '-cf', 'loops.txt', exe);
    assert.match(log, /loops\.runelle(?:\s*@\s*|\(|:)6\b[\s\S]*loops\.runelle(?:\s*@\s*|\(|:)12\b/i);
    assert.match(log, /exit process .*code (?:0x)?0+\b/i);
  } else {
    const show = lldb ? 'frame variable' : 'info locals';
    const cmds = ['breakpoint set -f loops.runelle -l 13', 'run', show, 'next', 'next', 'step',
      'bt', 'continue', show, 'continue', show, 'continue'];
    if (lldb) {
      log = run(windows ? 'lldb.exe' : 'lldb', '-b', '-x', '-o', 'settings set target.disable-aslr false',
        ...cmds.flatMap(c => ['-o', c]), exe);
      assert.match(log, /exited with status = 0/);
    } else {
      cmds[0] = 'break loops.runelle:13';
      log = run('gdb', '-nx', '-batch', '-iex', 'set auto-load off', '-ex', 'set disable-randomization off',
        ...cmds.flatMap(c => ['-ex', c]), exe);
      assert.match(log, /exited normally/);
    }
    assert.match(log, /#0.*cleanup.*loops\.runelle:6\b[\s\S]*#1.*walk.*loops\.runelle:12\b/);
    if (!windows && mode === 'optimized') assert.match(log, /state\$box\$p\$b = .*optimized out/);
  }
  const values = pattern => Array.from(log.matchAll(pattern), m => Number(m[1]));
  assert.deepEqual(values(/state\$box\$q\$b\s*=\s*(?:0n)?(0x[0-9a-f]+|\d+)/gi), [7, 11, 15]);
  assert.deepEqual(values(/(?<!mut )\bi\s*=\s*(?:0n)?(0x[0-9a-f]+|\d+)/gi), [0, 1, 2]);
}

module.exports = { emit, verify };
