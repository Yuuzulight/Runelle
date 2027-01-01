'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function generate(run, cli, env, dir, target, ext) {
  const fixture = path.join(__dirname, 'cdylib-pair.runelle');
  const dest = path.join(dir, 'pairdemo.' + ext);
  run(cli, ['build', fixture, '--target', target, '--emit-cdylib', dest, '--stage-link'], env);
  assert(!fs.existsSync(dest), 'pair staging must not link');
  const header = fs.readFileSync(path.join(dir, 'pairdemo.h'), 'utf8');
  assert.match(header, /int32_t rn6_affine\(rn6_pair a0, int64_t a1, int64_t \*out\)/);
  assert.match(header, /int32_t rn6_residual\(int64_t a0, rn6_pair a1, int64_t \*out\)/);
  assert.match(header, /int32_t rn6_combine\(rn6_pair a0, int64_t \*out\)/);
  assert.match(header, /int32_t rn6_determinant\(rn6_pair a0, rn6_pair a1, int64_t \*out\)/);
  assert.match(header, /int64_t rn6_host_pair\(rn6_pair value\)/);
  assert.ok(header.includes('#ifdef __APPLE__\n__attribute__((visibility("hidden")))\n#endif\nint64_t rn6_host_pair('));
  assert.doesNotMatch(header, /\bc_pair\b|\br6i_|\br6_abort\b/);
  assert(fs.statSync(dest + '.c').size > 0);
  assert(fs.statSync(dest + (ext === 'dll' ? '.obj' : '.o')).size > 0);
  return header;
}

function verify(run, dir, tmp, ext) {
  const windows = process.platform === 'win32';
  const apple = process.platform === 'darwin';
  const lib = 'pairdemo.' + ext;
  const obj = lib + (windows ? '.obj' : '.o');
  for (const name of ['pairdemo.h', lib + '.c', obj])
    fs.copyFileSync(path.join(dir, name), path.join(tmp, name));
  fs.copyFileSync(path.join(__dirname, 'cdylib-pair-provider.c'), path.join(tmp, 'provider.c'));
  const source = path.join(__dirname, 'cdylib-pair-call.c');
  fs.copyFileSync(source, path.join(tmp, 'pair-c.c'));
  fs.copyFileSync(source, path.join(tmp, 'pair-cpp.cpp'));

  let symbols;
  if (windows) {
    const flags = ['/nologo', '/O2', '/W3', '/MD'];
    run('cl.exe', [...flags, '/std:c11', '/c', 'provider.c']);
    run('cl.exe', [...flags, '/std:c11', '/LD', lib + '.c', '/Fopair-bridge.obj',
      'provider.obj', obj, '/Fe' + lib, '/link', '/INCREMENTAL:NO', '/IMPLIB:pairdemo.lib']);
    run('cl.exe', [...flags, '/std:c11', 'pair-c.c', 'pairdemo.lib', '/Fepair-c.exe']);
    run('cl.exe', [...flags, '/std:c++17', '/EHsc', 'pair-cpp.cpp', 'pairdemo.lib', '/Fepair-cpp.exe']);
    symbols = run('dumpbin.exe', ['/exports', lib]);
  } else {
    const flags = ['-O2', '-Wall', '-Wextra', '-Werror'];
    const link = apple ? ['-dynamiclib', '-Wl,-install_name,@loader_path/' + lib] :
      ['-shared', '-Wl,-z,defs,-z,noexecstack,-z,text,-z,relro,-z,now'];
    run('cc', ['-std=c11', ...flags, '-fPIC', ...link, lib + '.c', 'provider.c', obj, '-o', lib]);
    run('cc', ['-std=c11', ...flags, 'pair-c.c', './' + lib, '-o', 'pair-c']);
    run('c++', ['-std=c++17', ...flags, 'pair-cpp.cpp', './' + lib, '-o', 'pair-cpp']);
    symbols = run('nm', apple ? ['-gU', lib] : ['-D', '--defined-only', lib]);
  }
  assert.match(symbols, /\b_?rn6_affine\b/);
  assert.match(symbols, /\b_?rn6_residual\b/);
  assert.match(symbols, /\b_?rn6_determinant\b/);
  assert.match(symbols, /\b_?rn6_combine\b/);
  assert.doesNotMatch(symbols, /\b_?(?:c_pair\b|rn6_host_pair\b|r6_abort\b|r6i_)/);
  for (const caller of ['pair-c', 'pair-cpp']) {
    const result = run(path.join(tmp, caller + (windows ? '.exe' : '')), []).trim();
    assert.equal(result, 'cdylib pair OK');
    console.log(process.platform, process.arch, caller, result);
  }
}

module.exports = {generate, verify};
