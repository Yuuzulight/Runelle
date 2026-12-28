# CLI JSON Diagnostics Schema (v1.0)

`cli.js` emits human-readable text output by default. Pass `--format json` (or `--format=json`) to opt into deterministic, single-line machine-readable JSON output on `stdout` for all supported commands (`check`/`inspect`, `run`/`invoke`, `check-modules`, `run-modules`, `verify`, and `replay`).

Passing `--format text` (or omitting `--format`) preserves default CLI stdout, stderr, and exit codes identically. Passing any unrecognized `--format` value, omitting the `--format` value, or passing `--format` more than once fails cleanly with exit code `1` and `InvalidFormat` on `stderr`.

## Invocation

`--format json` or `--format=json` may appear before the command, after the command, or after positional arguments (except immediately after `--input`, which always consumes the input path):

```sh
node cli.js --format json check example.runelle
node cli.js check --format json example.runelle
node cli.js run --format=json sum.runelle
node cli.js check-modules examples/modules/main.runelle examples/modules/scoring.runelle examples/modules/arithmetic.runelle --format json
node cli.js run-modules examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle --format json
node cli.js verify contract.runelle --format json
node cli.js replay contract.runelle evidence.json --format json
```

## Envelope

Every valid `--format json` invocation writes one JSON object followed by a newline to `stdout` and nothing to `stderr`.

### Top-level fields

| Field | Type | Always present | Description |
| --- | --- | --- | --- |
| `schemaVersion` | `"1.0"` | Yes | Frozen diagnostics schema version string. |
| `command` | `string \| null` | Yes | Canonical command name: `"check"`, `"run"`, `"check-modules"`, `"run-modules"`, `"verify"`, or `"replay"`. Aliases `"inspect"` and `"invoke"` normalize to `"check"` and `"run"`. On usage errors with an unrecognized or missing verb, contains the raw verb string or `null`. |
| `ok` | `boolean` | Yes | `true` when `exitCode === 0`, `false` otherwise. |
| `exitCode` | `0 \| 1` | Yes | Exact process exit code. |
| `result` | `any` | When succeeded (and on non-proved `verify`/`replay` reports) | Command output payload (see below). Omitted on thrown errors. |
| `diagnostic` | `Diagnostic` | When `ok === false` | Structured failure payload (see below). Omitted when `ok === true`. |

### `result` payloads

| Command | `result` type | Value |
| --- | --- | --- |
| `check` (`inspect`) | `"OK"` | Literal `"OK"` when checking succeeds. |
| `check-modules` | `"OK"` | Literal `"OK"` when module graph checking succeeds. |
| `run` (`invoke`) | `number \| boolean \| string` | Evaluated pure program value or host job output text. |
| `run-modules` | `number \| boolean \| string` | Evaluated entry module value. |
| `verify` | `VerificationItem[]` | Array of contract verification items (`name`, `obligations`, `status`, plus `tree`, `witness`, or `reason`). |
| `replay` | `ReplayItem[]` | Array of replayed contract items (`name`, `obligations`, `scope`, `status`, plus `tree` or `witness`). |

When `verify` or `replay` completes normally and returns a report containing at least one item whose `status` is not `"proved"`, `cli.js` sets `ok: false`, `exitCode: 1`, includes both `result` (the complete report array with witnesses/reasons) and `diagnostic` (`code`: `"ContractRefuted"` if any item is `"refuted"`, otherwise `"ContractUnknown"`).

### `diagnostic` object

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `code` | `string` | Yes | Machine-readable diagnostic or fault code. |
| `message` | `string` | Yes | Deterministic human-readable diagnostic summary. |
| `module` | `string` | When present | Defining library module name for library-scoped faults. |
| `line` | `number` | When present | 1-based source line number where the fault occurred. |
| `reference` | `string` | When present | `module.symbol` reference for module resolution faults. |
| `droppedAt` | `number` | When present | 1-based line number of the prior drop/move for `OWN02` use-after-move faults. |

Optional fields are omitted rather than serialized as `null`.

## Exit codes

| Exit code | Meaning |
| --- | --- |
| `0` | Command succeeded (`check`/`check-modules` valid, `run`/`run-modules` returned a value, or `verify`/`replay` proved all contracts). |
| `1` | Any CLI usage/format/file error, static check or module resolution fault, runtime fault, or non-proved contract verification/replay outcome. |

## Diagnostic code domains

The `diagnostic.code` field preserves existing Runelle error and fault codes without renaming:

| Domain | Representative codes |
| --- | --- |
| CLI & I/O | `Usage`, `InvalidFormat`, `File`, `Source`, `InvalidUtf8`, `InputLimit`, `UnexpectedInput`, `MissingInput`, `InputType`, `InvalidEvidence`, Node FS codes (e.g. `ENOENT`) |
| Syntax & grammar | `Syntax`, `Reserved`, `Duplicate`, `Range`, `Unit`, `Limit` |
| Types & data | `Type`, `EmptyType`, `Unknown`, `UnknownField`, `UnknownVariant`, `NonExhaustive`, `ScalarRoot`, `Capacity`, `UnknownMethod` |
| Ownership & host jobs | `OWN02`, `Grant`, `Conflict`, `Denied`, `Missing`, `Protocol`, `Deadline`, `Cancelled`, `Unavailable`, `Engine` |
| Pure modules | `ModuleLimit`, `ModuleHeader`, `DuplicateModule`, `UnusedModule`, `MissingModule`, `ModuleCycle`, `MissingExport`, `PrivateExport`, `DuplicateImport`, `ExportType` |
| Compile-time constants | `ConstantLimit`, `ConstantType`, `ConstantEffect`, `ConstantCycle`, `ConstantOverflow`, `ConstantDivision` |
| Strings & interpolation | `StringControl`, `StringEscape`, `StringUnicode`, `StringHoles`, `StringLimit`, `StringEnd`, `Interpolation`, `InterpolationType` |
| Generics & traits | `GenericExport`, `GenericLimit`, `GenericParameter`, `GenericArity`, `GenericSignature`, `GenericBody`, `GenericArgument`, `GenericCallback`, `InstantiationLimit`, `NotGeneric`, `DuplicateTrait`, `TraitLimit`, `TraitSignature`, `TraitMethod`, `UnknownTrait`, `DuplicateImplementation`, `ImplementationLimit`, `UnknownImplementation`, `ImplementationType`, `MissingImplementation` |
| Pure runtime faults | `Overflow`, `Division`, `Bounds`, `Storage`, `Capacity`, `Limit`, `StringLimit` |
| Contracts, verify & replay | `NoContracts`, `InvalidCertificate`, `ContractRefuted`, `ContractUnknown`, `UnsupportedModules`, `UnsupportedJob`, `UnsupportedTraits`, `UnsupportedGenerics`, `UnsupportedStrings`, `UnsupportedConstants`, `UnsupportedCollection`, `UnsupportedBytes`, `UnsupportedData` |

## Examples

Successful check:

```json
{"schemaVersion":"1.0","command":"check","ok":true,"exitCode":0,"result":"OK"}
```

Module resolution failure:

```json
{"schemaVersion":"1.0","command":"check-modules","ok":false,"exitCode":1,"diagnostic":{"code":"MissingModule","message":"MissingModule scoring line 2 arithmetic.scale","module":"scoring","line":2,"reference":"arithmetic.scale"}}
```

Compile-time constant overflow:

```json
{"schemaVersion":"1.0","command":"check","ok":false,"exitCode":1,"diagnostic":{"code":"ConstantOverflow","message":"ConstantOverflow line 2","line":2}}
```
