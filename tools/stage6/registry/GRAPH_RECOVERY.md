# Offline graph repair on Linux and macOS

Use the same private directories, origin, root and constraint as the original
`graph-update`. Stop processes using the installation first. Check it with
ordinary `graph-locked`. If an installed source tree is missing, changed or
contains unexpected entries, opt into one offline repair invocation:

```sh
RUNELLE_REPAIR_GRAPH=1 "$OUT/runelle2-registry" graph-locked app '*' "$STORE" "$TRUST_DIR" "$ORIGIN"
"$OUT/runelle2-registry" graph-locked app '*' "$STORE" "$TRUST_DIR" "$ORIGIN"
```

For a test origin, retain the original `--test-loopback` flag. The graph
commands reject other values of this variable and reject it on graph-update.
Without the variable graph-locked is read-only.

The operation takes the usual graph lock, requires an intact registry.lock
and checks the pinned publishers, signed snapshots, active expiry, cached
archive sizes, hashes and signatures, bundle paths and dependency resolution.
It requires byte-for-byte reconstruction of the existing lock, including
inactive rollback floors. If the installed trees already verify, nothing is
replaced. Missing or invalid trust, archives, lock data or package directories
require trusted recovery outside this operation. It does not download data,
change package selections, restore old locks or discover trust keys.

For a damaged installation the client needs free space for an entire second
copy. It stages and verifies the active packages using the authenticated
archives and rechecks expiry before exchanging the two directories with
Linux `renameat2(RENAME_EXCHANGE)` or macOS `renamex_np(RENAME_SWAP)`.
The generation path and lock bytes stay
unchanged. There is no non-atomic fallback. The private parent directory
retains the old tree under a random .quarantine-XXXXXX name. Treat all such
directories as untrusted, including partial staging left by interruption.
Never execute their contents or follow their links. No quarantine is
automatically purged. A sync failure after exchange reports an error but
leaves both trees in place. Re-run ordinary verification before use.

The trusted local store, ancestors, key directory and clock assumptions in
README.md still apply. This cannot detect restoration of an entire old store,
and the graph lock does not serialize unrelated filesystem writers.
