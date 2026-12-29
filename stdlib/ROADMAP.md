# Standard library roadmap: useful before broad

Baseline: Runelle `fc568f752a98d31c1ed78c643219c28623324f89` (current
main at assessment). This small draft adds one pure module, not a
new runtime, package registry, or production app migration.

## Current verified boundaries

- Seven existing language modules: ascii, bounds, decimal, scalar, signed,
  math and json. The json module offers scalar predicates and an incremental
  syntax/state validator; it is not a general JSON value tree API. The
  host Node libraries in `stdlib/json.js`, `math.js`, `codec.js` are useful
  for package tooling, but are not compiled Runelle implementations.
- Pure module export signatures are Int/Bool; local aggregate values exist
  but cannot cross the library boundary. Entry-only Bytes capped at 256;
  strings, collections and aggregate support differ by backend. Modules,
  strings and constants are rejected in default scalar emission/proof/replay.
  Experimental compiler profiles in draft PRs are not shipped APIs.
- Package manifests and canonical lockfiles resolve local, offline
  content-pinned modules and dependencies. No implicit imports, network
  registry, package installation scripts or external effects.
- Existing source/graph/fuel/collection budgets and host authorization
  remain mandatory, with no implicit I/O. For current support see
  [MODULES](../MODULES.md), [COMPATIBILITY](../COMPATIBILITY_1_0.md) and
  [SPEC](../SPEC_1_0.md).

## External comparison and priorities

Anomaly's Blood is an early pre-alpha general-purpose language, with
a broad first-party library catalog and explicit service/dependency
capabilities. Its own [repository README](https://github.com/anomalyco/blood/blob/dev/README.md),
[package catalog](https://github.com/anomalyco/blood/blob/dev/pkg/README.md)
and [package guide](https://github.com/anomalyco/blood/blob/dev/docs/guide/packages.md)
illustrate categories worth supporting; they are not code inputs to this
draft. Its crypto/TLS warnings are a reminder that breadth does not imply
production readiness. No external implementation was copied or executed.

| Priority | Category | Runelle today | Ecosystem value and required foundation |
|---|---|---|---|
| P0 | Checked numeric/bounds and bytes/text validation | Existing scalar modules; add strict UTF-8 state validator | Mana/Folio/Arcana document payloads, compiler tokens; current pure scalar module boundary sufficient for narrow state machines. |
| P0 | Reusable compiled libraries and bounded buffers | Interpreter module/linker; offline package hashing; native module/Bytes limits | Freeze source/module ABI and regression parity, bounded immutable/mutable buffers and explicit allocation/error contracts before general codecs. Keep old backend rejection predictable. |
| P1 | Structured safe data (JSON, CSV, TOML, binary serialization) and collection/text utilities | Incremental JSON syntax, scalar decimal, Node JSON/codec | Mana persistence, Folio renderer, Arcana requests, Elysia storage; typed aggregate/string/byte module APIs, bounded buffers and explicit streaming, schema/error contracts. Build pure format parsers before file/network adapters. |
| P1 | Test/property/fuzz corpus, docs and offline packaging | Node checks, fixtures, explicit manifests/lockfiles, proof/replay for restricted programs | Document one deterministic contract per module, boundary/property fixtures, reproducible locks, language/API versions, provenance; improve catalog discovery without enabling network. |
| P2 | Text matching, diff, fuzzy, Unicode operations | ASCII and scalar UTF-8 validation only; no regex/normalization | Mana retrieval and Folio text processing; immutable Unicode strings/slices, bounded memory/time, explicit Unicode data versions. |
| P2 | Time, filesystem, async runtime, service interfaces, observability | Explicit limited job capabilities; no general ambient host service | Mana scheduling/connectors, Elysia durable sync; typed capabilities and cancellation/drain, sandboxed host implementations, safe error handling and stable ownership/FFI. Do not bypass approval/consent. |
| P3 | Image/audio/color, math/tensor, compression/archive | No general production compiled buffer/vector, floating-point/tensor or media runtime | Sylphira graphics/audio, Aether inference, Folio documents; stable numeric/bitwise ops, checked lengths, vector/GPU/host interoperability and codec test vectors. Archive integrity/path policy belongs in host layer too. |
| P3 | HTTP/RPC/SQL, native UI and platform services | Not a shipped general-purpose host/runtime surface | Keep existing Folio/Arcana/Elysia/Mana adapters and audited third-party transport/crypto/OS libraries until typed capabilities, ABI, storage recovery and cross-platform tests are ready. |

Recommended sequence: add small deterministic language modules with
explicit scalar contracts now; harden modules/Bytes and typed ownership
before broad format/collection APIs; build host grants and verified ABI
before I/O/network/database/GUI. Reuse audited dependencies through explicit
interop rather than inventing production cryptography or device drivers.
Count only tested, versioned library APIs, not source line totals or
draft feature names. Integrations with existing products are separate,
opt-in, rollback-capable milestones and require application acceptance tests.
