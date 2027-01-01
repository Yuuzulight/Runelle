# First program with the Runelle 2.0 draft SDK

**Linux x64 · Stage 6 · R10 · `a3e2d2e0c7f7918c53c183744ba137c0ec2e03de`**

Linux x64 review kit SHA-256 `f86abe8f6c2ce0cb3142c05e0195d1790fe05b173c0b217e9548792a3d14afaa`. Verify this digest through an authenticated channel. This pin applies to one Linux build. Other hosts and toolchains require separate receipts.
Use this guide with a trusted target-linked kit supplied for this review.
The [stable v1.2.0 downloads](https://github.com/Yuuzulight/Runelle/releases/tag/v1.2.0)
use a separate toolchain and edition. They do not supply this draft.
If you only have v1.2.0, stop here and follow its own instructions.

## Install once

Start with an authenticated Linux x64 archive from the coordinator. No Git
checkout is required. Use a compatible Linux x64 system with Python 3.10+
and a build toolchain providing C11 `cc`, C++17 `c++`, headers, assembler,
linker and C/C++ system libraries. On Debian, Python 3 and `build-essential`
provide the usual prerequisites. Keep the linker driver, linker, startup
objects, runtime libraries and development libraries for `test` and `run`.
The installed commands below need neither Node nor Python. The installer
compiles tools locally. It needs no package downloads.

In a fresh private directory, save the archive as `kit.tar.gz`. Obtain its
SHA-256 independently from the trusted supplier. Set `SDK_SHA256` to that
64-character digest before running this block. Use a fresh installation
prefix and keep the whole installed tree together.

```sh
set -eu
test "${SDK_SHA256:?missing trusted kit digest}" = "f86abe8f6c2ce0cb3142c05e0195d1790fe05b173c0b217e9548792a3d14afaa"
printf '%s  kit.tar.gz\n' "${SDK_SHA256:?missing trusted kit digest}" | sha256sum -c -
tar -xzf kit.tar.gz
cd runelle-2.0.0-stage6-linux-x64
python3 -I - <<'PY'
import json
from pathlib import Path
m = json.loads(Path("MANIFEST.json").read_bytes())
if (m["gitSha"], m["version"], m["target"], m["compiler"]["kind"]) != (
    "a3e2d2e0c7f7918c53c183744ba137c0ec2e03de", "2.0.0", "linux-x64", "executable"
):
    raise SystemExit("Wrong SDK revision, target or compiler kind")
PY
python3 -I tools/stage6/install-native.py "$HOME/runelle-r10"
```

## Scaffold, check, test and run

Open a shell in a **new empty writable directory** outside the kit. Use a
filesystem that permits execution. This example has no remote dependencies.

```sh
set -eu
export PATH="$HOME/runelle-r10/bin:$PATH"
runelle2 --version
test "$(runelle2 --version)" = "runelle 2.0.0-stage6"
runelle2 pkg init demo hello
src=demo/src/main.runelle
runelle2 check "$src"
runelle2 test "$src"
runelle2 run "$src"
```

The scaffold creates `demo/runelle.toml` with edition `2.0` and
`demo/src/main.runelle`. The directory is `demo` and the package is `hello`.
A successful check is quiet. The TAP report should contain `ok 1` and
`# fail 0`. The last command prints `Hello from hello!`. Test timing varies.
Edit the greeting in the source and repeat just the final three commands.

## Instructions for a coding agent

- Record the archive digest, manifest revision, target and installation
  prefix. The version string alone cannot distinguish draft commits.
  In a later shell, restore PATH and confirm `command -v runelle2` points
  into the recorded prefix. Stop on a mismatch or missing provenance.
- Work in the user's project. Run `pkg init` only for a fresh scaffold.
  Pass the explicit entry file to each command. Keep the compiler, target
  marker, runtime and standard library from the same installation.
- Both `test` and `run` execute native code. Use trusted projects only.
  Here `test` checks the program's exit status. Verify its output separately.
  If linking fails, check `cc`, the host development libraries and execute
  permissions before changing the program.
- This exercise covers one local source file on Linux x64. It does not
  qualify registry downloads, cross-target execution or experimental
  editor and graph commands. Report the first failing command, status
  and relevant diagnostic. Do not switch to a repository bootstrap tool
  or silently substitute a stable compiler.
