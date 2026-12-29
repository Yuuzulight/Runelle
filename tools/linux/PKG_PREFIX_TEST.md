# Linux x64 staged package/default standard-library qualification

This builds on the test-only [core prefix qualification](CORE_PREFIX_TEST.md).
It is a dependency-closure regression, **not an installer, packaged artifact,
distribution grant or production filesystem/permission change**.

    node --test linux-pkg-prefix.test.js

A fixed 29-file closure is staged from a trusted checkout: the eleven
core runtime files, six package-tooling JavaScript modules, five
standard-library JavaScript modules, and seven pure `.runelle` standard
library sources. Two isolated temporary copies use an aliased parent
and paths with spaces. An exact inventory and SHA-256/length check
records the originals and verifies both staged copies after tests.

A synthetic external application uses `bounds.validIndex` and
`math.clamp_int` and declares only those two bundled standard libraries.
There is no external dependency, package store, registry, network
selection, installation or use of `--stdlib`. The explicit subprocess
environment excludes ambient NODE_PATH and NODE_OPTIONS; Node permission
checks limit reads to the staged prefix and fixture application.

- `pkg lock` in read-only mode produces a deterministic canonical lock
  with the exact two bundled source records (filename, byte count,
  SHA-256) and only the single local package. Independent CLI invocations
  agree on serialized bytes and lock digest.
- The existing `pkg lock --write` fails closed with ERR_ACCESS_DENIED
  under this intentionally narrow read allowance, even with write
  permission to the fixture app, because the production no-symlink
  writer checks every output ancestor, including the enclosing system
  temporary directory. No lockfile is created. The regression does not
  broaden read access to the temp root or weaken that guard.
- The **test harness only** materializes the validated canonical bytes
  in its own fixture with exclusive creation. `pkg check` and
  `pkg run` then verify that lock using the default staged stdlib,
  report the matching digest, read the declared two modules, and
  return 42.
- Appending inert whitespace to `bounds.runelle` in the separate
  staged negative-control copy triggers TamperedDigest for both
  check and run, without a partial result. The fixture restores that
  copy and checks the inventory, original hashes, source and lock
  file bytes; all test-owned files are cleaned up.

This proves dependency-closure and default resolution for the two
exercised standard library modules, not every function in the other
staged libraries, and does not qualify dependency-store distribution,
the restricted production lock writer, or other optional tool closures.
A complete distribution requires explicit licensing, a versioned
manifest of the final artifact, and separate actual-target qualification.
