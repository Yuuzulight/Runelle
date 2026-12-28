# Explicit pure modules

Run these commands from the repository root. The first checks the graph.
The second prints 41.

```sh
node cli.js check-modules examples/modules/main.runelle examples/modules/scoring.runelle examples/modules/arithmetic.runelle
node cli.js run-modules examples/modules/main.runelle examples/modules/scoring.runelle examples/modules/arithmetic.runelle
```

The host opens only the listed user source files. The first is the entry.
The rest are library texts. Names come from declarations, independently
of filenames and library argument order. Omitting arithmetic produces
`MissingModule scoring line 2 arithmetic.scale` even beside the original file.

Embedders can pass strings directly. The optional second argument of run
remains the byte input for an entry declaring input Bytes. For such entries
use `node cli.js run-modules ENTRY --input INPUT LIBRARY ...`. The host
checks the module graph before opening the explicit binary file. The same
256-byte limit as standalone run applies. See [input statistics](examples/statistics/README.md).
In run-modules the first argument after ENTRY is the only option position.
Pass `./--input` for a first library literally named `--input`. The flag and
input path do not count toward the 1–16 library arguments.

```js
const { parse, run } = require('./runelle/pure');
const entry = 'program import math.square return square(6)';
const sources = ['module math export fn square(x:Int)->Int{return mul(x,x)}'];
parse(entry, sources);
console.log(run(entry, undefined, sources)); // 36
```

## Linking and visibility

A library starts with `module name` and has no root expression or initializer.
Imports follow the header, before types and functions. In the entry they
follow program and its optional byte input declaration. Each
`import arithmetic.scale` adds one local function named scale. Names use the
ordinary identifier rules. There are no search paths, URLs, environment
lookups, package downloads or implicit sibling imports. The resolver receives
an array of source strings and never opens user files or network connections.

Functions are private unless declared with `export fn`. Imported functions
are never implicitly re-exported. Each library has its own declarations.
A private helper remains bound to its defining library even when the caller
defines the same name. Only Int and Bool cross function boundaries between
units. Libraries may use private structs, enums and collections. Exporting
an aggregate signature fails with ExportType. Local calls still require an
earlier definition. Libraries cannot declare host input.

The resolver indexes supplied headers, follows imports depth first in source
order, and checks each reachable library once per parse. It rejects unused
libraries. Nothing persists between calls. All declarations, even private
functions, are type-checked within each linked unit. Imports bind typed
function bodies. Calls run within the entry evaluator, sharing its 10000
fuel units and 4096 cumulative collection slots. No extra module dispatch
charge applies. Expanded expression height remains limited to 64 across calls.

## Limits and errors

- At most 16 libraries and 32768 UTF-16 code units including the entry
  (ModuleLimit). Each unit retains the 8192-unit limit (Source).
- ModuleHeader and DuplicateModule reject malformed or repeated headers.
  UnusedModule rejects supplied sources outside the entry graph.
- MissingModule means no such supplied library. MissingExport means the
  library lacks that function. PrivateExport means it exists but is hidden.
  ModuleCycle rejects self-imports and longer cycles even in unused functions.
  These diagnostics carry the importing line and reference, and the importing
  module name for library errors.
- DuplicateImport rejects an occupied local import name. Duplicate rejects
  conflicting declarations. Type rejects mismatched calls.
- Proof search, certificate replay and scalar native/Wasm emission fail
  with UnsupportedModules for library sources or importing programs. The
  job grammar remains separate. Contracts are still erased during execution.

Run `node --permission --allow-fs-read=. modules.test.js` under the serial
resource guard. Remaining work includes exported nominal types, aliases,
package identity, module-aware proof and compiler support, and byte input
for the multi-file CLI.
