# Private standalone Darwin record leaves

Base #274. The Mac bootstrap packages scalar blobs on Intel and assembly on
Apple silicon. Neither bootstrap entry implements the owned PairInput3
frame and disjoint destination. This experiment keeps those paths separate.

| Operation | Existing evidence | Darwin proof scope |
|---|---|---|
| Eager indexed map then checked sum | #272 Linux and Windows x64 | x86_64 and arm64 |
| Stable filter then checked sum | #274 Linux and Windows x64 | x86_64 and arm64 |
| Weighted record fold | PairInput3 Linux and Windows x64 | pending |
| Short-circuit all | PairInput3 Linux and Windows x64 | pending |
| Short-circuit any | Linux PairAny1 closed collections | no runtime transport claim |

The new test uses exactly the two checked profiles and their nominal
renames, with the earlier BigInt oracles moved unchanged to a shared file.
The private C test caller owns separate guarded input and scratch arrays.
Only fixed synthetic data from the test corpus reaches it. Admission
requires all descriptor bytes, version, capacity, count, exact length,
canonical flags and zero tail. Row i spans offsets 12+8i through 19+8i.
Scratch slot j spans 8+8j through 15+8j, with j <= i < n <= 8. Retain
the original row on true, or publish a zero-extended checked score for
map. Finish the transform before visiting the seed or performing any sum.
Fault records have no scalar value and retain only completed private slots.
See FORM_PAIR_MAP8.md and FORM_PAIR_FILTER8.md for visit counts.

Darwin Intel passes budget, owned frame and scratch in RDI, RSI and RDX.
A register adapter uses only volatile registers. The leaf selects equivalent
Apple assembler register directions at checked instruction boundaries in a
copy of the validated x64 code. Apple silicon uses x0 through x10 only.
It checks the bound and exact length again before scanning sign bytes.
Its 32-bit adds test signed overflow before any publication. Both targets
return a packed 64-bit word with scalar, spent and tag at bits 0, 32 and 48.
Only low 32 fuel bits count. No stack accesses, external calls, relocations
or dynamic callbacks in the leaf. Host admission remains mandatory.

Apple clang wraps directly emitted instructions and separately assembles
a symbolic reference. Require identical complete thin Mach-O objects,
the arm64 prelink gate where applicable, a unique _runpair definition,
and exact text before linking. Check the signed executable and its mapped
leaf bytes before running the trusted probe. This is a compiler regression
test with trusted local Apple tools, not an arbitrary executable validator.

On a native Mac from the repository root run

    node cli.js check compiler/experimental/variable-map.runelle
    node cli.js check compiler/experimental/variable-filter.runelle
    cd compiler/experimental
    node --test --test-name-pattern='Darwin pair|PairFilter8|PairMap8|PairInput Linux objects|PairInput2 indexed map|PairInput3 Win64 all fuel' form-darwin-pair.test.js form-win64-pair.test.js form-record-objects.test.js

Require both native object tests and record counts on each architecture.
Other hosts exercise only pins and refusal in the Darwin file. No default
compiler or command-line native support is added.
