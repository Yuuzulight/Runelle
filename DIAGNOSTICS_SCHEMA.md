# CLI JSON Diagnostics Schema (v1.0)

`cli.js` emits human-readable text output by default. Pass `--format json` (or `--format=json`) to opt into deterministic, single-line machine-readable JSON output on `stdout` for all supported commands (`format`, `check`/`inspect`, `run`/`invoke`, `check-modules`, `run-modules`, `verify`, `replay`, `build`, `native`, `pkg`, `profile`, `provenance`, and `prelink`). The `lsp` subcommand runs the Content-Length JSON-RPC stdio language server directly (`tools/lsp`).

Passing `--format text` (or omitting `--format`) preserves default CLI stdout, stderr, and exit codes identically. Passing any unrecognized `--format` value, omitting the `--format` value, or passing `--format` more than once fails cleanly with exit code `1` and `InvalidFormat` on `stderr`.

## Invocation

`--format json` or `--format=json` may appear before the command, after the command, or after positional arguments (except immediately after `--input` in `run-modules`, which always consumes the input path):

```sh
node cli.js format --check sum.runelle --format=json
node cli.js --format json check example.runelle
node cli.js check --format json example.runelle
node cli.js run --format=json sum.runelle
node cli.js check-modules examples/modules/main.runelle examples/modules/scoring.runelle examples/modules/arithmetic.runelle --format json
node cli.js run-modules examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle --format json
node cli.js verify contract.runelle --format json
node cli.js replay contract.runelle evidence.json --format json
node cli.js native sum.runelle --format json
node cli.js build sum.runelle ./out-bin --format json
node cli.js pkg check ./my-package --store ./store --format json
node cli.js profile sum.runelle --format json
node cli.js provenance verify ledger.json --root . --format json
node cli.js prelink unit.o --format json
node cli.js lsp
```

The optional checkout command `format` returns formatted source as a JSON
string. With `--check`, the result is `"OK"` or a `NeedsFormatting`
diagnostic with exit code 1. Neither check outcome returns source.
An explicit `--write` returns `"OK"` on success and cannot be combined with
`--check`. The formatter reports `readOnly: false` because it supports this
option. By default it still prints without writing.
`format --help` returns usage, help lines, `readOnly` and `entryPresent`.
A missing formatter returns `UnsupportedProfile` on a format request.

## Envelope

Every valid `--format json` invocation writes one JSON object followed by a newline to `stdout` and nothing to `stderr`.

### Top-level fields

| Field | Type | Always present | Description |
| --- | --- | --- | --- |
| `schemaVersion` | `"1.0"` | Yes | Frozen diagnostics schema version string. |
| `command` | `string \| null` | Yes | Canonical command name: `"format"`, `"check"`, `"run"`, `"check-modules"`, `"run-modules"`, `"verify"`, `"replay"`, `"build"`, `"native"`, `"pkg"`, `"profile"`, `"provenance"`, `"prelink"`, or `"lsp"`. Aliases `"inspect"` and `"invoke"` normalize to `"check"` and `"run"`. On usage errors with an unrecognized or missing verb, contains the raw verb string or `null`. |
| `ok` | `boolean` | Yes | `true` when `exitCode === 0`, `false` otherwise. |
| `exitCode` | `0 \| 1` | Yes | Exact process exit code. |
| `result` | `any` | When succeeded (and on non-proved `verify`/`replay` or faulted `profile` reports) | Command output payload (see below). Omitted on thrown errors. |
| `diagnostic` | `Diagnostic` | When `ok === false` | Structured failure payload (see below). Omitted when `ok === true`. |

### `result` payloads

| Command | `result` type | Value |
| --- | --- | --- |
| `check` (`inspect`) | `"OK"` | Literal `"OK"` when checking succeeds. |
| `check-modules` | `"OK"` | Literal `"OK"` when module graph checking succeeds. |
| `run` (`invoke`) | `number \| boolean \| string` | Evaluated pure program value or host job output text. |
| `run-modules` | `number \| boolean \| string` | Evaluated entry module value. |
| `native` | `number \| boolean` | Native compiled scalar result (Darwin via `tools/macos/app.js` or Windows via `compiler/native.js`). |
| `build` | `string` | Output executable path created by `tools/macos/app.js`. |
| `verify` | `VerificationItem[]` | Array of contract verification items (`name`, `obligations`, `status`, plus `tree`, `witness`, or `reason`). |
| `replay` | `ReplayItem[]` | Array of replayed contract items (`name`, `obligations`, `scope`, `status`, plus `tree` or `witness`). |
| `pkg` | `object` | Lockfile generation summary (`lock`), package check summary (`check`), or package run result (`run`). |
| `profile` | `object` | `runelle.profile/v1` deterministic profile report (`status`, `value`/`fault`, `steps`, `fuel`, `memory`, `opCounts`, `functions`, `trace`). |
| `provenance` | `object` | Verified ledger summary (`verify`) or `{ path, sha256, bytes }` (`hash`). |
| `prelink` | `object` | Object validation summary (`{ format, fileSize, sections, symbols }`). |

When `verify` or `replay` completes normally and returns a report containing at least one item whose `status` is not `"proved"`, `cli.js` sets `ok: false`, `exitCode: 1`, includes both `result` (the complete report array with witnesses/reasons) and `diagnostic` (`code`: `"ContractRefuted"` if any item is `"refuted"`, otherwise `"ContractUnknown"`).

When `profile` completes with `status: "fault"`, `cli.js` sets `ok: false`, `exitCode: 1`, and includes both `result` (the full profile report) and `diagnostic` with the fault code (and optional `line`).

