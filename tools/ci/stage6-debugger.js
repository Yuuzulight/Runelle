'use strict';

// Fixed two-module proof for the existing trusted Stage-6 Actions bundle.
// No input paths or debugger commands are accepted from its manifest.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const modes = ['optimized', 'unoptimized'];
const sources = {
  'calc.runelle': [
    'module calc', 'export fn combine(x: i64) -> i64 {', '  let value = x + 6',
    '  let gone = 123', '  let delta = x * 2', '  return value + delta', '}', '',
  ].join('\n'),
  'caller.runelle': 'import calc\nfn main() -> i64 {\n  return combine(5) - 21\n}\n',
};

function emit(rc6, target, cwd, env, folder) {
  for (const [name, text] of Object.entries(sources)) fs.writeFileSync(path.join(cwd, name), text);
  const hashes = {};
  for (const mode of modes) {
    const flags = ['--target', target, '-g', ...(mode === 'optimized' ? [] : ['-O0'])];
    for (const stem of ['calc', 'caller']) {
      const name = mode + '-' + stem + '.obj';
      const out = path.resolve(folder, name);
      const args = stem === 'calc' ? ['--lib', '--emit-rmi', 'calc.rmi'] : ['--import-rmi', 'calc.rmi'];
      execFileSync(rc6, [stem + '.runelle', ...flags, ...args, '-o', out], { cwd, env, timeout: 30000 });
      const data = fs.readFileSync(out);
      assert.ok(data.includes(stem + '.runelle') && !data.includes(cwd));
      hashes[name] = sha(data);
    }
  }
  return hashes;
}

function verify(target, folder, cwd, hashes) {
  const windows = target === 'win64-coff';
  const mac = target === 'arm64-macho';
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, timeout: 45000, encoding: 'utf8' });
  for (const [name, text] of Object.entries(sources)) fs.writeFileSync(path.join(cwd, name), text);
  for (const mode of modes) {
    const objs = ['calc', 'caller'].map(stem => {
      const name = mode + '-' + stem + '.obj';
      const data = fs.readFileSync(path.join(folder, name));
      assert.equal(sha(data), hashes[name], name);
      assert.ok(data.includes(stem + '.runelle'));
      fs.writeFileSync(path.join(cwd, name), data);
      return name;
    });
    const exe = mode + (windows ? '.exe' : '');
    if (windows) {
      run('cl.exe', '/nologo', '/Fe' + exe, 'runtime-stage6-vheap.obj', ...objs, 'kernel32.lib',
        '/link', '/INCREMENTAL:NO', '/DEBUG:FULL', '/PDBALTPATH:%_PDB%');
    } else {
      run(mac ? 'clang' : 'cc', 'runtime-stage6-vheap.o', ...objs, ...(mac ? [] : ['-Wl,-z,noexecstack']), '-o', exe);
      if (mac) run('dsymutil', exe);
    }
    assert.equal(run(path.join(cwd, exe)), '');
    let log;
    const cdb = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      'Windows Kits', '10', 'Debuggers', 'x64', 'cdb.exe');
    if (windows && fs.existsSync(cdb)) {
      fs.writeFileSync(path.join(cwd, 'session.txt'), [
        'bp \x60caller.runelle:3\x60', 'g', '.frame', 'l+t', 't', '.frame',
        'bp \x60calc.runelle:6\x60', 'g', '.frame', 'dv /t', 'k', 'sxe epr', 'g', '.lastevent', 'q', '',
      ].join('\r\n'));
      log = run(cdb, '-lines', '-y', '.', '-srcpath', '.', '-cf', 'session.txt', exe);
      assert.match(log, /caller\.runelle\s*@\s*3[\s\S]*calc\.runelle\s*@\s*3[\s\S]*calc\.runelle\s*@\s*6[\s\S]*caller\.runelle\s*@\s*3/i);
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
    console.error('[stage6-debugger]', target, mode, 'caller:3 -> calc:3 -> calc:6, value=11 delta=10, exit 0');
  }
}

module.exports = { emit, verify };
