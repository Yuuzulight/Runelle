# Strict UTF-8 byte validation

`utf8.runelle` is a dependency-free pure Runelle module implementing an
incremental UTF-8 well-formedness check for Unicode scalar encodings (see
[RFC 3629, sections 3–4](https://www.rfc-editor.org/rfc/rfc3629.html)).
It does not decode characters, allocate strings, normalize text, detect
text encoding, sanitize contents, or validate JSON/HTML. In particular,
valid UTF-8 can still contain a NUL, BOM or other control characters:
application policy is separate.

| Export | Contract |
|---|---|
| `utf8_init() -> Int` | Begin a fresh validation with state 0. |
| `utf8_step(s:Int,b:Int) -> Int` | Advance the state by one unsigned byte (0..255). |
| `utf8_finish(s:Int) -> Bool` | True only at a complete character boundary with no prior rejection. |

Use the returned state from the previous step, starting with `utf8_init`.
State is a scalar token, not a general-purpose decoder or proof certificate.
State -1 is a sticky rejection. Invalid state integers and byte integers
outside 0..255 become -1. Positive states are incomplete sequences and
finish false. The validator rejects invalid lead/continuation bytes,
non-shortest encodings, surrogate encodings, values beyond U+10FFFF and
incomplete sequences. Starting from an arbitrary in-range state is not
evidence of having validated earlier bytes.

```runelle
program input Bytes
import utf8.utf8_init
import utf8.utf8_step
import utf8.utf8_finish
fn feed(s:Int,i:Int)->Int { return utf8_step(s,byte(input(),i)) }
return utf8_finish(repeat(length(input()),utf8_init(),feed))
```

Run with an explicitly supplied file:

```sh
node cli.js run-modules stdlib/examples/utf8.runelle --input INPUT_FILE stdlib/utf8.runelle
node --test stdlib/utf8.test.js stdlib/utf8-package.test.js
```

The host reads only the explicitly supplied file; the module cannot read
files, network, clock, host callbacks or the entry's Bytes directly. The
entry retains the existing 256-byte snapshot cap, and every expression
consumes the same shared 10,000-unit interpreter fuel. Representative
full-size ASCII and multibyte inputs are covered by tests; no unbounded
streaming or general throughput promise. A larger document must use a
separately qualified host streaming loop and must carry state across
chunk boundaries (neither supplied here nor used by Mana).

The test suite compares against Node's independent fatal UTF-8 decoder
on all one-byte inputs, a second-byte boundary matrix, seeded Unicode
and arbitrary/mutated byte sequences, malformed states, and bounded
full-size inputs. A separate package test uses the existing offline
lockfile to pin the named `utf8` stdlib module and rejects changed bytes;
no registry, download or permission expansion.

Native and Wasm scalar code generation, proof and replay still reject
module programs on the current main branch. This is a real interpreter
library, not a compiled library or a production application migration.
