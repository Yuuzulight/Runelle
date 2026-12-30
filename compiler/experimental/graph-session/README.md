# Opt-in scalar graph rebuild session

This is a separate in-memory library experiment on [the checked graph
compiler](../graph/README.md) at a5143b88d0b3b296532f7fb0a07204bae1198680.
It leaves both the CLI and the independent-source session unchanged.

## Entry point

From the repository root in a trusted checkout, run this example with Node.

```js
const fs = require('node:fs');
const {createGraphSession, closed} = require('./compiler/experimental/graph-session/session');
const read = name => fs.readFileSync('examples/modules/'+name+'.runelle','utf8');
const build = createGraphSession(closed);
const entry = read('main');
const libraries = [read('scoring'),read('arithmetic')];
const first = build([{entry,libraries}])[0];
const again = build([{entry,libraries}])[0];
console.log(first.type, first.object.equals(again.object)); // Int true
```

Use the exported pair configuration for the private pairi32 ABI. Its
entry must satisfy the #260 witness. Use a new session per project and
ABI. Discard it on compiler or toolchain replacement. No global map,
disk cache, path resolution, build daemon, runtime input or compiler
option forwarding. The returned buffers are independent copies.

## Invalidation and limits

* A call supplies a complete batch of 1..8 explicit graphs. One graph
  contains exactly entry and libraries. Arrays must be plain same-realm
  arrays with only own data slots and length. Configurations and requests
  are plain records. No proxies, accessors, metadata or extra arguments.
  Configuration is validated and copied at creation. The only accepted
  settings are the two exported value combinations. Target is linux-x64,
  profile checked-graph-v1, fuel 10000, and toolchain the private ELF
  encoder version plus the running Node version. Compiler identity is
  also scoped to the loaded implementation. Hot module replacement is
  unsupported. The external linker is outside the cache.
* Before lookup, snapshot every bounded request. Enforce 1..16 libraries,
  8192 UTF-16 code units per source and 32768 combined. A single framed
  fingerprint includes the fixed settings, complete entry including root
  selection, and every supplied direct and transitive library in order.
  Each field uses a little-endian 32-bit code-unit count and UTF-16LE
  payload. SHA-256 indexes a map. An exact byte comparison against a
  successful compile is mandatory. No normalization or digest-only hit.
* On any difference, compile the whole affected graph through #260.
  This rechecks imports, cycles, duplicate or missing definitions, unused
  modules, visibility, typing, graph-wide call indices, private ABI and
  unsupported features. Reordering libraries or editing whitespace also
  invalidates. Graphs supplied independently must include their full
  dependencies. An edit to a shared helper must be supplied to **each**
  consumer. There is no filesystem watcher or partial relinking.
* Results are staged in request order. A failure returns no results and
  publishes no generation. One prior successful generation is retained.
  First fitting unique keys win within 128 KiB charged as framed bytes
  plus object bytes plus 64 per digest. Entries outside the cap still
  compile. Temporary outputs, JS metadata and overlapping old/new
  generations are outside that payload cap.

## Correctness

From compiler/experimental/graph-session on a trusted Linux x64 host,

    node test.js
    node qualify.js
    node ../graph/qualify.js
    node ../rebuild/module-gate.js

The isolated test counts compiler calls and checks 240 exact object/type
comparisons, 58 refusals, independent sessions, ABI separation, mutation
of returned buffers, graph permutations, rollback and eviction. Under
pressure 6 of 8 recompile. The eight-graph sequence produces miss counts
8, 0, 1, 1, 2, 8. A 12-object cache-hit digest matches #260 unchanged.

The fixed native gate requires exact parity with separately flattened
sources and clean graph builds before native execution. Independent GNU
assembly, ELF corruption checks and linked-symbol byte validation precede
each executable. Eleven pair cache hits pass 544 dynamic pairs both
directly and via the dirty-register ABI probe, with the interpreter,
flat program and explicit results agreeing. These cover shared private
helpers, direct and transitive changes, combined edits, lazy and competing
faults, overflow, division and fuel boundaries. The unchanged #260 gate
also checks closed execution, themed syntax and deterministic linking.
Other hosts cannot qualify Linux execution. No benchmark object is run.

## Build measurements

    taskset -c 2 node study.js pilot > /tmp/graph-pilot.csv
    taskset -c 2 node study.js confirm > /tmp/graph-confirm.csv
    python3 stats.py /tmp/graph-pilot.csv /tmp/graph-confirm.csv

Linux 6.18.64 x86-64 Xeon Platinum 8573C VM CPU 2, Node 24.22.3.
Native checks used GCC 14.2.0 and GNU binutils 2.44. [Pilot](pilot.csv)
and [confirmation](confirm.csv) use six and twelve interleaved pairs
respectively. Order is seeded then reversed every other pair. Clean calls
compilePairModules for every request. Cache uses a new session per arm.
Both workers preload the same sources and perform an identical standalone
warmup before the timed sequence. Initial means no cached objects yet.
Session creation, hashing outputs and process launch are outside revision
times. Every timed type and object digest matches a clean reference
(1944 outputs across both runs).

[Fixtures](fixtures.js) use one entry or eight independent graphs.
Each revision builds on the previous revision. Change the selected
entry's condition, then its direct scoring dependency, then the private
arithmetic helper shared with a second consumer. Finally change every
entry's computation. The one-graph control has no possible reuse on any
edit. Fixed order, JIT and allocation history can affect individual steps.
The direct edit won only 1/6 pilot pairs and 8/12 confirmation pairs for
eight graphs. Treat this as inconclusive. Do not infer a benefit for
a single changed graph or a first build.

Eight-graph confirmation medians ± MAD in ms. Ratio is median within-pair
clean/cache time. A win means lower session time.

| Revision | Clean | Cache | Ratio | Wins / 12 |
|---|---:|---:|---:|---:|
| Initial | 2.9868 ± .3406 | 6.0339 ± .9897 | .562 | 1 |
| Unchanged | 5.0722 ± 1.0606 | .3745 ± .0577 | 11.319 | 12 |
| One entry | 5.2012 ± 1.0921 | .5937 ± .1086 | 7.706 | 12 |
| Direct dependency | 4.4089 ± .9566 | 2.9542 ± .4559 | 1.324 | 8 |
| Transitive dependency | 8.1797 ± 1.3421 | .8417 ± .1724 | 6.809 | 12 |
| All entries | 3.7744 ± 1.2798 | 5.5494 ± .9591 | .680 | 2 |

Full worker wall includes launch, warmup, compilation, hashing, reporting
and exit. Eight-graph medians were 105.5774 / 88.2266 ms clean/cache
(11/12 wins). Peak RSS via process.resourceUsage().maxRSS was 41.45 /
37.39 MiB. One-graph worker medians were 75.9347 / 74.8229 ms (5/12
wins), peak 33.96 / 34.21 MiB. Worker-level fields repeat per revision
and count once per worker. RSS reflects allocation history, not retained
payload. This measures a specific incremental edit sequence. No native
throughput, single-build, production or universal memory gain is claimed.
