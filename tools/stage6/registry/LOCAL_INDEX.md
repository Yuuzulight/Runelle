# Loopback reference for the signed index

Use this fixture alongside the [native registry client](README.md) when testing local packages. It needs Node 22+ and the repository’s registry helpers. The consumer remains a native executable. No package manager, external registry, TLS setup or network credential is needed.

## Try two publishers

From the repository root, save this as a local `fixture.json`:

```json
[
  {"name":"demo","version":"1.0.0","deps":{"math":"^1.0.0"},"files":{"src/main.runelle":"program return 42\n"}},
  {"name":"math","version":"1.9.0","files":{"src/lib.runelle":"program return 6\n"}},
  {"name":"math","version":"1.10.0","files":{"src/lib.runelle":"program return 7\n"}}
]
```

Start `node tools/stage6/registry/local-index.cjs fixture.json`. The process prints one JSON line with `origin`, `keyDir` and a `keys` map of package names to absolute public PEM paths. Keep it running. In another shell, set `ORIGIN` and `KEYDIR` from that line and set `BIN` to the trusted absolute path of your built runelle2-registry.

```sh
STORE="$(mktemp -d)"
"$BIN" update demo '*' "$STORE" "$KEYDIR/demo.pem" "$ORIGIN" --test-loopback
"$BIN" update math '^1.0.0' "$STORE" "$KEYDIR/math.pem" "$ORIGIN" --test-loopback
"$BIN" locked demo '*' "$STORE" "$KEYDIR/demo.pem" "$ORIGIN" --test-loopback
```

The demo archive includes `registry_dep math ^1.0.0` in its signed `runelle.pkg`. The client in #387 requires a separate update for each dependency. It chooses math 1.10.0 here. There is no package execution. SIGINT or SIGTERM on POSIX closes the service and removes its temporary public keys. Each start creates fresh keys and a new loopback origin. Use a new private store for each run.

## JavaScript fixture API

```js
const {startIndex} = require('./tools/stage6/registry/local-index.cjs');
const svc = await startIndex(rows, {serial: 2, expires: Math.floor(Date.now()/1000) + 600});
try {
  // svc.origin, svc.keyDir, svc.keys.get('demo'), svc.requests
  // Use async child_process.execFile so the server can service client requests.
} finally {
  await svc.close();
}
```

Call the example inside an async function. Pass the fixture array as `rows`. File values can be strings or Node Buffers. No fixture value names a file to read from disk. Each archive gets one generated manifest with name, version and sorted dependency declarations. Omit yanked versions. The service permits unresolved dependencies for negative tests. Serial and expiry are positive uint64 values, defaulting to 1 and an hour from startup. Use decimal strings above Number.MAX_SAFE_INTEGER. The service retains the first 4,096 successful GET paths for assertions.

## Boundaries and verification

The service precomputes immutable snapshots with one in-memory Ed25519 signing key per package across all its versions. Only public keys are written, under a private temporary directory. Each index signs exact LF-terminated rows. Each archive is also signed independently and hashed. Build metadata cannot disambiguate tied SemVer precedence. Input limits are 4,096 rows overall, 512 versions per package, 16 MiB per archive and 64 MiB of archives in total. The file-based CLI accepts up to 16 MiB of fixture JSON.

Only literal 127.0.0.1 on a random port is bound. The HTTP interface permits exact GET requests to `/v1/packages/NAME/signed-index` and `/v1/packages/NAME/VERSION/archive`. There is no upload, signing, key distribution, path lookup, remote fetch or deployment facility. Local processes can read fixture data, so supply only public test inputs. This disposable service provides no persistent serial management or production publisher trust.

```sh
RUNELLE_REGISTRY_BIN=/absolute/path/to/runelle2-registry node --test tests/stage6-local-index.test.js
```

Without the binary variable the native consumer case is skipped. The other tests cover canonical signatures, exact large-version ordering, distinct keys, immutable responses, rejected routes and fixture validation. The signal cleanup test requires POSIX.
