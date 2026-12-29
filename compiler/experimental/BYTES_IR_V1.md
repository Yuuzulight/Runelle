# Experimental bounded Bytes V1 direct-compiler IR model

This is a verified **IR-only** bridge on the direct Linux ELF experiment, not
a native Bytes backend. No JS, Rust, Wasm, COFF, Linux CLI or native compiler
entry point is switched to this profile. The existing scalar native IR and
closed ELF object generator still reject Bytes.

`lower(source)` validates source (max 65536 UTF-8 bytes) using the checked
pure frontend with its separate opt-in Bytes scalar gate. It serializes
canonical JSON `[1, functions]`, each function as `[parameterTypes,
resultType, body]`, each body node as `[operation, type, operand, children]`.
All values are Int32 or Bool, except a Bytes input node allowed only as the
first operand of length or byte. The argument-free final function is the
root; calls and repeat steps refer only backwards. No Bytes values escape,
no arrays, aggregates, strings, contracts, modules, capabilities, generics,
traits, constants or host calls. Entire programs including dead nodes and
unused functions are verified. The standalone decoder checks exact version,
canonical encoding, signatures, fuel-relevant tree structure, size (4 MiB
encoded, 32768 nodes), depth (32), call height (64) and arity (16). It
rejects malformed input independently before any evaluation. This is a
JSON representation of the IR, not a stable external binary ABI.

`model(wire,input)` evaluates that verified structure with an immutable
copy of a non-shared Uint8Array view, using the existing snapshot helper.
Its logical length is 0..256; no separately supplied length or pointer and
no user-controlled copy size. Missing, wrong type, detached, shared and
oversized snapshots retain existing faults. `runModel(source,input)`
validates source before any input. Every visited node (including input)
costs one unit of the existing 10000 fuel. Only the chosen conditional arm
executes. All call/operation children evaluate left to right; repeat
evaluates count and seed before testing the bound. Byte reads check signed
index >= 0 and index < logical length. Exact BigInt checked arithmetic
provides an independent numerical oracle for the model. Successful results
carry value, fuel used and number of successful byte reads for diagnostics.
No program can obtain a snapshot pointer, mutate the snapshot, or perform
host effects.

```sh
node --test compiler/experimental/bytes-ir-v1.test.js
```

The tests embed the exact synthetic PCM source at PR #83
(commit 1df08f91c66a961ee4c94b5b399b4c158306e880, blob
0e51c6b3570ad308e777dac89cfca8fc3fd81d1c); no recordings, external programs,
or native executable input. They compare 257 lengths, 315 signed sample
positions and 8 exact fuel/read-count cases against the pure interpreter
and a simple independent signed PCM oracle. They also check malformed IR,
source-before-input, first-fault, input-copy, bounds, lazy behavior and
legacy native rejection.

A subsequent direct backend should accept only verified V1 IR and add a
distinct immutable-snapshot calling convention whose logical length,
bounds, stack lifetime, registers, result word and all fault destinations
are independently checked. Begin with fixed length and byte extraction
fixtures, require exact symbolic assembler, ELF and linked-function bytes
before trusted execution, and only then qualify the full PCM fixture.
This patch does not emit code, link objects, run native code, or claim
compiler speed, stable ABI, production audio handling or release readiness.