### `diagnostic` object

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `code` | `string` | Yes | Machine-readable diagnostic or fault code. |
| `message` | `string` | Yes | Deterministic sanitized human-readable diagnostic summary. |
| `module` | `string` | When present | Defining library module name for library-scoped faults. |
| `line` | `number` | When present | 1-based source line number where the fault occurred. |
| `reference` | `string` | When present | `module.symbol` reference for module resolution faults. |
| `droppedAt` | `number` | When present | 1-based line number of the prior drop/move for `OWN02` use-after-move faults. |

Optional fields are omitted rather than serialized as `null`.

### Sanitization guarantee

JSON error diagnostics scrub absolute host paths (including home, checkout, and temporary directories), raw OS error strings, stack traces, and raw evidence excerpts (such as malformed JSON fragments during `replay`). OS/filesystem errors emit `{ "code": "<ERRNO>", "message": "<ERRNO>" }` and JSON parse errors emit `{ "code": "InvalidEvidence", "message": "InvalidEvidence" }`, matching text-mode sanitization.

## Exit codes

| Exit code | Meaning |
| --- | --- |
| `0` | Command succeeded (`check`/`check-modules` valid, `run`/`run-modules`/`native`/`build` succeeded, `verify`/`replay` proved all contracts, `pkg`/`profile`/`provenance`/`prelink` succeeded, or `lsp` exited cleanly after `shutdown`). |
| `1` | Any CLI usage/format/file error, static check or module resolution fault, runtime fault, non-proved contract outcome, or package/provenance/pre-link validation failure. |

## Diagnostic code domains

The `diagnostic.code` field preserves existing Runelle error and fault codes without renaming:

| Domain | Representative codes |
| --- | --- |
| CLI & I/O | `Usage`, `InvalidFormat`, `File`, `Source`, `InvalidUtf8`, `InputLimit`, `UnexpectedInput`, `MissingInput`, `InputType`, `InvalidEvidence`, Node FS codes (e.g. `ENOENT`, `EEXIST`, `ERR_ACCESS_DENIED`) |
| Syntax & grammar | `Syntax`, `Reserved`, `Duplicate`, `Range`, `Unit`, `Limit`, `WardProfile`, `WardContext` (experimental wards profile), `WeaveProfile`, `WeaveStage` (experimental weaves profile) |
| Types & data | `Type`, `EmptyType`, `Unknown`, `UnknownField`, `UnknownVariant`, `NonExhaustive`, `ScalarRoot`, `Capacity`, `UnknownMethod` |
| Ownership & host jobs | `OWN02`, `Grant`, `Conflict`, `Denied`, `Missing`, `Protocol`, `Deadline`, `Cancelled`, `Unavailable`, `Engine` |
| Pure modules | `ModuleLimit`, `ModuleHeader`, `DuplicateModule`, `UnusedModule`, `MissingModule`, `ModuleCycle`, `MissingExport`, `PrivateExport`, `DuplicateImport`, `ExportType` |
| Compile-time constants | `ConstantLimit`, `ConstantType`, `ConstantEffect`, `ConstantCycle`, `ConstantOverflow`, `ConstantDivision` |
| Strings & interpolation | `StringControl`, `StringEscape`, `StringUnicode`, `StringHoles`, `StringLimit`, `StringEnd`, `Interpolation`, `InterpolationType` |
| Generics & traits | `GenericExport`, `GenericLimit`, `GenericParameter`, `GenericArity`, `GenericSignature`, `GenericBody`, `GenericArgument`, `GenericCallback`, `InstantiationLimit`, `NotGeneric`, `DuplicateTrait`, `TraitLimit`, `TraitSignature`, `TraitMethod`, `UnknownTrait`, `DuplicateImplementation`, `ImplementationLimit`, `UnknownImplementation`, `ImplementationType`, `MissingImplementation` |
| Pure runtime faults | `Overflow`, `Division`, `Bounds`, `Storage`, `Capacity`, `Limit`, `StringLimit`, `WardFailed` (experimental wards profile) |
| Contracts, verify & replay | `NoContracts`, `InvalidCertificate`, `ContractRefuted`, `ContractUnknown`, `UnsupportedModules`, `UnsupportedJob`, `UnsupportedTraits`, `UnsupportedGenerics`, `UnsupportedStrings`, `UnsupportedConstants`, `UnsupportedCollection`, `UnsupportedBytes`, `UnsupportedData`, `UnsupportedWard` (experimental wards profile) |
| Package, provenance & pre-link | `ManifestSchema`, `LockfileSchema`, `TamperedDigest`, `GraphLimit`, `InvalidSchema`, `InvalidPath`, `InvalidDigest`, `InvalidStatus`, `StageReference`, `DigestMismatch`, `FileDigestMismatch`, `OverlappingRegion`, `InvalidRelocationType`, `RelocationOutOfBounds`, `InvalidSymbolSection`, `MissingSymbolTable`, `TruncatedSymbolTable` |

## Examples

Successful check:

```json
{"schemaVersion":"1.0","command":"check","ok":true,"exitCode":0,"result":"OK"}
```

Module resolution failure:

```json
{"schemaVersion":"1.0","command":"check-modules","ok":false,"exitCode":1,"diagnostic":{"code":"MissingModule","message":"MissingModule scoring line 2 arithmetic.scale","module":"scoring","line":2,"reference":"arithmetic.scale"}}
```

Sanitized missing-file failure:

```json
{"schemaVersion":"1.0","command":"check","ok":false,"exitCode":1,"diagnostic":{"code":"ENOENT","message":"ENOENT"}}
```
