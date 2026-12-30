# Standalone Linux x64 module images

The [16-function profile](MODULE16.md) now has a build-only in-memory
entry for the existing [static qualification protocol](../typed-slots/IMAGE.md).
The synthetic inputs are complete source graphs. There is no runtime
input channel. The scalar linker rejects `input Bytes` with UnsupportedBytes
and the driver never reads stdin. The ordinary application CLI still
rejects module builds with UnsupportedModules.

## Build and inspect one example

From a trusted checkout root on Linux x64 with Node 24 and GNU binutils
(as, readelf, objcopy and ld in /usr/bin), run the following. It emits
the pinned 16-function example into a new private directory.

```sh
dir=$(mktemp -d) &&
node - "$dir/graph" <<'JS'
const {graphs16} = require('./compiler/experimental/module-graph/graphs');
const {buildModule16Image} = require('./compiler/experimental/typed-slots/image');
const {entry,libs} = [...graphs16()].find(g => g.name==='5-3-2-int');
const {image,type} = buildModule16Image(entry,libs,'linux-x64');
const digest = require('node:crypto').createHash('sha256').update(image).digest('hex');
require('node:assert/strict').equal(digest,'317d2f3474087e3e18ed6f7c9b4fc57a0e5a62fcb7262d1c9257f775071b69d1');
require('node:fs').writeFileSync(process.argv[2],image,{mode:0o500,flag:'wx'});
console.log(type,image.length,process.argv[2]);
JS
```

After the build succeeds, inspect and run the verified example.

```sh
readelf -W -l -d -r "$dir/graph"
(cd "$dir" && env -i ./graph > record && od -An -td8 -v record)
```

Expect 5944 bytes and two identical lines containing -15 and 9934.
The executable needs Linux x86-64, an executable filesystem and writable
stdout. Its only syscalls are write and exit. It has one read/execute load
segment, a non-executable stack, no interpreter, dynamic section, relocations,
runtime libraries, checkout or Node dependency. The inspection utilities
are only for the example. The fixed replay also needs /proc/self/fd and an
executable /tmp.

## Full replay

```sh
node compiler/experimental/typed-slots/module-image-proof.js --linux-x64
node compiler/experimental/typed-slots/image-proof.js
node compiler/experimental/typed-slots/image-proof.js --pairs
```

The first command uses the 33 graphs from #347. It checks an ordered
digest of the object and independently constructed image expectations
from #350 at 03fbae04120e80659a6f118ad4b90bbe5989cf74. It compares
two builds per graph with reversed library order. The existing linker
checks every object byte against GNU assembly and every executable byte
against the static layout and driver. The proof runs only those verified
images, using a read-only descriptor after unlinking the file in an empty
temporary directory with an empty process environment.

Each process must exit 0 with empty stderr and exactly 32 bytes on stdout.
Each half contains a signed little-endian 64-bit result followed by an
unsigned little-endian 64-bit fuel remainder. Each call starts at 10000.
Keep the build-time type for interpreting Bool. Language faults occupy
the result field and leave the process exit status at zero.

| Synthetic graph | Result word | Remaining per call |
| --- | ---: | ---: |
| 5-3-2-int | -15 | 9934 |
| 5-3-2-bool | 0 | 9934 |
| 5-3-2-division | 2147483649 | 9965 |
| 5-3-2-overflow | 2147483648 | 9968 |
| fanout | 2147483650 | 0 |

The existing 16-function, 12-active-frame and source limits remain.
The new build API takes only entry text, explicit library texts and the
Linux target. There is no optimizer switch, runtime budget, package
resolver, output path or execution option in this API.
