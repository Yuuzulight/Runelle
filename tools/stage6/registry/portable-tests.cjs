'use strict';
// Run from a Visual Studio Developer shell on Windows, or with CXX=c++ on Unix.
// These are pure C++17 tests. No registry, TLS library or Stage-6 build needed.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const windows = process.platform === 'win32';
const cxx = process.env.CXX || (windows ? 'cl.exe' : 'c++');
const msvc = /^(cl|clang-cl)(\.exe)?$/i.test(path.basename(cxx));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-solver-'));
const options = { cwd: work, stdio: 'inherit' };
try {
  for (const name of ['semver-test', 'solver-test']) {
    const source = path.join(__dirname, name + '.cpp');
    const output = path.join(work, name + (windows ? '.exe' : ''));
    const flags = msvc
      ? ['/nologo', '/std:c++17', '/EHsc', '/permissive-', '/W4', '/WX', '/O2', source, '/Fe:' + output]
      : ['-std=c++17', '-Wall', '-Wextra', '-Werror', '-pedantic-errors', '-O2', source, '-o', output];
    execFileSync(cxx, flags, options);
    execFileSync(output, [], options);
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
