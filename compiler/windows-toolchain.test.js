'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveWindowsToolchain } = require('./windows-toolchain');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-vs-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const x86 = path.join(root, 'Program Files (x86)');
  const x64 = path.join(root, 'Program Files');
  function put(...parts) {
    const file = path.join(...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    return file;
  }
  function linker(install, version) {
    return put(install, 'VC', 'Tools', 'MSVC', version, 'bin', 'Hostx64', 'x64', 'link.exe');
  }
  function sdk(version) {
    return put(x86, 'Windows Kits', '10', 'Lib', version, 'um', 'x64', 'kernel32.Lib');
  }
  return { root, x86, x64, put, linker, sdk, env: { 'ProgramFiles(x86)': x86, ProgramFiles: x64 } };
}

test('explicit linker and SDK overrides need no Visual Studio discovery', () => {
  const env = { RUNELLE_LINK: 'custom-link.exe', RUNELLE_KERNEL32: 'custom-kernel32.lib' };
  assert.deepEqual(resolveWindowsToolchain(env, () => { throw new Error('unexpected discovery'); }),
    { link: env.RUNELLE_LINK, lib: env.RUNELLE_KERNEL32 });
});

test('uses the installation selected by vswhere, even outside Program Files', t => {
  const f = fixture(t);
  const custom = path.join(f.root, 'Custom VS');
  f.linker(custom, '14.9.1');
  const link = f.linker(custom, '14.10.0');
  f.linker(path.join(f.x64, 'Microsoft Visual Studio', '2022', 'Enterprise'), '14.99.9');
  f.sdk('10.0.9.0');
  const lib = f.sdk('10.0.10.0');
  assert.deepEqual(resolveWindowsToolchain(f.env, roots => {
    assert.deepEqual(roots, [f.x86, f.x64]);
    return custom;
  }), { link, lib });
});

test('fallback discovers Community, Professional, Enterprise and BuildTools under both roots', t => {
  const f = fixture(t);
  const lib = f.sdk('10.0.26100.0');
  for (const [index, edition] of ['Community', 'Professional', 'Enterprise', 'BuildTools'].entries()) {
    const install = path.join(index % 2 ? f.x86 : f.x64, 'Microsoft Visual Studio', '2022', edition);
    const link = f.linker(install, '14.' + (9 + index) + '.1');
    assert.deepEqual(resolveWindowsToolchain(f.env, () => undefined), { link, lib });
  }
});

test('does not pick a wrong architecture or a directory named link.exe', t => {
  const f = fixture(t);
  const install = path.join(f.x64, 'Microsoft Visual Studio', '2022', 'Community');
  f.put(install, 'VC', 'Tools', 'MSVC', '14.99.0', 'bin', 'Hostx64', 'x86', 'link.exe');
  fs.mkdirSync(path.join(install, 'VC', 'Tools', 'MSVC', '14.99.0', 'bin', 'Hostx64', 'x64', 'link.exe'), { recursive: true });
  assert.throws(() => resolveWindowsToolchain(f.env, () => undefined), /Missing MSVC x64 link\.exe/);
});

test('uses SDK root and preserves an explicit linker; missing SDK is an error', t => {
  const f = fixture(t);
  const env = { ...f.env, RUNELLE_LINK: 'custom-link.exe', WindowsSdkDir: path.join(f.root, 'Custom SDK') };
  assert.throws(() => resolveWindowsToolchain(env), /Missing Windows SDK x64 kernel32\.lib/);
  const lib = f.put(env.WindowsSdkDir, 'Lib', '10.0.26100.0', 'um', 'x64', 'kernel32.Lib');
  assert.deepEqual(resolveWindowsToolchain(env), { link: env.RUNELLE_LINK, lib });
});
