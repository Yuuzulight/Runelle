# Offline CPU and WAV library check

For an explicit offline install, see the [archive recipe](DISTRIBUTION.md).

From a trusted #257-based checkout with Node 22.13 or later, run

    node --test tools/offline-libraries/closure.test.js

The test checks the seven LF files in [SHA256SUMS.txt](SHA256SUMS.txt)
against a fixed list, copies only those files, moves the private directory
and checks the inventory before and after use. It also detects a changed
or missing converter before any further invocation. The temporary copy
is removed at the end. No installer, network, build tools, device or
package registry is involved.

The [tensor](../../runtime/tensor/README.md) and
[WAV](../../runtime/wav/README.md) examples use paths relative to the
root containing both runtime directories. Node loads these local JS
modules directly. The test runs the causal attention example (3, 6, 9)
and checks byte-exact binary pipes for 8 kHz mono and 48 kHz stereo.
It requires a mismatched decode to fail without output. Those processes
have read permission only for the moved copy. The separate hosted example
uses the checkout interpreter with the relocated sum-block.runelle and
the decoded input and must print -1. The interpreter, checkout tests
and optional Python comparison are outside the seven files.

## What each installation contains

| Path | Contents and entry point |
| --- | --- |
| Trusted checkout | Run `node cli.js doctor --format=json`, `node cli.js check example.runelle` and `node cli.js run example.runelle`. Expect OK and Hello, Runelle! The two library directories are present here. |
| [macOS Intel or Apple Silicon](../macos/README.md) | From the full 73-row offline source inventory, `node tools/macos/setup.js "$HOME/Runelle local"` writes 46 files including `runelle-cli`, the package library and language server. Keep Node on PATH. Run `"$HOME/Runelle local/runelle-cli" doctor`. Supply example paths separately. Statistics uses the interpreter. |
| [Linux and Windows x64 statistics](../statistics/README.md) | Use `node tools/statistics/stage.js NEW_DIRECTORY` from the checkout. Source copies have 29 Linux or 32 Windows files. The explicit --linux-image or --windows-image option stages 31 or 34 files respectively with a verified image. Run `node cli.js doctor` inside the copy. Use the documented sample with run-modules or experimental-statistics. Expect bytes=10 digits=4 digitSum=12. |
| [Linux core](../linux/CORE_PREFIX_TEST.md) and [package prefix](../linux/PKG_PREFIX_TEST.md) | Temporary 12-file and 32-file regression fixtures. Neither installs a system command. |

These existing prefixes omit the two JS libraries and the formatter.
Doctor reports selected CLI files and tool candidates. It does not
validate the library inventory or guarantee a working toolchain. A
successful report may list missing features. Runelle pkg manifests
describe Runelle application dependencies. They do not install these
JS modules. No npm package manifest ships here.

## Removal and upgrade

Use a new private directory under an existing parent for each setup
or statistics trial. The tools refuse an existing destination. Neither
registers an uninstall command. Move any user files out first, remove
only the dedicated directory you created, and undo any PATH entry you
added yourself. Keep the checkout, Node and shared toolchains. For an
upgrade, test the new directory before retiring the old one.
