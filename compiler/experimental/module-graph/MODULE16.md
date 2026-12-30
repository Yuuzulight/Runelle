# Opt-in 16-function module graphs

The existing [graph profile](README.md) stops at eight functions in
`typed-slots/index.js` during planning, after typed validation. The
new source-only entry selects a 16-function plan for Linux x64 and
direct Wasm. Other targets and the old APIs keep the original limit.

## Build and replay

From a trusted Linux x64 checkout with Node 24, GNU binutils and cc run

```sh
node compiler/experimental/module-graph/proof.js --linux-x64 --module16
node compiler/experimental/module-graph/proof.js --linux-x64
node --test compiler/experimental/module-graph/module16.test.js
```

Build the largest diamond in memory without running it.

```sh
node - <<'JS'
const {graphs16} = require('./compiler/experimental/module-graph/graphs');
const {entry,libs} = [...graphs16()].find(x => x.name==='5-3-2-int');
const linux = require('./compiler/experimental/typed-slots/source');
const wasm = require('./compiler/experimental/typed-wasm');
const a = linux.compileModule16(entry,libs,'linux-x64');
const b = wasm.compileModule16(entry,libs,'wasm32-unknown-unknown');
console.log(a.type,a.object.length,b.type,b.bytes.length);
JS
```

Expected output is `Int 2036 Int 3519`. Both functions take source text and
an explicit nonempty array of trusted library strings. No caller-supplied
file resolver, IR, callback or execution option is accepted.

## Limits and layout

* Up to 16 functions including the entry and private helpers. The existing
  source bounds are 16 libraries, 8192 UTF-16 code units per source and
  32768 in total. Only exported scalar functions cross units.
* At most 12 simultaneously active Runelle frames including the entry.
  At each call take one plus the already checked callee depth. Take the
  maximum across sequential steps and both conditional arms. The single
  permitted entry repeat counts its step once because iterations return
  before the next invocation. Check unused functions too.
* Existing limits of eight arguments, 32 slots, 64 instructions per frame
  and four conditional levels remain. Fuel stays at 0 through 10000.
  The ELF text and complete Wasm module each have a 65536-byte ceiling.
* Linux uses signed 32-bit relative calls. A conservative bound for the
  generated graph is 12 × (128 local bytes + 16 saved frame and return
  bytes + 64 outgoing argument bytes) = 2496 bytes, excluding the host.
  The slot displacement remains within signed eight bits. Wasm's extra
  execute wrapper has index at most 16, within a single unsigned LEB byte.
  No runtime stack-size claim is made for the Wasm engine.

## Evidence

The new replay covers eight shapes spanning nine through sixteen functions,
each with signed Int, Bool and competing Division and Overflow outcomes.
The 5-3-2 shape reaches 12 frames. Its Int case yields -15 after 66 visits.
The [original model](README.md) counts expressions independently of the
compiler. A further graph calls its predecessor three times at each of
eight levels. Starting at two visits and applying C = 3 + 3 × C gives
22962 visits. Every permitted budget must return Limit with zero left.

Expect 33 programs, 410 supply-order checks and 330033 result and fuel
observations per backend. The proof exercises the interpreter CLI, checks
GNU assembly and linked symbol bytes before native execution and checks
Wasm sections and signatures before V8 execution. The old replay covers
40 programs and 400040 observations per backend. Tests compare the old
and new objects byte for byte on those programs and check depth, size,
target, argument and source refusals. No Windows or Darwin extension is
implied by these results.
