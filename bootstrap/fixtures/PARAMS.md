# Experimental Int calls

Use bootstrap/fixtures/params.json with the existing Invoke-Cases schema.
Both stages met these expectations in typed-replay.txt. The first case matches 8297010
overlap/native/typed.runelle. The swapped and nested cases wrap the
pure/system expressions in main and expect signed process status instead
of printed text. The arity, duplicate, scope and type rejects use the same
adaptation. Keep the original overlap matrix independent. Direct returns are covered in roots.json. Distinct Bool checking remains outside this profile.

Each art has zero to four name:Int formals. Bare names resolve only in
that art. Calls use the existing builtin and declared-art namespace.
Self calls work through registration before body parsing. Forward calls
remain unsupported. Arity errors use the existing compile error contract
(exit 2, empty blob). main takes no arguments.

Cells 80 through 83 store current formal count, search index, reverse
one-based slot and resolved callee arity. Cells 84 through 87 hold names.
Cells 2500 through 3523 parallel the address table. Nested argument parsing
saves the target and remaining count on the bounded compiler stack.

Each actual pushes RAX left to right. Nonempty callees save RBP and set
it to RSP. Load EAX from [RBP + 8 + 8 * slot], last argument at +16.
Restore RBP and ret with 8 * arity bytes of cleanup. Zero-argument arts
retain plain ret. R15 and runtime service conventions are unchanged.
