# Linux x64 staged core source qualification

This is a **test fixture**, not an installer, a downloadable bundle, or a
release manifest. Run from a trusted complete checkout after the Linux
Rust-backed CLI is qualified:

    node --test linux-core-prefix.test.js

The test stages precisely eleven repository files (the fixed `CORE_FILES`
list in the test): the CLI, checked pure compiler, eight core interpreter
and proof modules, and Linux app builder. A clean user-only temporary
prefix is created below an aliased directory with spaces. Every copied
file is byte-compared and hashed; the inventory must contain no additional
files. After running, all copied hashes and byte counts are checked again.
No directories or files are copied through a recursive source-tree glob,
and no Git data, caches, credentials, compiler installation or developer
workspace state is copied. Temporary test-owned directories are cleaned up.

The test uses a separate caller directory, an explicit allowlisted
environment (no NODE_PATH or NODE_OPTIONS) and Node's filesystem permission
checks for the interpreter commands to read only the staged runtime and
caller fixtures. Qualified staged core commands:

- `check` / `inspect` and `run` / `invoke` on a checked scalar and the
  existing synthetic demo host; module check/run with explicitly supplied
  library sources; detached aggregate result API.
- `verify` and `replay` on an existing provable scalar contract shape.
- Linux x64 `build` / `native` for the closed scalar subset, using the
  already installed native Rust compiler. The qualification is a real
  x86-64 ELF executable under a minimal runtime PATH, typed JSON results,
  first fault, wrong-host toolchain rejection, existing-file preservation,
  no new destination on error, and aliased native temp cleanup.

The broader full-checkout CLI includes helpers for package resolution,
bundled standard-library sources, profiler, LSP, pre-link/provenance and
experimental branches. Their dependency closures **are not staged by this
minimal test** and are not claimed to work as installed commands here.
The full source checkout remains the supported workflow. Nothing in this
test provides an installer, an uninstall or upgrade operation, artifact
distribution, a license change, an executable proof or OS isolation.

Separate packaging work must qualify the exact bundled package/stdlib and
tooling dependencies, include the actual applicable license/notices, and
build a versioned manifest of the final release candidate before any
external distribution. Cross-platform package claims require independent
qualification on each actual target. The current test can establish only
the staged Linux x64 core dependency closure on its tested toolchain.
