# Runelle scalar emitter bridge

Run the fixed, test-only experiment from a trusted checkout with Node 24.

    node compiler/experimental/bridge/bridge.test.js

Two Runelle programs in the trusted bootstrap profile translate a closed
program. `parse.runelle` scans source and serializes typed Int expressions.
`root.runelle` consumes that exact buffer and emits a complete Linux x64
ELF64 relocatable object, including the private root and SysV entry.
The JS host compares each prefix byte with an independent serialization
from the checked scalar frontend. The direct JS object writer serves as a byte-for-byte oracle. The native checks below require local build tools. No Rust is needed. The ordinary CLI and compiler defaults are unchanged.

## Private source subset

The parser accepts up to 8192 ASCII bytes containing `program` or `system`,
up to 16 Int definitions with zero or two Int parameters, then `return` and one expression. Tokens use space, tab, CR or LF
as whitespace. The minus sign can touch `return` or be separated from its
decimal digits. Leading zeroes are valid. Literals accumulate as negative
Int32 values with a precheck before each multiply and subtract, so the most
negative value fits. Out-of-range literals fail during parsing. Operations
remain in the tree, including those that will overflow at run time.

Each of `add`, `sub` and `mul` takes two comma-separated arguments in
parentheses. Nesting specifies precedence and associativity. For example,
`sub(sub(10,4),1)` gives 5 and `sub(10,sub(4,1))` gives 7. The reference
grammar rejects infix operators and bare grouping parentheses.

`if lt(x,y) { x } else { y }` compares signed Int values. A guard must be
`lt` or `eq` with two Int expressions. Both arms must be Int expressions.
The guard alone has type Bool. Both arms are checked even when unreachable.
For example, an unchosen overflowing addition is safe, while an unknown
function, out-of-range literal or unsupported operation in either arm rejects
the whole program. Only the chosen arm consumes runtime fuel.

For example, `system art base()->Int{return 21} return add(base(),base())`
returns 42. The standard spelling is `program fn base()->Int{return 21} return base()`.
Names contain one to six lowercase ASCII letters. Each letter maps to
1 through 26 in base 32, so keys are unique and fit in 30 bits. The reserved
keys correspond to add, sub, mul, div, eq, lt, not, true, false, if, else
and repeat. Parser cells 10 through 16 hold spelling, key and lookup state.
Cells 300 through 315 store declarations in order. Only completed bodies
are visible. Duplicates, unknown names, forward references, recursion,
wrong arity, contracts, non-Int types and effectful constructs fail closed.
Unused bodies are checked but consume no execution fuel.

`program fn diff(x:Int,y:Int)->Int{return sub(x,y)} return diff(9,4)`
returns 5. A bare name resolves to one of two distinct parameters of the
current body. A call resolves to an earlier function even if a parameter
has the same name. Cells 18 and 19 hold the local keys and are cleared
after each body. Cells 320 through 335 hold declaration arities and cell
17 holds the arity before descending into arguments. Unary declarations
remain outside the subset, preserving the earlier rejection corpus.

The scanner holds one byte of lookahead. Parser cells 0 through 2 track
the byte, input count and expected character. Cells 3 through 6 hold the
prefix count, pending byte, sign and accumulator. Cells 7 through 9 hold
depth, node count and the output cursor. Output starts at cell 32 and
is written only after EOF and all bounds checks. The two programs run
with separate fresh cells. Rejection uses status 2 and empty output.
The comparison checks acceptance and exact successful bytes within this
subset. It does not reproduce the frontend's diagnostic codes or locations.

## Binding budgets and private input modes

Ordinary input rejects every binding. Three private transport modes exist
only for the fixed tests. The first byte selects the mode before source
parsing and is excluded from the source byte count. No mode adds a
language keyword or changes the public frontend.

The native bootstrap's optional limit charges only taken loop iterations.
See `bootstrap/README.md` under Optional loop iteration budget and the
single tick site in `bootstrap/compiler.runelle` in body. Straight-line
bindings have no iteration cost. The separate 512-active-call guard is
unreachable for these acyclic fixtures. In contrast, `compiler/scalar.md`
and `runelle/pure.js` charge one visit per expression before its children.
The scalar interpreter rejects bind, so it supplies no bind fuel contract.

Version 4 counts original expressions in initializer and return trees.
The historical replay includes synthetic work.

| Fixture | Version 4 direct slots | Private helper replay |
| --- | --- | --- |
| 20 then add(x,2), returning add(x,y) | 42 at visit 8 | 42 at visit 12 |
| boundExact | 0 at visit 9996 | 0 at visit 10000 |
| boundOver | 0 at visit 9997 | Limit at 10000 fuel, 0 with 10001 |
| hiddenOverflow | Overflow at visit 9998 | Limit with 10000 or 10001, Overflow with 10002 |

These observed cost differences rule out treating the helper replay as
a source-preserving lowering. Never compensate by globally adding four
units. Skipped calls, repeated calls and early faults have different costs.

### Scope inspection only, transport byte 2

In this mode the Runelle parser records zero through eight immutable
bindings in each nullary or two-Int art. Eight is a test cap within the
bootstrap's 16 live slots. This path keeps the existing 16 declarations,
63 total expression nodes, 16 levels and 248 buffered bytes including
two header bytes and per-art counts. Only straight-line direct-return
system units are included. A name becomes visible after its initializer.
A local cannot shadow a parameter or another live local. Calls retain
their own namespace. A new art starts with zero locals and the root
has none. Cells 340 through 347 store the keys, cell 29 holds the mode,
30 the lookup cursor and 31 the live count.

The record starts with byte 128, declaration count and all arities. Each
art has a local count, ordered initializer trees and return tree. A final
tree holds the root. Tag 9 reads an earlier local by zero-based index.
Every record must fail ELF emission with status 2 and empty output.

`scope.js` independently tokenizes fixed sources and checks the records.
It also constructs the expected bootstrap x64 bytes for these sources,
including signed RBP offsets, cleanup, call guards and overflow traps.
Hosted stage three must match with and without a zero loop limit. Only
the initialization of the loop register differs. Both native Linux
replays compare stage two and three output to the same reference.
These raw comparison files are never linked or executed. Runtime outcomes
for scope inspection come from the bounded source model. Version 4 has a distinct executable path.

### Experimental direct local slots, transport byte 3 and wire version 4

A separate request parses the system subset from mode 2 plus standalone nullary calls, statement branches and one optional repeat.
The parser emits a fresh version 4 record with the same scope layout.
The emitter still rejects every inspection record. The private contract
for this version starts each execution with 10000 shared visits. Charge
one on entry to each expression, including each literal, parameter, local
read and call, before visiting children. At zero, the next visit faults
Limit. Evaluate operands and arguments left to right. Inside each called
art evaluate every initializer exactly once in declaration order before
the result, even when unused. Storing the result costs no extra visits.
Checked arithmetic faults immediately after its operands. No call, slot
or discarded expression refunds fuel. The first fault ends execution.
There is no public scalar bind contract.

Each frame starts with push rbp and mov rbp,rsp. Each successful
initializer pushes rax and only then increments the live slot count.
A local load uses the low 32 bits at rbp minus 8 times the one-based slot
number, a signed displacement from −8 through −64. No offset is accepted
from the input. A reference must be strictly below the live count.
Cells 2160 through 2162 hold the version flag, declared count and live
count. The latter resets on frame completion. The root has zero locals.
Frames with slots use leave and ret, preserving eax. Frames without slots
retain pop rbp and ret. The shared fault path restores rsp from r12.
At most 17 frames are active. Each has two words for frame and return,
at most eight locals and conservatively 32 pending expression words for
depth 16. This bounds private stack use by 5712 bytes plus the wrapper.

With L initializers, B binary nodes, N expression nodes and F frames,
N = 2B + F + L. A local read costs 12 instruction bytes. Allowing 21
per leaf, 23 per binary node, six per frame and one push per initializer
gives 22N + 5F ≤ 1471 bytes. The input cap is 248 plus the declaration
count. The repeat-specific static limit is described below.

The source oracle in `scope.js` evaluates the parsed trees. A second model
runs events reconstructed from checked machine instructions. The tests
compare tight budgets, including overflow on visit 10000 and Limit when
the last operand requires visit 10001. On Linux, `locals.js` generates
GNU assembly independently from the source trees. The existing ELF layout
with the assembled text must match the entire object. The harness checks
symbol bounds and linked bytes before execution. The 33 inspection files
and their bootstrap comparison blobs never enter this execution path.

### Discarded calls in version 4

The bootstrap statement grammar (bootstrap/README.md and the stmt and
body arts in bootstrap/compiler.runelle) permits standalone expressions.
Only calls of earlier pure nullary arts are added here. For example,

    system art ping()->Int{return 7}
    art calc()->Int{ping() bind x=20 ping() return add(x,22)}
    return calc()

An art may mix up to eight bindings and calls total before return.
Each standalone call runs once in source order on each invocation,
including inside a repeat step. Its ordinary call and body visits apply.
An unchosen arm or zero iterations cannot invoke it. Overflow on the
10000th visit wins, but one more visit before the last operand gives
Limit. No extra charge applies for discarding a value.

The parser uses an ordinary initializer containing a tag 4 call, with
zero as its inaccessible name key. All source names have positive keys.
The slot is live for stack layout but unavailable to source lookup.
The wire carries no names, so only the independent source comparison
establishes this property. No external records are executed. The raw
bootstrap comparison for non-loop sources models that compiler's different
choice to overwrite eax and allocate slots only for named bindings.
Ordinary input and historical replay and inspection modes stay gated.

### Statement branches in version 4

The bootstrap compiler's body art accepts empty blocks and resumes
after either arm. The private subset now accepts this common parser
guard pattern, here with a checked arithmetic fault in place of abort.

    system art bad()->Int{return add(2147483647,1)}
    art calc()->Int{if eq(1,1) {}else{bad()} return 42}
    return calc()

Only signed lt and eq comparisons qualify. At either depth a block
can contain zero through three earlier pure nullary calls. An outer
arm may instead contain one complete inner guard. Both arms are checked.
The comparison can read parameters and preceding locals. Neither arm
introduces names. Branch-local declarations, deeper nesting, mixed
calls and guards, early returns and effects are rejected. Only the outer
guard occupies an anonymous slot. Expression if remains unavailable here.

The parser's decl art contains this exact choice.

    if eq(ch(),98){binds()}else{ scan() result() expr() }

Fixed tests supply pure Int stand-ins for those five arts. The selected
calls run from left to right. The next call overwrites the previous
result in eax without pushing a local. A fault at any position skips
all later calls and the continuation. Separate fixtures reach a middle
call overflow at visit 10000 and exhaust fuel just before it at 10001.

Spend one visit on the comparison and evaluate both operands once in
order. Spend the normal call and body visits only in the selected arm.
Blocks and the join have no expression charge. Both paths converge on
one push before the next statement or return. Any fault jumps past this
continuation to the shared exit. Fixed cases put completion and overflow
on visit 10000 and force Limit with one extra visit.

Tags 11 and 12 encode lt and eq at the top of an initializer or
immediately after arm marker 254. Two operand trees precede two arms.
An arm is 255 for empty, 254 followed by a complete inner guard, or
one to three function indices. The low four bits identify an earlier
nullary art. Bit 4 means another call follows. The last index must be
unmarked. Two bounded extensions are possible. The parser updates
the previous buffered index using the resolved id in cell 14. The
emitter subtracts 16 for each marked call and checks the resulting
index and arity before invoking it. Sentinels inside a sequence fail
the index check. Existing encodings stay unchanged.

 Parser cells 351 and 352 count remaining arms separately.
Emitter cell 2163 requires exactly a depth-two guard after 254 and clears
before its operands. The parser's bounded internal recursion does not
enable recursive calls in the compiled subset.

Inner and outer jumps use separate depth-indexed patch locations.
An empty block emits a nop to preserve positive displacements. Only
a selected inner comparison spends visits. It reads the enclosing
frame and rejoins without pushing a slot. One outer push precedes the
shared continuation. The tests check both edges against the decoded
instruction boundaries, independent assembly and linked bytes. They
include an outer jump over 255 bytes and mutations at every byte of
that fixture. The raw bootstrap comparison writes all four displacement
bytes, including for branches too large for a single byte.

Each guard costs 34 bytes for comparison and jumps excluding operands.
Allow 21 bytes for the first call per arm and account for inner guards separately
with the same bound. Each guard reserves one binary node and three extra
static units, covering 76 bytes within 23 + 3 × 22. The outer reservation
for a nested arm stays unused. Each additional call costs 21 bytes
and reserves one more 22-byte unit. Static reservations spend no fuel.
Six guards with three calls in both arms plus three return expressions
fill all 63 units. An extra statement fails both source and wire checks.

### One bounded repeat in version 4

Only transport byte 3 accepts the existing pure expression
`repeat(count,seed,step)`. For example, the following returns 42.

    system art step(x:Int,i:Int)->Int{return add(x,i)}
    return repeat(4,36,step)

The step must name a completed two-Int art returning Int. There is at
most one syntactic repeat per unit, including unused declarations.
This rules out nested repeats through helpers as well as direct nesting.
The parser tracks the site in cell 15. Emitter cell 2160 has bit zero
set for version 4 and bit one set after the repeat tag. Tag 10 contains
the count tree, seed tree and one zero-based step index byte, in order.
The step name is a reference and costs no expression visit.

Spend one visit on repeat, then evaluate count and seed left to right.
Only then check that the count is in 0 through 10000. A seed fault
therefore precedes an out-of-range count fault. For zero iterations the
result is the seed and no step runs. Each iteration evaluates the step
body with fresh locals, the current accumulator and a zero-based index.
Only visited expressions consume the shared budget. There is no charge
for a synthetic call, loop comparison or counter update. With an identity
step and literal arguments, 9997 iterations consume exactly 10000 visits.
The next visit would fault Limit. Other fixtures distinguish overflow
on visit 10000 from overflow prevented by exhaustion on visit 10001.

After the two operands are pushed, an unsigned comparison against 10000
rejects both negative and too-large counts. Pushing the initial zero
index leaves index, accumulator and count at rsp, rsp+8 and rsp+16.
The first two are already in the private calling convention. The step
returns in eax. The loop updates only its own accumulator and index.
On exit three pops preserve the result in eax and restore the stack.
The existing fault path restores the stack even on a step fault.
No source-level mutation or new service is available.

The fixed little-endian words in `root.runelle` encode the same sequence
as `compiler/x64.js`. The exit displacement is +17 and the back edge is
−30. The call and Limit displacements depend on the checked frame starts
and current position. The independent decoder checks each target. The
repeat node costs 60 bytes including fuel and both operand pushes, 37
more than the binary-call allowance. Reserving two static nodes reduces
the limit to 61 expressions for units containing repeat. This bounds
private code by 22 × 61 + 5 × 17 + 37 = 1464 bytes. Static reservations
never affect runtime fuel.

The 23 cases without bindings also compare the public scalar interpreter
and direct JS ELF object. The six cases with bindings use the private
source model. All 29 require matching GNU assembly, ELF and linked bytes.
Repeat is outside the raw bootstrap grammar. The native parser and emitter
are built with the bootstrap compiler, which never receives a repeat
fixture as a compiler source. Inspection and legacy helper modes reject it.

### Historical two-binding replay only, transport byte 1

The final nullary art of a direct-return system may contain exactly two
bootstrap bindings followed by return, as in

    system
    art calc()->Int {
      bind x = 20
      bind y = add(x,2)
      return add(x,y)
    }
    return calc()

This is the syntax in `bootstrap/README.md` under Immutable Int locals.
The bootstrap compiler in `bootstrap/compiler.runelle` implements it in
`stmt`, `local`, `value` and `leave`. The old JS seed handles the compiler
sources, which do not themselves use bind. The ordinary scalar frontend
in `runelle/pure.js` still requires return immediately after the opening
brace. Each new positive fixture checks rejection at that public gate.

The bridge installs a name only after its initializer and clears both names
at the closing brace. The second initializer can read the first binding.
Duplicate names, self and forward reads, and reads after scope exit fail.
An earlier art and a bare local can share a name. Calls still resolve only
to completed arts. The narrow path excludes parameters on the binding art,
additional declarations after it, classic fn syntax, expression if, main,
bootstrap service and bitwise operation declarations, and statement keywords
while and return as identifiers. Both initializers run once per invocation,
in order, even if the final expression ignores their values.

The Runelle parser emits three frames in dependency order. For the example
their scalar comparison definitions are

    art finish(x:Int,y:Int)->Int{return add(x,y)}
    art step(x:Int,pad:Int)->Int{return finish(x,add(x,2))}
    art calc()->Int{return step(20,0)}

Only calc enters the source name table. The first two frames have anonymous
indices, and the unused padding argument cannot be named by the source.
Both calls reuse the verified two-argument convention. Parser cell 20 saves
the pending key, 21 through 26 hold byte ranges and copy cursors, and 27
and 28 track binding and incompatible syntax. Cells 400 through 647 stage
the initializer trees while the return tree is emitted first. At most 13
preceding arts fit. Both initializer roots start at depth two. The extra
two calls, forwarding read and zero literal count toward the 63 nodes and
cost four shared scalar fuel visits per completed binding pair. The example
needs exactly 12 visits including the root call.

For each fixed positive source, the hosted stage-three bootstrap compiler
independently checks the original syntax. The raw output is comparison data.
The JS tests construct the helper program separately from the fixture
expressions. The stable interpreter, checked IR, direct ELF writer and GNU
assembler use that helper program. Both native replays receive the
framed binding source. Their exact prefix and object bytes must match the scalar
reference before linking. The bootstrap compiler uses its own local stack
slots and execution budget. Only the lowered scalar path is tested against
the 10000-visit boundary here. No new wire tag or machine instruction is
needed.

## Wire format and bounds

Version byte 1 precedes exactly one tree. Tag 0 takes four little-endian
signed Int32 bytes. Tags 1 (add), 2 (subtract) and 3 (multiply) each take
two trees, left then right. Every four-byte
payload is valid, including zero and INT_MIN. EOF is the separate read
result -1. Unknown versions or tags, incomplete data, trailing input, depth
above 16 (root at 1), or more than 63 nodes abort with status 2 before
any write. Without conditionals at most 32 leaves and 31 binary operations fit, so the input occupies
at most 192 bytes plus one EOF check.

Version 2 starts with a declaration count byte (1 to 16), one prefix tree
per declaration and the final return tree. Tag 4 takes a zero-based byte
index strictly below the current frame index. Both versions share the
63-node aggregate bound and depth 16 per tree. Without conditionals and with 17 trees the maximum
is 40 leaves and 23 binary nodes, or 225 bytes including the header.
Call leaves are shorter than literals. The declaration-free version stays
byte-identical and cannot refer to any function.

Version 3 adds one arity byte per declaration after the count, each 0 or
2 with at least one 2. Tag 4 now includes the indicated number of argument
trees after its index. Tag 5 takes a slot byte less than the current
arity. The final frame always has arity zero. The same depth and total node
limits apply.

Versions 1 through 3 support tag 6, followed by a comparison, then two Int trees.
Tag 7 (signed less than) or 8 (integer equality) is legal only at that
comparison position and takes two Int trees. Both the conditional and
comparison count separately for depth, nodes and fuel.

For N nodes, F frames including the final return, B binary nodes and T
conditionals, N = F + 2B + 3T. Each conditional requires its own comparison,
so B ≥ T. The number of leaves is (N + F + T)/2. With five bytes per leaf
and one per internal node, the first two versions use at most 3N + 2F + 2T
bytes plus their header, at most 216 and 243 respectively. Version 3
allows two bytes per binary call, but each comparison still takes one.
Including arities the maximum is 1 + 3.5N + 2.5F − 0.5T ≤ 264 bytes.
The parser buffers up to 248 bytes and inserts the arities on output.

Cells 28 through 30 in the emitter track the arity table flag, the table cursor and
whether any pair was seen. Arity cells 2120 through 2136 include the root.

Cells 0 and 1 hold the input count and last byte. Cells 2 through 5 hold
the output count, pending byte, target and displacement. Cells 6 through 8
hold depth, node count and the final write cursor. Cells 9 through 24
save operator tags or callee indices by depth while both children emit. A zero-initialized cell
array buffers the object at cell 32 and private code at 581. A frame costs
six bytes, a literal 14, a nullary call 21, addition and subtraction 21 each, and
multiplication 22. Version 1 still fits 1136 bytes. Version 2 reserves
17 × 6 + 63 × 22 = 1488 bytes. Version 3 uses the same storage.
A slot load costs 15 bytes and a binary call costs 23 plus its children.
A comparison costs 21 bytes and an if costs 22. The upper bound is
23B + 22T + 21(N − B − T) + 6F = 22N + 5F − 2T ≤ 1471 bytes. Counts and the final frame offset use
cells 25 through 27. Frame starts occupy cells 2100 through 2116, above
the buffer ending at cell 2068.

## Code contract

The first frame starts at .text+69. The wrapper calls the last frame using
a signed rel32 displacement of 48 plus the final frame offset. Each call
targets the exact start of an earlier frame. The private convention returns
eax. Arguments evaluate strictly left to right even for unused slots.
Each result is pushed as eight bytes. The callee reads the low signed
32 bits at rbp+24 for slot zero and rbp+16 for slot one. The caller
discards 16 bytes after return or zero for a nullary call. Calls
share r11d, including deeply reused callees. Across all frames each
node decrements r11d before evaluating children and branches on sign to
Limit at +48. Each binary operation pushes both results in source order,
pops right into rcx and left into rax, then uses add, sub or signed imul
with destination eax and source ecx. Overflow branches to +28. Both fault targets precede every site. The emitter therefore resolves
each reference immediately, without accepting labels or offsets from input.
After a two-byte fault branch opcode, the signed displacement equals the target
minus (69 + current body position + 4). The bounded buffer keeps this
subtraction inside Int32. The test pins the wrapper bytes and independently
checks all instruction boundaries, targets, immediates and the exact end.

A comparison evaluates left then right and uses cmp, setl or sete and
movzx. The emitter reserves a zero rel32 for the conditional jump after
test eax,eax. Once the first arm and its jump are emitted, the emitter
patches the first displacement to the start of the second arm. It then
reuses the same depth slot for the jump to the join. Cells 2141 through
2156 hold patch offsets and cell 31 holds the current site. The 1488-byte
bound keeps both positive offsets within two bytes. The decoder checks
all four bytes against the independently decoded arm boundaries and
models only the selected path.

## Fixed object layout

The packager shares the emitter's private cells. It never reads an object,
wrapper, machine-code body or relocation from input. After the complete
prefix stream and EOF check, the emitter fills the reserved space before the
root and writes the entire buffer in order. Invalid trees produce no output.

| File offset | Contents |
| --- | --- |
| 0 | 64-byte little-endian ET_REL header for EM_X86_64 |
| 64 | Five section headers for null, .text, .symtab, .strtab and empty non-executable .note.GNU-stack |
| 384 | Null symbol and global function execute |
| 432 | Shared section and symbol names, then one byte of padding |
| 480 | 69-byte SysV entry with the fixed fault and recovery labels |
| 549 | Private frames, ending at or before byte 2037 exclusive |

Cells 9 through 11 hold the metadata cursor, value and halfword scratch.
Fixed metadata bytes, including string table characters, are written
directly at cell 32 plus their file offset. Unwritten bytes are zero in each fresh cell array. Every nonzero numeric
field fits in the low two bytes. Both the .text size and the execute
symbol size equal 69 plus the combined frame lengths. Every branch resolves within
.text, so the object needs no relocations.

## Hosted evidence

The harness runs the existing `bootstrap/seed.js` on three fixed repository
sources. `hosted.js` recognizes only the nullary compiler instruction
templates, validates branch destinations and interprets them with bounded
arrays. The five services are in-memory read, write, get, put and abort.
Each invocation allows at most 30 million template steps, 512 calls,
4096 saved values, 65536 cells and 65536 bytes each of input and output.
Unsupported templates and host budget exhaustion fail the test.

The seed-built compiler translates `bootstrap/compiler.runelle` into
stage two. Interpreting stage two on the same source must reproduce its
raw bytes as stage three. All three compiler stages must agree on the
parser and emitter blobs. Directly seeded and compiler-built programs must
agree on output and rejection. This checks a hosted fixed point for the
existing bootstrap compiler. It does not verify a native bootstrap or
establish that the scalar compiler can compile itself.

For versions 1 through 3 both hosted builds must match the direct ELF object
byte for byte. Only after structural validation
does a JS event model compare results with the stable pure interpreter.
The shared-call fixture doubles a previous call at each level. Calling
level i visits 4 × 2^i − 2 nodes. Levels 11, 8, 7, 6, 2, 0 and 0 joined
by six additions spend exactly 10000 visits. Wrapping one leaf in a
further call spends 10001 and faults with Limit. Reversing overflow and
fuel-exhausting operands checks which fault wins on real native code. Corrupted bodies are decoder negatives only.
The hosted test executes no generated function natively. Pinned digests
check the original ten roots, all 29 pre-parser roots, and all 39 roots
and complete reference objects recorded before the packager change.

### Private reader comparison

Run `node compiler/experimental/bridge/bridge.test.js` from the repository
root. The Runelle helper probes are hosted only on all platforms. The existing
native corpus and its input manifest are unchanged. The starting sources
and contracts below are from commit
`eda734eff25a7ef107e3e7a2daa579e307139231`.

* `bootstrap/runtime/runtime.asm` (readByte, getCell and putCell) and
  `bootstrap/darwin/runtime.c` (runelle_read, runelle_get and runelle_put)
  define a one-byte read returning unsigned 0 through 255 or signed −1 at
  EOF. Windows maps a zero-byte read, broken pipe and handle EOF to −1.
  The C runtime retries EINTR and returns −1 for zero bytes. Other read
  errors exit 3. A read has no built-in source length or fuel limit.
* Native processes start with 1048576 zeroed Int32 cells. Unsigned indices
  outside 0 through 1048575, including negative Int32 values, exit 2.
  A successful put returns zero. The hosted decoder uses only 65536
  private cells and raises on invalid access. The probes use fixed cells
  0, 1, 2 and 29. The new model has no general cell interface.
* `parse.runelle` ch and bump store each read in cell 0 before inspecting
  cell 1. EOF leaves the count unchanged. Data after 8192 counted bytes
  calls bad and exits 2. The initial main logic treats only a first byte
  of 1, 2 or 3 as a mode and resets the count before reading again.
  The parser therefore attempts another read at the limit. A failed read
  there wins over the size check. A returned excess byte wins over any
  subsequent error.
* `root.runelle` byte checks cell 0 against 264 before incrementing and
  reading into cell 1. An attempted 265th byte rejects before any read.
  EOF during a required byte rejects. Main performs a separate raw EOF
  check after validation. A trailing byte rejects, and a failed final
  read exits 3. The probes isolate framing from grammar and ELF checks.
* `bootstrap/README.md` and `bootstrap/compiler.runelle` body and tick
  define an optional shared limit on taken while iterations. The condition
  runs before the budget check, which precedes the body. Exhaustion exits
  6. The guards on active calls allow 512 and exit 5 on the next call.
  Neither component requests an iteration limit. The hosted instruction
  ceiling is a test safeguard. No version 4 service visit rule exists.

`reader-check.js` copies a fixed snapshot and keeps a private cursor per
invocation. Fixtures allow space for one excess byte, up to 8194 bytes
including a mode or 265 bytes for the packager. The independent model
compares known outcomes with hosted probes using the pinned helper bodies.
Both pinned bootstrap builds must emit identical probe templates before
decoding. The four test-only observation bytes encode mode, length low,
length high and last data byte (zero when empty). Only successful probes
emit observations. The runtime itself does not roll back writes on failure.
The signed raw-read result is observed directly inside the interpreter.
Terminal I/O faults are simulated only in the model. No OS error path is
exercised. Those helper blobs never enter a packager, linker or native execution list.

### Invocation-local reader state

The test-only model in `reader-state.js` projects the bootstrap read,
get and put services (table offsets 0, 16 and 24) onto fixed slots.
There is no general access to the service table or arbitrary cells.
Every invocation starts with its own copied bytes, zero cursor, zero
attempt count, zeroed Int32 slots and no terminal status.

| Profile | Cell 0 | Cell 1 | Cell 29 |
|---|---|---|---|
| Parser | lookahead −1 through 255 | count 0 through 8192 | mode 0 through 3 |
| Packager | count 0 through 264 | last required byte −1 through 255 | unavailable |

Only the parser maps physical cell 29 to private slot 2. Writes check
the profile, index and integer range before Int32 conversion. Increment
follows a strict bound check, so signed overflow cannot occur in these
helpers. Invalid descriptors and unsupported operations fail the test
without a runtime status. The private test operations below are labels
for existing helper sequences. They add no syntax or executable IR.

* Parser start executes the initial bump and optional marker reset from
  main once. Bump stores the read result before checking the count. On
  I/O failure no new lookahead is stored. An excess data byte replaces
  lookahead, then rejects without incrementing. EOF stores −1. End tests
  the cached lookahead. The harness bounds total attempts at 8195,
  including a marker and two EOF observations.
* Packager byte increments before a required read. A failed read leaves
  the prior byte intact. Premature EOF stores −1 and then rejects.
  The count guard rejects a 265th byte before a read or state change.
  End instead makes a raw trailing read without updating either slot.
* Only data advances the cursor. Completion or the first failure closes
  the frame. No more operations are permitted. A fresh invocation is
  the only reset. The parser mode reset affects its count alone.

The two pinned compiler builds agree on the trace probes. They record
mode, count low and high, an EOF flag and the low byte of lookahead.
The parser records after startup and each subsequent successful bump.
The packager records its initial state and each successful byte. Across
27 fixtures all 75091 observations and terminal statuses match the
model. The traces include successful steps preceding an abort and are
private diagnostics. The earlier framing probes still require empty
output on rejection. No trace data reaches the native gate.

The tests also cover 18 invalid slot descriptors, 11 invalid operation
sequences, five invalid frame requests, mutation of source buffers and
returned views, interleaving and reset. State after an abort is checked
against source order in the model only, including six short fault cases
and four full-limit cases. A terminated hosted program cannot expose
those final cells. Simulated I/O failure never uses an OS handle.

### Compiler snapshot v1

`compiler-snapshot.js` is a private test model for the reader profiles
at commit `8a32fc3520819375c0789413e41aabe1945201fb`. Only fixed synthetic
buffers enter this check. It has no connection to the 256-byte PCM ABI.
No source bytes are interpreted as instructions or compiled by this model.

| Offset | Width | Required value |
|---|---:|---|
| 0 | 4 | ASCII RNSB |
| 4 | 1 | Version 1 |
| 5 | 1 | Parser 1 or packager 2, as selected by the harness |
| 6 | 1 | Terminal EOF 0 or simulated read failure 3 |
| 7 | 1 | Zero |
| 8 | 2 | Exact unsigned little-endian byte count N |
| 10 | 2 | Zero |
| 12 | N | Original bytes, including any parser mode byte |
| 12 + N | remainder | All zero through the end of the fixed frame |

The parser frame is exactly 8208 bytes. With no mode N may reach 8193.
If the first byte is 1, 2 or 3, N may reach 8194. One byte beyond the
8192-byte source limit must remain observable. The packager frame is
exactly 288 bytes and N may reach 265. Its byte 265 is available only
to a trailing read after 264 required bytes. A required byte at that
position fails the helper's count guard first. Inputs beyond the capture
bounds fail at construction. Nothing is truncated or padded into the
logical input. No strings, byte arrays with coercible values or decoded
text are accepted. Zero and 255 are data. EOF is the signed result −1.

The host makes a fresh zero-filled frame and copies only the selected
Buffer bytes. The validator requires exact backing extent and offset
zero for the wire, with storage distinct from the source. Shared,
resizable and detached buffers are rejected. It copies into a fresh
private byte array before decoding. It checks header bytes, independently
recomputes the length bound, compares N, payload and terminal kind to
the known fixture and verifies every padding byte. Matching the source
matters because padding alone cannot distinguish trailing zeros from
a longer input. This is a consistency check for trusted fixtures, with
no authentication claim. Neither the wire nor the original buffer can
change an opened reader. No mutable view of its private data escapes.

Each open resets the cursor and attempts. Only a read at N sees the
terminal condition. The model checks up to 8195 parser attempts or
265 packager attempts, including repeated EOF or the trailing check.
These are harness bounds. There is no new runtime fuel rule. The snapshot
observer independently constructs the five-byte diagnostic records and
final status, cursor, attempts, count, mode and lookahead. They must
match the reader-state model. Returning steps for ordinary EOF fixtures
also match pinned hosted helpers. Faults at simulated I/O boundaries and
state after termination are compared between models here. The separate
Linux probe below checks the final state against native assembly.

The original 75091 observations, 27 framing fixtures and eight simulated
failure cases still run. An additional 36 cases cover limit minus one,
limit and limit plus one for both terminal kinds, all four parser mode
choices and packager requests for 264 or 265 required bytes. Another
70 controls reject malformed frames or storage. Tests also check all
256 byte values in interleaved readers, source and wire mutation after
open, repeated EOF and an empty invocation after a populated frame.

### Private native snapshot probe on Linux x64

Run `timeout 660 node compiler/experimental/linux-x64.test.js --bridge`
from the checkout root. This also runs the original 249 scalar executions
and two fresh compiler builds. The original probes use hand-written assembly and a JS reference.
A separate generated parser path below also consumes the two native
compiler builds. Neither path changes the public compiler.

After the hosted checks, `native-snapshot.js` verifies a fixed SHA256
manifest of 71 synthetic frames, demands and independently modeled results.
These are the 27 framing cases, eight terminal failure controls and 36
limit cases. Demand is a build-time choice of 0, 1, 264 or 265 required
packager bytes. The parser has no demand argument. Only valid RNSB frames
can reach this point, including valid frames describing excess bytes or
simulated failures. The 70 malformed frame controls are never executed.

The harness pins `snapshot-probe.S` and `snapshot-probe.ld`, copies each
frame into a private directory and invokes GNU as and ld. A separate
reference in `snapshot-elf.js` computes the exact driver and leaf
instructions, signed displacements from labels, ELF headers, section and
symbol tables, relocation and all padding. The whole relocatable file
must match before linking. The only relocation is R_X86_64_PC32 against
.rodata with addend −4. The static linked file must also match in full.
It has an RX code segment at 0x401000, an R-only frame at 0x402000 and
a non-executable RW stack. No dynamic loader or writable load segment
is present. All six code layouts undergo single-bit mutations at every
byte plus truncation and extension of both images. Mutated buffers stay
in memory. Every fixture is verified before the first launch, with a
second whole-file check immediately before each invocation. Exact layout
checks intentionally fail closed if another toolchain emits different
metadata. The local system tools and private directory remain trusted.

The no-argument SysV leaf takes its sole address from the resolved
RIP-relative reference. It checks magic, profile, version and terminal
kind. Loading length as an unsigned 32-bit word also rejects nonzero
reserved upper bytes. A parser length of 8194 requires a mode at byte
zero, which is safe to inspect at that exact length. Only accepted
lengths reach the padding loop. It begins at N and checks through the
last frame byte, with at least two padding bytes for either profile.
After padding, the leaf clears all state registers. In each profile
the indexed load at offset 12 + cursor is dominated by cursor < N.
Only consumed bytes advance the cursor. The parser checks the count
after loading. The packager checks before incrementing and reading.
Its trailing check can account for a byte merely by comparing cursor
with N. It never changes lookahead. Terminal failure is a frame flag,
with no OS read. The parser can count a repeated EOF without a load.
The count, cursor and attempts never exceed 8192, 8194 and 8195
respectively. An impossible header or padding mismatch would trap.
No test launches such a frame.

The original assembly leaf uses only volatile registers and leaves the stack untouched
except for ret. It returns two SysV INTEGER words. RAX contains status
in bits 0 to 31 and signed lookahead bits in the high half. RDX holds
count, cursor, attempts and mode in consecutive 16-bit fields from low
to high. The separate test driver reserves 32 bytes on the aligned
process stack and checks RSP against R12 after each of two calls.
Its only system calls write the fixed 32-byte report to stdout and
exit. Both reports must equal the model byte for byte, including on
errors. Intermediate native cell traces are not observed. The existing
hosted trace comparison still covers 75091 observations.

### Runelle-generated parser service lowering

On Linux x64 the same command additionally runs 43 parser fixtures twice
with the handwritten bump loop removed. Both native stage-two and
stage-three compilers in both fresh builds compile these fixed inputs.

* `reproduce-linux.sh` extracts lines 1–11 and 316–318 of the pinned
  `parse.runelle` at commit `a29952eafa0cf100ae3b1fb01f991f501c7c073c`.
  These are the actual bad, ch and bump arts and the start of main through
  mode reset. The test suffix drains input with the same helpers, repeats
  the EOF read once and returns zero. The first 240 bytes after the entry
  jump must equal the same bodies in the complete native parser build.
* `lower-reader.runelle` is a private specialization pass for that one
  559-byte bootstrap program. The source and compiler outputs are pinned
  separately from the unchanged 1018-file scalar manifest. Both fresh
  builds must also match each other. The pass uses 14 nullary Int arts,
  if/else, while, checked add/sub, band, shr, eq, lt and the existing
  read/write/get/put/abort services. Its scratch cells occupy 0–10,
  input 64–622 and output 640–1239. The bootstrap grammar and private
  service table already cover the entire pass.

Before either build, the hosted bootstrap compiler supplies a reference
for template and branch-target checks against the pinned pass digest.
This preflight never runs the pass. Each shell builds the pass from
source twice, compares the two programs and packages the stage-three
copy with the same R15 service table and guarded R14 depth convention
as the native compiler. It checks the linked section before launch.
Two fresh processes consume the matching stage-two and stage-three
probe files. Their 600-byte results must match each other and the
historical hosted SHA256 from `dc534227e646934f1d26468e202641c1797a312f`.
Only the second build's native result supplies the linked reader body
after independent assembly and disassembly checks.

The host checks the entire raw compiler output by digest, full template
decoding and an independent GNU assembly of `reader-reference.S` in RAW
mode. The Runelle pass checks the nine eight-byte service sites and
eleven nine-byte trap sites. It copies arithmetic, control transfers and
ordinary calls between sites. It buffers all bytes until successful
completion. The fixed offsets depend on the exact compiler and source.
The pass alone cannot authenticate copied regions. It has no public
input path. Only the pinned program can reach native packaging. The
174 truncated, extended or altered controls run only as stdin data for
the pinned native pass after each build and must exit 2 with empty output.

* The pass replaces get and put at statically known indices with moves.
  R11D, R8D and R10D represent cells 0, 1 and 29. Put returns zero.
  Immediate indices and call sites are verified by the whole raw program
  comparison. This does not support computed cell addresses.
* The read site becomes a direct call to the Runelle-emitted tail at
  offset 563. R13D is the cursor. R9D counts attempts. The only indexed
  load follows the unsigned cursor comparison against ESI. An exhausted
  cursor reads the terminal flag. Failure exits 3 before the generated
  put executes. Data reaches cell 0 before the generated size check.
  The original generated comparison, count update, mode reset, loop,
  signed overflow checks and R14D depth checks stay in the program.
* Fixed-width replacements preserve branch positions. Trap destinations
  use a common exit at offset 559. The adapter saves RBP, R13 and R14,
  initializes the cursor and fixes RBP at the generated call's return
  slot. A fault restores RSP to that slot before ret, discarding nested
  frames and temporaries. Normal returns balance their own stack.
  The adapter restores all saved registers on either path, transfers
  the cursor to ECX and jumps directly to the original result encoding.
  No indirect service call or mutable service table remains.

GNU assembly in the second reference mode must match every emitted byte.
The linked body comes from the Runelle output file. It is checked against
the independent reference as part of the complete ELF comparison. GNU
objdump also checks direct target boundaries and the two memory operands
on the emitted and linked bodies. Each call must match all six modeled
result fields, including error fixtures. No corrupted image runs.

The static frame validator, SysV adapter and reporting driver remain
assembly. Generated lowering covers the reader and whitespace slices.
Packager probes still use the original assembly. Real OS failures,
full scanner state and general service lowering remain unqualified. This is separate from the bootstrap
compiler's own fixed point.

### Whitespace before token recognition

The next two probes preserve the reader at `41ca185f6f61beb3fe9d523f35dada301ecc498d`.
Both run the scalar parser's mode reset and stop just before header().
One uses parse.runelle lines 16–22 and the skip() call from line 319.
The other substitutes bootstrap/compiler.runelle line 13 and the first
while statement of scan() at line 30 into the same wrapper. Both inspect
32 and 9, then 10 and 13 in opposite orders. Neither consumes the first
non-space lookahead. No new service or cell is needed.

Before replay the harness stages a fixed second Runelle source using the
original pass with skip-sites.inc, adjusted sizes and disjoint input
cells 64–819 and output cells 832–1628. Both source and executable digests
are pinned. Both native stages compile both 756-byte inputs. The native
pass checks nine service and eighteen trap sites and emits 797 bytes
with the fault exit at 756 and read at 760. Copied regions still depend
on exact whole-program checks. Each build tests 237 additional malformed
data controls against the common site layout. The independent assembler
checks the two literal orders, checked sums, loop and call targets.

Each closure runs twice on 54 pinned snapshots. Prefixes of a mixed mode,
tab, space, CR, LF and letter sequence expose the scanner state at each
cut. Additional inputs cover other control bytes, high bytes, terminal
errors before and after stopping, and 8191–8193 bytes with and without
mode reset. A first-non-space index oracle and a separate read loop must
agree on all six fields before the native comparisons. These are final
states per prefix. Invalid token bytes remain lookahead here.

The bootstrap compiler's own bump increments cell 2 even at EOF and
rejects above 65537. It cannot use this 8192-byte scalar profile unchanged.
The rest of bootstrap scan needs token cell 1, alpha, digit and suffix,
including checked base-32 accumulation and special token handling.
Scalar scan instead needs cells 11 and 12 for its six-letter key and
length. The separate single-token qualification below covers bootstrap scan().

### One native bootstrap token

At base `7fe996c523f2ff9c13d38cd66d5ec3c23d2342dd` the bootstrap compiler
defines the entire closure on lines 1–55. Both native stages compile
those lines with a fixed main calling bump() then scan() once. Bytes
11–2144 must also match the full compiler. The preflight stages a third
pinned Runelle pass from lower-reader.runelle and token-sites.inc. It
uses cells 64–2258 for the 2195-byte input and 2304–4539 for output.
The native pass checks 18 fixed services and 58 traps, preserves guarded
calls, loop targets and arithmetic, and emits 2236 bytes. Each fresh build
rejects 79 malformed inputs without output. Whole-file pins and independent
assembly of both forms cover copied regions. The GNU reference uses
token-reference.S with common service and tail macros. Only the native
pass result enters the verified test wrapper.

Private RNSB v1 profile 3 has 65552 bytes. It retains the first eight
header bytes with profile 3 and uses a little-endian unsigned 32-bit
length at offset 8. The host copies and verifies at most 65538 payload
bytes, then zero padding through the end. There is no marker. The fixed
read-only ELF section owns the snapshot. Profiles 1 and 2 remain separate.
The 65538th read is observable. A successful read stores lookahead and
increments cell 2 even on EOF, then rejects a count above 65537. A terminal
error exits 3 before either store. R11D, R10D and R8D represent cells
0, 1 and 2. R13D and R9D retain the cursor and attempt count. The SysV
result encodes status, attempts minus count, signed 16-bit lookahead and
32-bit count in RAX, then signed 32-bit token and unsigned cursor in RDX.
The attempt difference is zero or one. Both calls reset all five registers.

The 120 prefix and boundary snapshots cover base-32 accumulation,
six-letter checks, generate, Int, uppercase names, digits left in
lookahead, punctuation, EOF, non-ASCII, error and limit ordering. An
independent oracle recomputes keys by positional weights. The tests
compare end states at each selected prefix, including partially formed
tokens on faults. The 19 malformed frame controls never run. Repeated
scan calls on a shared cursor, numeric literal consumption and downstream
parsing remain outside this single-token test. The scalar compiler's
different name scanner and self-compilation remain unqualified.

### Consecutive scans on one bootstrap cursor

The field probe uses bootstrap/compiler.runelle lines 1–55, the complete
field() at 208–213 and the name check and field call from record() at
221 and 223. One bump and scan supply the field name. The name guard
requires a key of at least 257. The next scans require colon and Int
before scanning one following token. The last token belongs to the
caller, so this probe does not require comma or closing parenthesis.
It excludes the record table write and all record allocation.

Both native stages compile the 2511-byte closure. Its helper bytes
11–2144 match the original single-token witness. The native pass uses
field-sites.inc with the pinned token lowering source, input cells
64–2574 and output cells 2592–5190. It checks all six bytes of the
successful scan return and replaces them with a direct jump and nop.
The register-only trace tail at 2552 shifts completed scans through
XMM0–3 and packs token, lookahead, count and cursor as four Int32
values. XMM4 and XMM5 are scratch. The tail returns zero. Faults still
bypass it. No new memory operand or service is needed in the body.

Only the fixed Linux x64 test driver observes these caller-saved SSE2
registers. It zeros the trace before each invocation, retains the original
two 16-byte results and appends two 64-byte traces in chronological order
with unused slots zeroed on the left. All stores use constant offsets
in a 160-byte aligned stack allocation. Profile 3 ownership, limits,
read order and the final register pair are unchanged. The independent
assembler and ELF encoder cover the entire driver and 2599-byte body.
Both emitted and linked disassembly must match.

Each of 126 fixtures runs twice. The oracle carries the same cursor
through all calls, recording only completed scans and separately checking
the final state even on a fault. Prefixes, missing separators, invalid
types, adjacent tokens, failed reads and the 65537 boundary are covered.
Each build rejects 95 malformed lowering inputs with no output.

### Signed decimal consumption on the same cursor

At base `cea6462f59cc2f0be8f8b4a672855852156f791d` the probe extracts
bootstrap/compiler.runelle lines 1–55 and 88–103 verbatim. The fixed main
calls bump(), scan(), digits() and the trailing scan from number(). It
omits the intervening output operations. The first scan leaves a digit
in lookahead with token zero. Minus sets cell 9 and triggers another
scan, so whitespace after minus is accepted. Other tokens reject.
Leading zeroes and negative zero are valid.

Cell 6 accumulates a negative prefix. Values below -214748364 reject
before another digit. At equality the maximum next digit is 7 or 8
according to the sign. Rejection returns status 2 with the offending
digit still in lookahead and the previous prefix intact. A valid digit
commits before bump, so a terminal error can leave a negative prefix
even for positive input. Only after a non-digit or EOF does positive
sign correction run. The trailing scan can independently fail or leave
the next number's first digit unconsumed.

The native pass shares the scanner and register trace with the field
probe. The pinned decimal-cells.inc and decimal-sites.inc map only cells
6 and 9 to XMM6 and XMM7. The pass uses input cells 64–2986 and output
cells 3008–6018. Every approved get and put slot remains eight bytes.
Profile 3 retains its counter, immutable ownership and status pair.
The fixed driver clears both extra caller-saved registers at entry and
reports the two Int32 cells in the unused fourth trace slot. Up to three
completed scans occupy the other slots. The 2923-byte raw and 3011-byte
lowered programs must match the independent assembly including checked
math, depth guards, branch destinations and the abort path.

The oracle tests unsigned BigInt magnitude and records the signed state
at each observable exit. Seven explicit state vectors anchor the 147
snapshots, each invoked twice. The corpus includes prefixes, extrema,
one-past-limit digits, malformed signs, mixed tokens, simulated failure
and the 65537 counter boundary. Each replay rejects 113 malformed
lowering inputs with empty output.

### A single bounded number output

From base `0a8b80880b42ea3436e412085a870047a2088b13` the number probe
extracts bootstrap/compiler.runelle lines 1–71 and 88–109 verbatim.
Its fixed main calls bump(), scan() and number(). Both stages must
match the full compiler's helper bytes 11–2761. The pinned Runelle
lowering source combines number-cells.inc and number-sites.inc with
the earlier numeric pass. Input cells 64–3694 and output cells
3712–7503 hold the 3631-byte raw and 3792-byte lowered programs.

Every invocation starts with an empty private five-byte register queue.
XMM8–10 represent cells 3–5 (pc, opcode and word index). The five
output put sites call the same checked append helper. ECX must equal
4096 plus the staged count, EDX must fit an unsigned byte and the count
must be below both five and the fixture capacity. Logical indices never
become addresses. The capacity is a verified driver immediate from zero
through five, independent of profile 3 input. XMM11 holds staged bytes,
XMM12 the count and XMM13 the capacity. There is no write service.

emit() appends 184 before advancing pc to one. imm() saves that index
and word() appends four little-endian immediate bytes. Only a completed
word advances pc to five. Exhaustion returns status 2 before a further
append or scan. The original trailing scan can still fail. The driver
publishes a length of five only on status zero with both count and pc
equal to five. Otherwise length and all output bytes remain zero. The
queue and scratch register are cleared before return. Bytes are only
comparison data and never enter a linker, an executable or another stage.

The free trace slot contains the signed accumulator, then one byte each
for sign, pc, staged count and word index, then five output bytes, length
and two zero bytes. The other three scan slots and the final status pair
are unchanged. The fixed driver and body now span two code pages so
the separate read-only frame starts at 0x403000 only for this probe.

All 147 decimal cases retain their cursor, token, sign and accumulator
results at capacity five. Six known byte strings and 42 capacity cases
bring the total to 195, each called twice. Seven invalid capacities are
rejected before assembly. Each native build also rejects 147 malformed
lowering inputs. The oracle uses signed little-endian serialization and
independent state checks for the two pc advances and final commit.

This covers one number at pc zero. Its five-byte limit stays unchanged.

### Composing emissions in the limit branch

The separate six-byte probe takes bootstrap/compiler.runelle lines 1–71,
88–103 and 496–502 from base `e85369c4dfcb8675a6742d46a69b18c4450c1552`.
A fixed main bumps once to establish the lookahead following limit.
Keyword dispatch and any preceding header bytes are outside the probe.
The branch requires whitespace, scans token zero, consumes digits and
requires whitespace again. It rejects minus even for negative zero.

Both stages compile the same 3847-byte closure. Bytes 11–3450 must
match the number probe. The pinned native pass uses prefix-sites.inc,
input cells 64–3910 and output cells 3968–7975. It emits 4008 bytes.
All six logical output stores use the same checked helper. The driver
accepts only a fixed capacity of zero through six. The second emit
appends BD at pc one after 41. imm saves index two. Four little-endian
bytes must follow those initial bytes before pc advances to six.
No caller can supply initial bytes, offsets or a destination.

The diagnostics report pc zero or one if a prefix append fails. During
the word, pc stays two, even when the private staged count is three,
four or five. A failed final scan retains pc six but returns no usable
output. Only a successful scan with pc and staged count both six exposes
the six bytes and length at trace offset 14. The original number probe
still uses offset 13. Neither output enters assembly or execution.

The 77 snapshots run twice each. Explicit vectors check 41 BD followed by
zero, one, 01020304 and 7FFFFFFF in little-endian order. Tests cover
invalid capacities, every partial boundary, input overflow, incomplete
tokens, scanner failure and the read limit. Each native build rejects
154 malformed lowering inputs.

### One checked entry jump

Base `fa84204b9d1a8e5319259b1d2f764fa3e8a2233c` contains two different
forward fixup paths. This probe takes the direct entry path in
bootstrap/compiler.runelle lines 505, 510, 512–513, 516 and 521 with
the exact helpers at lines 1–71. A synthetic main scans once, reserves
the word, emits one skipped ret using line 516, then takes the return
branch only. The entry starts at pc zero. A second ret marks the target.
This omits declaration compilation, lookup and expression lowering.
The skipped ret is a fixed stand-in for a declaration. The probe does
not call hole() or the stack-based fix() at lines 81–87.

The generated E9 occupies offset zero. Cell 19 saves pc one and imm()
appends four zero bytes. The skipped ret advances pc to six. After the
second scan, cell 5 receives the saved site and cell 6 receives the
checked signed displacement 6 − (1 + 4) = 1. word() rewrites bytes
1–4 in order without changing pc. A final ret advances pc to seven.
Independent assembly of the destination and displacement must agree
with E9 01 00 00 00 C3 C3. These seven bytes are comparison data only.

The native Runelle pass uses fix-sites.inc and fix-buffer.inc with
input cells 64–3421 and output cells 3712–7374. The exact 3358-byte
closure lowers to 3663 bytes. XMM7 holds cell 19 and XMM15 counts
completed rewrite bytes. The helper requires the exact reservation,
pc, site, next index and displacement. Only the first zero byte can
change, via a fixed shift and register OR. The other three writes
must be zero. A repeated index, a fifth rewrite or an early final ret
fails. There are no destination pointers or executable writes.

Capacities zero through seven exercise each append boundary. Capacity
six allows the rewrite but rejects the target ret. Extra tokens block
commit even after seven bytes. The trace reports displacement, saved
site, pc, staged length, index and completed rewrite count. Output
bytes and length are zero on every failure. Each of 58 snapshots runs
twice. The harness rejects 38 malformed plans in the data-only model,
including duplicate slots, bad targets and signed offset bounds.
Those plans cannot enter the fixed native closure. Each native replay
also rejects 138 malformed lowering inputs without output. General
fixups, arbitrary output storage and scalar self-compilation remain
unqualified.

### Two nested hole and fix calls

From base `f967923b6b9142306e866fa07731ad3f118c2884`, the native
bootstrap compiler builds a separate system probe with lines 1–2 and
56–87 of bootstrap/compiler.runelle unchanged. stack-probe.inc supplies
a closed synthetic caller for the conditional emission pattern at
line 387. The probe runs through the existing private bootstrap service
table and fresh process cells. This does not lower the stack operations
to the register-only RNSB profile.

Cell 7 is the depth. save() copies pc to cell 8. push() checks depth
below 128 before storing at 100 + depth and advancing depth. hole()
then zeroes cell 6 and reserves four bytes via imm(). fix() reads
top() into cell 5, subtracts top() + 4 from pc with checked signed
arithmetic, pops and rewrites the word. top() and pop() assume a live
entry. Neither primitive checks for underflow itself. The private caller
requires a live frame above the starting depth before calling top().
It checks the expected depth, site, target, zero word and remaining
target capacity before each fix. Stale cells below or above the active
pair are never used as reservations.

Two TEST and JE sequences reserve offsets 4 and 12. Fixed ret markers
occupy 16, 17 and 18. The inner word targets 17 with displacement 1.
The outer word targets 18 with displacement 10. The caller checks
capacity before each byte or complete four-byte reservation. It
publishes only after both closes, the final marker, restored depth and
pc 19. The exact 39-byte success record comprises five snapshots of
pc, depth, word index and displacement, followed by the 19 data bytes.
No test consumes an incomplete record or executes the generated jumps.

The three input bytes are starting depth, capacity and a fixed control
selector. Only test-owned records run. The selector exercises empty,
early, out-of-order, invalid, dirty and repeated closes. Unexpected
continuation after an invalid close aborts with 99. All 45 negative
records require status 2 with no output, including malformed framing,
depths 127 and 128 and capacities 0–18. Four successes at depths
0, 1, 125 and 126 repeat after the failures in each fresh build.

stack-check.js independently assembles the exact guarded probe and
checks it against the pinned 5636-byte compiler result before replay.
Both native stages must reproduce the same bytes. The harness checks
the linked AX section, stack permissions, direct branch targets and
five R15 service offsets before launch. The modeled output must match
independent GNU assembly of the two branches. The reference objects
are never linked.

### One mixed body frame over RNSB

The fifteenth Linux program uses the pinned compiler.runelle lines
1–109, 179–186 and 264–271 verbatim, followed by mixed-probe.inc.
The suffix restricts lines 382–404 to one if/else or while with a
decimal condition (lines 274–275), no tick (cell 18 is zero), empty
braces and the enclosing right brace followed immediately by EOF.
The scanner consumes the enclosing brace into tok(), leaving EOF in
ch(). The fixed probes include spaces, signed extrema and negative zero.
This is a source slice, not execution of the complete recursive body().

* Cell 7 counts active entries. Push writes cell 100+sp before advancing
  depth, with 128 as the maximum. The private binding fences reads to
  live entries above the fixture base and checks every depth transition.
  The base is reserved space, never populated with caller values.
* Before scan(), save the starting PC (0) and keyword (24389253 for
  while or 550 for if). The literal takes five bytes. TEST and JE take
  four more. Push the reservation site (9) while tok() is the opening
  brace. An empty body records the local count at 3800+sp, then leave()
  has nothing to release. Scan past the closing brace before fixing.
* The conditional displacement is 18 − 13 = 5. For while, the E9 word
  is 0 − 18 = −18. For if, reserve its word in cell 15, fix the first
  hole, pop keyword and PC, then push 14 before checking else (176997).
  Fix the replacement hole to 18 − 18 = 0 after scanning the second arm.
  The resulting 18 bytes remain data, including the backward jump.

Two native compiler stages must match independent assembly of the
6975-byte probe. The linked section, permissions, direct targets and
R15 service offsets pass the same checks as the nested probe. A private
C adapter binds those services to an owned 8208-byte parser RNSB v1
snapshot, restricted cells, a maximum 18-byte output and eight trace
events. A two-byte fixture envelope sets base depth and capacity only.
The pinned bump() counts reads including EOF and has its own 65537
limit, unreachable here. The RNSB terminal fault exits 3 before storing
a lookahead. Syntax and bounds errors exit 2. Publication waits until
normal return with balanced stack and complete output.

Each build compares 48 fresh-process traces (eight sources at three
depths before and after failures) with independent depth, slot, PC,
token, lookahead, count and byte predictions. All 104 negative records
must exit with empty output. Another 22 malformed plans exercise the
independent checker only. No plan or target enters the native interface.

### Direct mixed probe with no C service table

The two additional programs are the native Runelle specialization pass
and its standalone Linux x64 result. The previous C binding stays in the
test as an independent comparison. The direct result has no libc, C
adapter or indirect calls. It still needs the hand-written assembly
routines in mixed-direct.S, and the pass itself uses the ordinary trusted
bootstrap runtime. The emitted 18-byte branch fragments remain data.

* mixed-lower.runelle consumes only the pinned 6975-byte native probe.
  Its schedule pairs each site offset with the existing service offset
  or a negative trap status. It checks the full template before replacing
  94 service calls with direct rel32 calls plus padding and 184 traps
  with a status in ECX and direct jump. Length stays fixed. The surrounding
  shell pins the entire input **before** invoking this pass. The pass alone
  does not validate copied spans. It has no external entry point.
* Independent assembly from the two Runelle source trees verifies the
  pass and specialized bytes. The test pins the complete object text,
  verifies the linked bytes, load permissions, direct instruction targets,
  three fixed transport syscalls and zero relocations before launching the
  direct probe. Each build also rejects 278 single-site corruptions and
  three framing errors with no output. These controls only reach the pass.
* R15 points to a zeroed 25088-byte private stack allocation above the
  call stack. Cells occupy [0,16456), counters [16456,16480), the record
  [16480,16690) and the input including one excess-byte check starts at
  16704. The fixed transport reads only stdin and never writes this input
  after validation. ECX and EDX hold service arguments. Every computed
  cell index is bounded before use, including pending and live stack slots.
  Only a complete balanced success publishes the record in one pipe write.
* All 142 depth guards retain their decrements, status 5 and restores.
  All 42 checked arithmetic traps retain status 3. Successful calls must
  restore RSP and the 512-depth counter. This nonrecursive slice cannot
  exhaust the depth limit. It does not enable the optional tick() loop
  budget or execute any generated loop. New maximum-length cases cover
  8193 bytes, terminal errors and rejection of 8194 ordinary bytes.

### Nonempty bind block and local release

Two further Linux programs exercise one nonrecursive braced block with
1–16 immutable scalar bindings and signed decimal initializers. This is
the inner statement slice of a bootstrap system art body. There are no
parameters or inherited locals. Cell 17 starts in the pinned system mode.
The probe takes lines 1–109, 168–182, 245–255 and 264–271 verbatim from
bootstrap/compiler.runelle. In bind-probe.inc the declaration path is
lines 356–373. Other statements and nonliteral expr() cases fail closed.
The block saves the local count at 3800+sp and calls the real leave()
before scanning past its closing brace, as in lines 383 and 389.

A declaration pushes its name while checking duplicates and evaluating
the initializer. The first literal precedes the frame prologue. Each
name enters cell 3700+count before the temporary stack pop, then the
count advances. Only active names can be read. Release emits POP RCX
before each decrement and POP RBP after the last local. Stale cells
are inaccessible. With n bindings the resulting fragment is 7n+5 bytes.
The 117-byte maximum is separate from the old 18-byte mixed profile.
For each positive case, an independent byte model must also agree with
the full hosted pinned compiler on a complete system program containing
the same block inside a while. Neither output is executed.

The fixed pass uses the earlier lowering routines with a separate
305-site schedule. The 7685-byte probe and 24417-byte pass are independently
assembled. Two native stages must agree on each input and specialized
output. Each Linux build checks 308 invalid lowering inputs and verifies
the relocation-free ELF, permissions, linked bytes, direct targets,
142 call-depth guards and 47 checked arithmetic traps before running
the fixed probe. The same 512-depth counter must be restored on success.
There is no optional loop tick or public scalar fuel contract here.

The BIND assembly profile owns 26400 bytes. Its 4213 cells end at 16852,
metadata starts at 16856 and the zero-padded 1141-byte record starts at
16880. The record holds up to 117 output bytes, 32 stack snapshots
(depth, name, PC, token, lookahead, count), and 32 local count/PC pairs.
The lifetime counter follows the record. The separate RNSB envelope at
18048 includes room to detect excess input. Success requires a balanced
stack, zero locals, the exact PC and write count, and complete EOF.
The previous mixed profile retains its pinned binary hash.

Each build checks 24 traces (six blocks at two stack bases before and
after failures) and 161 empty failures. Cases include all 117 short
capacities for 16 bindings, the seventeenth name, reserved and duplicate
names, signed limits, an 8193-byte snapshot and terminal read failures.
When number() scans a closing brace it reads one byte ahead. At capacity
11 for a single binding a terminal fault here precedes release. With a
trailing space the last frame pop fails first, before scanning past it.

### Live local reads through value()

The VALUE profile adds a separate specialization pass and direct
Linux probe. The mixed and literal-only images retain their binary pins.
Each test block contains 1–16 bindings with signed literal or earlier
local initializers, followed by one standalone local read. The final
read exercises slot 16 without introducing a seventeenth binding.

* The probe uses compiler.runelle lines 245–271 for local(), value()
  and leave(). With zero parameters, param() checks slot() and rejects.
  The restricted expr() keeps the push and scan from line 278 and the
  value() and pop from lines 336–338. Calls and field access fail closed.
* The declaration name stays on the temporary stack while its initializer
  is processed. It becomes visible only after the initializer, name store
  and stack pop. A read pushes a second temporary during an initializer.
  Scan precedes lookup. A terminal read error while fetching lookahead
  after the closing brace therefore wins over an unknown final name.
  With a space after the brace the lookup fails first.
* local() searches active names newest first. Cell 42 holds zero for a
  miss or the one-based matched slot. The private runtime checks each
  match against the live count and current stack top. The emitted data
  is MOV EAX,[RBP-8*slot] with a signed disp8 from −8 to −128. No frame
  address from this fragment is dereferenced by the test.
* The owned 27200-byte allocation has 4216 cells, bookkeeping at 16864
  and a 1976-byte record at 16888. The record holds up to 120 output
  bytes, 64 temporary stack events, 32 publish/release events and 16
  matched slots. The input starts at 18944. No record is published on
  failure. The original 512-depth guard remains in force.

The 22 positive blocks cover every slot, the longest reference chain,
signed extrema, similar names and a maximum ordinary RNSB payload.
Their bytes also match the complete hosted pinned compiler inside a
while statement. Separate complete-program negatives check shadowing,
use after release, self-reference and forward reference. The native
slice stops at the block boundary. Its trailing-input rejection alone
does not establish outer-scope lookup behavior.

Each fresh build checks 88 native traces at two stack bases before and
after 169 empty-output failures, including all short capacities and a
nested temporary exceeding depth 128. Eight corrupt diagnostic traces
including underflow are rejected only by the independent checker.
The 8635-byte probe and 26797-byte pass have independent assembly
references. The verified image has 339 direct service and trap sites,
including 167 depth and 50 arithmetic guards. Each build rejects 342
malformed pass inputs. Only verified probes run. Emitted bytes stay data.

### Bootstrap Int parameters

The PARAM probe starts at the opening parenthesis of the first system
art f declaration, with cells 11, 12 and 17 set to 1, 262 and 1876.
It parses one to four Int parameters, an Int result and a body returning
a name. One optional bind can initialize a local from a parameter.
The pinned compiler also permits zero formals and named types. Those
paths are outside this profile. Its named() fails closed. main must
remain nullary in the full compiler.

* compiler.runelle lines 405–438 supply formal(), params() and finish().
  A formal checks the four-name limit, pushes the token, checks duplicates
  and reserved words, then stores the name at 84+i and the type at 66+i.
  The source folds six-bit type tags into cell 70. Int has tag zero, so
  the signature at 2500 equals the arity. The service binding checks these
  indices, the zero tags, dense name storage and the final arity reset.
* Lines 168–178 and 235–271 supply slot(), param(), local(), value()
  and leave(). For source index i starting at zero, slot() returns n−i.
  On a local miss, param() rejects slot zero before indexing the type.
  The emitted MOV EAX,[RBP+disp8] uses 8+8*(n−i), from +16 to +40.
  The temporary trace uses a negative slot number for a parameter and a
  positive index for the optional local at −8. The native tests reject
  duplicate formals, local collisions with formals, unknown names and a
  self-referencing initializer. The earlier outer-scope shadow, release
  and forward-reference controls remain full hosted compiler evidence.
* For a nonempty signature the prologue saves RBP. leave() releases the
  optional local without restoring RBP. finish() emits POP RBP and RET
  with 8*n bytes of argument cleanup. The complete hosted caller from
  lines 308–331 evaluates arguments left to right, checks their tags,
  pushes 8 bytes each, tests the depth guard, calls by rel32 and restores
  the depth counter. The independent caller model checks those bytes and
  both wrong arities. The direct probe generates only callee data.
  Neither generated fragment runs as a function.

The 11138-byte probe and 34287-byte Runelle pass have independent
assembly references. The direct result has 446 sites, including 214
depth and 63 arithmetic guards. It retains the checked RNSB envelope,
the VALUE allocation and a separate 16-byte output limit. Each 1872-byte
record includes callee bytes, stack and cursor events, lifetime changes
and resolved slots. The gate checks 25 source cases at two stack bases
before and after failures, including every parameter position at each
arity. Each build requires 100 exact traces, 95 empty failures and 449
invalid lowerings. Ten corrupted records reach the checker only.

### One earlier Int call

The CALLER profile reads a complete fixed system program with one
earlier art f and one top-level return f(...). The declaration has
the PARAM restrictions. Arguments are one to four signed decimal
literals. The native specialization emits the complete program into
private data. The test never executes or links those bytes.

* The only symbol is token 262 at byte 11. The source registers it in
  cells 300 and 1400 and seals the Int signature at 2500. The real
  find()/lookup() from compiler.runelle lines 110–122 can fail before
  argument parsing. There is no caller-selected target.
* call-probe.inc takes lines 309–331 with the recursive expr() call
  restricted to the signed literal path. The compiler stack holds the
  packed type tags, callee address and remaining count. In-place writes
  are confined to replacing the live f token with its zero Int signature
  and decrementing the third live slot once per checked argument. The
  trace captures remaining count, PC and read count after each push.
* The compiler scans and checks each argument left to right, including
  the next delimiter, then emits PUSH RAX. Missing and extra arguments
  fail. Nonliteral expressions fail closed. The complete hosted compiler
  separately rejects a Bool comparison supplied to an Int parameter.
  The native subset does not type-check general expression trees.
* The guard from lines 127–133 decrements R14D and traps with status 5
  on exhaustion. The signed rel32 reaches byte 11 from the end of CALL.
  RET removes 8*n argument bytes. The caller restores R14D before RET.
  These are byte and target checks only. No generated call is executed
  and runtime depth exhaustion is untested in this profile.

The 15265-byte probe and 46257-byte lowering pass have independent
assembly references. The standalone ELF has 617 direct sites including
303 depth and 78 arithmetic guards. The 1930-byte record extends PARAM
with a 74-byte program area and up to four argument observations in the
unused portion of the slot trace. Tests compare every byte with the
complete hosted compiler, a source-position model and a separate GNU
assembly of each fixed program. No returned bytes enter that assembler.

Each fresh build checks 29 programs at bases 0 and 125 before and after
failure controls, totaling 116 native traces. All 212 invalid records
must produce empty output, including overflow before a subsequent
terminal read error, wrong arity, stack exhaustion and every short
capacity. The gate rejects 620 malformed lowering inputs and separately
checks 13 corrupt diagnostic records, including invalid displacements.

### Ordered arguments in a live frame (ARGS)

This separate Linux test starts at the return expression of g in the
following fixed compiler input. The complete hosted compiler and GNU
assembler independently cover the surrounding program.

```
system art f(a:Int,b:Int)->Int { return a }
art g(x:Int)->Int { bind y=x return f(add(x,1),add(y,-1)) }
return 0
```

The private probe preloads f at PC 11 with two Int parameters and no
other lookup targets. It starts output at PC 30, after the g prologue
and initializer. No prefix bytes can be read or written. Only the
expression through the closing brace is supplied in the RNSB frame.
The cursor and 8193-byte input ceiling therefore apply to this suffix.
This original probe remains a separate regression for the preloaded
suffix. DECL below also parses the surrounding declarations.

* `args-probe.inc` specializes the pinned expr path (lines 294–331)
  and the add arm of binary (151–153). Each argument loads x at RBP+16
  or y at RBP−8 using value, local, param and slot. An optional add saves
  that value, emits a signed literal and restores the saved operand
  before ADD. The exact check routine emits JNO past the status 3 trap.
  Each finished Int is pushed once. The compiler's three caller slots
  plus one name and optional nested name must fit its 128-cell stack.
* The depth guard follows both arguments. CALL targets only byte 11,
  f reads the first argument at RBP+24 and RET removes 16 bytes. The
  caller restores R14D, releases y using leave, pops RBP and returns
  with 8 bytes of cleanup. The pinned compiler initializes depth to 512.
  There is no loop tick in this expression. No scalar visit budget is
  substituted for bootstrap depth.
* `args-check.js` compares complete programs and 35/57/79-byte suffixes
  for 49 ordered pairs plus one padded boundary. It checks the emitted
  guards and models competing first faults with five Int values and
  depths 0, 1 and 512 against exact arithmetic. These 750 comparisons
  inspect data only. The generated programs never execute.
* The 12416-byte probe and 38417-byte native lowering pass have separate
  assembly oracles. Each fresh build checks 505 service and trap sites,
  508 malformed lowerings, 200 native traces at two stack bases with
  replay, and 191 empty-output failures. Each 127-byte success record
  has 79 output bytes including zero padding and two observations of
  resolved name, remaining count, absolute PC, read count, token and
  lookahead. Failures include every short absolute capacity, malformed
  source, stack exhaustion and terminal read errors competing with
  decimal range checks. The previous literal-only probe stays pinned.

### Declaration to caller scope (DECL)

The Linux DECL probe reads a complete fixed `system` program in one
private RNSB invocation. Only the two declarations shown above, in that
order, and the final `return 0` shape are eligible. Both declarations
use Int. Formal and local names vary, including swapped spellings across
functions. The first function may return either parameter. The second
must bind exactly one local from its parameter and call f once with
the two ARGS expressions. The entire source fits the 8193-byte profile.

`decl-probe.inc` specializes the bootstrap decl path (lines 467–490).
`bind-check.js` joins it to the existing formal, params, finish, expr and
stmt routines from CALLER and atom, arg and caller from ARGS. The native
compiler reads each identity, computes its table entry at the current
PC, and derives its arity and signature from the parsed formals. It
requires f then g and checks the call against the first declaration
before lookup. Recursive, unknown, nested and additional targets fail.
The private service bounds both entries and checks their exact PCs
11 and 22 and signatures 2 and 1. No caller supplies a symbol table.

The parameter count resets between declarations. The second formal of
f is inaccessible in g. The initializer resolves with no local visible,
then emits the load and push before publishing the name at PC 30.
The argument trace tracks the live names through the two ordered pushes.
The sole release must follow the guard, call and depth restoration.
There is no loop tick. The private 178-byte record contains 98 bytes
for both function bodies including zero padding, the two 24-byte ARGS
observations and eight little-endian Int32 values covering three formal
names, local name, f result, initializer, publication read count and
release PC. The bootstrap entry, jump and top-level return are checked
by the complete hosted image and GNU assembly only. The probe publishes
only the function bodies after the trailing zero and EOF are accepted.
Generated fragments are never linked or executed.

* A separate source parser models positions and lexical resolution.
  All 52 programs match the hosted compiler, independent assembler and
  scope model. The 780 modeled outcomes use the callee load displacement
  to select the result. Checks cover both arguments competing with depth
  exhaustion and each other. These are data comparisons.
* Every fresh build checks the 17696-byte probe and 52277-byte pass,
  with 703 direct service and trap sites and 706 malformed lowerings.
  Each build matches 208 native traces with replay at two stack bases
  and rejects 264 records without output. Controls include truncation,
  overlength, every short capacity, bad scopes and types, stack limits,
  and decimal overflow before a terminal input error. Fifteen shared
  source errors also fail in the full hosted compiler. Seventeen corrupt
  trace records are rejected without execution.

### Complete bootstrap image (ENTRY)

The ENTRY probe keeps the same 52 programs and declaration code as DECL.
Its main specializes the pinned bootstrap compiler lines 492–526 to
the system header without a loop budget and the explicit final
`return 0`. The terminal number path accepts exactly one ASCII zero.
It checks the following character, emits MOV EAX,0, scans for EOF and
emits RET before requiring EOF and publishing the result. This preserves
the order of capacity failures and terminal input errors. The original
body-only DECL probe remains independently pinned.

The image starts with MOV R14D,512. E9 at offset 6 reserves four zero
bytes using cell 19 and imm(). The compiler emits both declarations
starting at PC 11, rules out a declared main and scans the return operand.
The sole word() overwrite must visit offsets 7 through 10 in order, with
PC unchanged and the compiler stack, live locals and formals released.
The private service checks that this PC follows the release and epilogue
of g and that the signed displacement is PC minus 11. No other overwrite
is admitted. The successful 211-byte record contains 115 bytes for the
image with zero padding, 80 bytes of DECL observations, then the fixup
PC, displacement, store count and scanner read count as little-endian
Int32 values.

| Checked additions | Return PC | Displacement | Total bytes |
| --- | --- | --- | --- |
| 0 | 65 | 54 | 71 |
| 1 | 87 | 76 | 93 |
| 2 | 109 | 98 | 115 |

The 18409-byte probe and 54517-byte lowering pass have independent
assembly oracles. Each fresh build checks 735 sites and rejects 738
malformed lowerings. The 208 native traces include replay at two stack
bases. All 280 failing inputs must leave stdout empty. Cases include
every short capacity for the largest image, the smaller epilogues and
terminal errors before or after emitting the immediate. Twenty-five
corrupt records are rejected during data inspection.

`entry-check.js` compares the entire image with the hosted compiler and
a separately assembled program. Only the independent GNU object enters
ld. The tests inspect its ELF segments, relocations, linked bytes,
instruction boundaries, guards, call target and stack cleanup. Neither
the reference ELF nor the generated image runs. The entry requires a
private bootstrap caller with a return address and trap ABI. The scalar
execution gate does not provide that contract. The fixed entry also
jumps over both functions, so it cannot exercise g at runtime.

### Private bootstrap runtime witness (TOP)

TOP is a separate Linux x64 test of the pinned bootstrap calling
convention. ENTRY still emits comparison data only. TOP changes the
terminal expression to a call of g with one signed Int32 literal. It
uses the same declaration code, lookup and checked caller twice. While
g has a live formal, arguments are the existing reference or checked add
forms. Once the frame has been released, the outer argument is restricted
to the literal path. Each site has one allowed target. The patched jump
lands at 65, 87 or 109 and the 29-byte tail calls g at 22. Only g can
call f at 11. There are no calls within argument expressions.

```
system art f(a:Int,b:Int)->Int { return b }
art g(x:Int)->Int { bind y=x return f(add(x,1),add(y,-2)) }
return g(17)
```

The result above is 15. Changing the returned formal to a yields 18.
The source model computes both arguments in order with exact integers.
Even an unused argument must finish before f is called. The first
overflow stops evaluation. No loop fuel applies here. The depth budget
starts at 512 and reaches 510 inside f. Both guards and both restores
are checked, but this fixed call graph cannot exhaust the budget.

* The 18456-byte probe and 54587-byte pass have independent assembly
  checks. The private 238-byte record contains at most 138 generated
  bytes and 100 observation bytes including the PC after pushing the
  outer argument. Each build checks 80 compiler traces, 158 empty
  rejections and 739 malformed lowerings. Every short capacity for the
  longest program fails. Source controls include malformed arity,
  nonliteral arguments, range failure and terminal read ordering.
* Only the first base-zero native record for each of 20 fixed programs
  is eligible. Its full bytes must agree with the pinned hosted compiler,
  the independent source model, GNU assembly and the entire expected
  record. The 2408 one-bit image mutations remain data. The harness
  checks its own source hash and 254-byte machine prefix, the expected
  trap depth and site, and every linked instruction byte. It checks
  relocation absence, the two load segments, non-executable stack,
  direct destinations and the sole indirect trap slot before launch.
* `top-runtime.S` is a process entry with no input and only result
  write and exit syscalls. R15 points to private storage with one
  non-null entry at +32. The private stack below the caller consumes
  at most 72 bytes through f's saved RBP, including return addresses.
  A sentinel at −80 is checked. RET 16 and RET 8 release the two argument
  lists. A normal return must restore RSP, RBP, R15 and depth 512.
  On overflow, the trap checks status 3, depth 511, the live g frame,
  exact return address and 48 or 56 bytes of stack consumption. It exits
  without publishing a result. Any mismatched trap fails the test.
* Each fresh build runs 12 four-byte Int results and eight overflows
  (four per argument position). This includes simultaneous overflow
  candidates. Only the first trap is accepted. These executions are
  separate from the 249 scalar ELF fixtures.

### Two earlier targets in the restricted reader (GRAPH)

GRAPH is a separate RNSB probe. A single generated program contains
two sibling calls. Both must complete on a successful run.

```
system art f(a:Int,b:Int)->Int { return b }
art g(c:Int)->Int { return c }
art h(x:Int)->Int { bind y=x f(add(x,1),add(y,-2)) return g(add(y,7)) }
return h(17)
```

This example returns 24. Swapping the two call expressions returns 15.
The first call is a statement. Its result is discarded, but its argument
checks still run. The second is the return expression. The grammar
remains limited to f, g and h declared in that order, with two, one
and one Int formals respectively. The first two bodies return a formal.
The third has one local initialized from its formal. Each earlier target
must appear exactly once, in either order. The root calls only h with a
signed literal. No forward, recursive, indirect or nested argument calls
are admitted.

`graph-probe.inc` reuses the prior formal, binding, live reference and
caller routines. Cell 12 retains the first resolved name until the next
call because this subset excludes calls in arguments. The private service
checks each table identity, signature and PC (11, 22 and 33), the active
target during argument countdown and the two distinct earlier names.
Three argument observations each carry resolved name, remaining arity,
PC and read count. The 313-byte record has a 197-byte image area with
zero padding and 116 bytes of observations. The terminal jump reaches
102, 124, 146 or 168 according to the number of checked additions.

The 18741-byte probe and 55357-byte pass have independent assembly
oracles. Each build checks 747 sites, 750 malformed lowerings, 112
native traces with replay and 234 empty-output rejections including all
short capacities for the largest program. The 28 fixed sources are
parsed independently and compared with the full hosted compiler and
GNU assembly. All 4636 one-bit image mutations stay outside execution.

Each fresh build runs one verified image per source through the pinned
TOP runtime, including object, ELF and linked disassembly checks for both
sibling calls. RET 16 or RET 8 cleans the matching argument list before
the next expression. Both siblings start at depth budget 511 and reach
510. A successful return restores 512. The maximum stack remains 72
bytes and the trap PC identifies the failing call and operand. There
are 16 successful results and 12 overflow traps with empty output,
including competing faults across calls. There is no loop tick here.
This small reader profile does not compile the depth chains below.

### Nested call argument in the restricted reader

The separate NEST profile takes this fixed shape and its mirror with
`g` in the second argument.

```
system
art f(a:Int,b:Int)->Int { return b }
art g(c:Int)->Int { return c }
art h(x:Int)->Int { bind y=x return f(g(add(x,1)),add(y,-2)) }
return h(17)
```

This returns 15. Returning a instead of b gives 18. Each leaf is x or y,
optionally plus one signed literal via checked add. Calls are eager,
left to right, even for an unused formal. An overflow stops evaluation
before any later argument or call. No conditional or loop tick occurs
in this closure. The sibling GRAPH profile retains its original gates.

The reader specializes the pinned compiler's call sequence twice. The
outer caller uses arg and the unary caller uses the leaf routine inner.
Lookup can replace the current name, target and arity cells. The pending
signature, target and remaining arity stay on the compiler stack at
relative slots 1 through 3 for f and 4 through 6 for g. The private
service verifies the earlier targets at PCs 11 and 22 and the root's
sole target at 33. The 300-byte record reserves 172 bytes for the image
and 128 for observations. The last three words give the pending outer
arity, PC after pushing g's argument and peak relative compiler stack
usage. A plain inner leaf needs seven cells and checked add needs eight.
Each case tests exact fit at the 128-cell limit and one cell too few.

At runtime h has x at RBP+16 and y at RBP-8. If g is second, the first
argument remains live across g's RET 8. Its result is pushed for f.
Both calls decrement the depth counter from 511 to 510 after evaluating
their own arguments and restore 511 on return. The pending f does not
consume runtime depth while g executes. RET 16 cleans f's arguments.
After releasing y, h returns with RET 8 and the root restores 512.
The TOP gate bounds the machine stack at 72 bytes. Overflow traps check
the exact failing PC, 511 remaining depth and 48 or 56 stack bytes.

The independent parser, hosted compiler and GNU assembler check 32
complete images at lengths 128, 150 and 172. The gate checks the native
record, object, linked bytes and disassembled control targets before
each trusted execution. All 4976 single-bit mutations stay data. Each
fresh build checks 128 compiler traces including replay, 233 empty
rejections and 825 malformed lowerings. The 32 executions give 20
returns and 12 empty overflow traps. This fixed shape excludes a second
nested call, general expression trees, recursion and indirect targets.

### Bounded call trees in the restricted reader

TREE keeps the same f, g, h declarations, live x and y, and literal
root argument as NEST. The return expression of h can be any call
tree within the bounds below. Only the earlier two-Int f and unary
Int g are callable. An argument is another call, x, y or the existing
checked add of x or y and a signed literal. For example, one test uses
`f(f(x,add(y,2)),g(g(add(x,3))))`. Choosing f's first formal returns
8 for x equal to 8. Choosing its second returns 11.

`tree-call.inc` turns the recursion at `bootstrap/compiler.runelle`
lines 309–331 into a loop. Cell 20 counts call and leaf nodes, 21
counts open calls and 22 distinguishes entering a child from returning
a value. Each call retains the packed argument types, target PC and
remaining arity in three checked cells. The loop either consumes one
of six non-root nodes or closes one open call. With seven nodes and
at least one leaf there are at most twelve iterations per traversal.
The independent oracle walks a recursive syntax tree. No fixture
supplies a traversal plan, signature or target address.

Four pending calls need at most twelve compiler slots. The deepest
checked leaf can use two more for add and its reference. The reader
checks this against the 128-cell stack, including the initial base.
The 460-byte record has 248 image bytes and 212 observation bytes.
Each of up to six argument edges records its target, remaining arity,
post-push PC and scanner count in completion order. The native gate
requires the entire record to match the fixture oracle, including
unused zeroes. The final h call has a separate literal-only traversal.

With C calls and L leaves, the image takes at most
`75 + 22*C + 25*L + (C+L-1)` bytes. Since L is one more than the
number of binary calls and C+L is at most seven, L is at most four.
The maximum is 247 bytes. All 247 shorter capacities fail for a
maximum fixture. Failed reads and malformed trees produce no image.

At runtime, evaluation is eager and left to right. Only a completed
argument is pushed. A returning g removes one word and f removes two.
At most four leaf results can be live. The 40 bytes through h's local
plus four words, return address and saved frame pointer total 88
bytes. The separately pinned TREE wrapper checks a sentinel at 96.
Checked additions reuse the pending leaf's space. The trap checks
the first failing instruction, stack position and remaining depth 511.
Call guards still charge immediately before transfer and refund after
return. Runtime depth reaches 510 even for four nested g expressions.
No conditional or loop tick is emitted by these fixtures. The separate
bootstrap depth and scalar fuel tests retain their own contracts.

Each fresh Linux build checks 761 service sites, 764 malformed
lowerings, 104 native records including tight stack fits and replay,
and 304 empty rejections. The 26 fixed trusted images must agree with
the hosted compiler, independent byte model and GNU assembly before
the object, linked disassembly, ABI and execution checks. There are
16 normal returns and 10 overflow traps. All 5194 one-bit mutations
stay outside execution. The following profile expands arithmetic operands. Recursive functions
and compiler self-compilation remain outside both profiles.

### Checked arithmetic throughout the bounded tree

MATH keeps TREE's declarations, two earlier targets and fixed root call.
It counts every literal, reference, call and operator as one node.
The return expression in h starts with f, g, add, sub or mul. Each
operand may be another such expression, x, y or a signed Int32 literal.
For example, `sub(f(x,1),f(8,y))` at x equal to -2 gives -10 when f
returns a, and 3 when it returns b. The reader rejects other operators,
unknown names, calls to h, effects and extra arguments.

The source builder takes the common setup and exactly three cases from
`bootstrap/compiler.runelle` lines 151–155 and 161–162. The iterative
reader in `math-call.inc` shares the same three-cell frame discipline
for both calls and arithmetic. A binary frame holds zero, the actual
operator token and the remaining operand count. Tokens 1412, 20386
and 14252 can label arithmetic edges only. They never enter the call
displacement calculation. Target PCs remain 11 and 22, plus 33 for
the terminal literal call. The native record retains the same shape
and reports the completion PC for each child.

The compiler saves the left result with PUSH and leaves the right
result in EAX. The pinned binary routine moves it into EDX and pops
the left into RAX before ADD, SUB or signed IMUL. The first overflow
traps with status 3 and empty output, including in an unused argument
or the right operand of multiplication by zero. The independent model
uses BigInt before checking signed range and records the exact trap
return PC and stack position after the pop. Arithmetic consumes no call
depth. The earlier guarded calls retain their depth charge and refund.
No generated source loop or additional tick is involved.

Seven nodes and four open frames allow at most thirteen compiler cells
including a temporary reference. The existing 88-byte runtime bound
holds since there are still at most four leaves. For two or more leaves
there are at most five internal nodes. Each costs at most 22 bytes plus
at most one push per edge. A literal costs five bytes and a reference
three. Replacing an internal node by a leaf only reduces the bound.
The largest image is `75 + 5*22 + 6 + 2*5 = 201` bytes. A single
leaf admits only four unary calls. The tests check all shorter
capacities on the largest image and one compiler cell too few per case.

Each fresh build checks 768 service sites, 771 malformed lowerings,
184 native records and 279 empty rejections. The 46 fixed images must
match the hosted compiler, recursive byte model and GNU assembly.
After object, ELF, linked instruction and ABI checks, 26 executions
return normally and 20 trap on overflow. All 6160 one-bit mutations
remain data. The previous TREE profile still replays its original
fixtures and bound, including its compact checked-add leaves.

### Compiler expression inventory and WIDE bounds

Run `node compiler/experimental/bridge/expression-bounds.js` for the
source inventory and independent shape enumeration. The full Linux
bridge gate also checks the pinned compiler inventory and executes
only the independently verified fixture images.

The pinned compiler declares 55 nullary arts. Counting each complete
statement expression, condition and return once gives 874 trees.
A call contributes a node and a pending frame, even with no arguments.
An integer contributes a node and no frame. The largest tree is the
31-node operator classifier in two(). The maximum depth is five.
There are 617 calls to declared arts, plus 266 put, 158 get, 125 eq,
96 add, 22 sub and 9 mul sites among the builtins.

| Nodes | Frames | Trees within size limits |
| ---: | ---: | ---: |
| 7 | 4 | 844 |
| 8 | 4 | 850 |
| 9 | 4 | 857 |
| 9 | 5 | 859 |

Within expr() the count rises from 158 to 160 of 161. Its remaining
12-node expression shifts the signature by the argument index. These
figures measure size only. The reader cannot compile those arts.
WIDE lacks get, put, shifts and nullary compiler calls. SHIFT below
qualifies the shift operation separately. The inventory derives five fixed examples from
body, suffix, main, expr and formal. The pure f and g stand in for
put or shr and get respectively. Scanner values use x and y. A call
to sp or pc becomes g(x) or g(y). For example,
`put(14,get(sub(add(99,sp()),1)))` becomes
`f(14,g(sub(add(99,g(x)),1)))`. This uses all nine nodes and five
frames while preserving the sub and add order. Both choices of f's
returned parameter still evaluate the second argument.

Only the two limit immediates change in the Runelle traversal. The
same pinned MATH service-site pass and checked binary cases are reused.
The traversal enters at most eight non-root nodes and closes at most
seven frames in total. There are no output loop ticks in this subset.
The existing call-depth guards charge after arguments and refund on
return. Arithmetic still stops at the earliest signed overflow.

The independent recurrence enumerates 452 ordered tree shapes. At
five frames the deepest reference needs 16 cells including its
temporary. The checked ABI still caps the absolute stack at 128.
Five live arguments plus the return PC and saved frame pointer take
56 bytes beyond h's 40 bytes. The WIDE sentinel is separately pinned
at 104. The largest image needs 247 bytes. A tenth node could require
270, beyond the private 248-byte capacity. The 492-byte record has
116 fixed observation bytes and eight 16-byte edge slots after the
image. Code cells end at byte 17376, before metadata at 17408.
The record ends at 17924, before the produced count and the RNSB
envelope at 18944. The 8211-byte transport read fits within 27200.

The input controls use 8191 and 8192 source bytes with trailing
whitespace. WIDE keeps the excess byte visible and rejects on reading
byte 8193, even before a later simulated error. An error at byte
8192's EOF stays an I/O failure. This is the private snapshot limit.
The original bootstrap compiler has its own larger input budget.

Per build, 130 native records include replay, exact fits and transport
checks. The 299 empty rejections include all short output capacities
for the largest fixture, stack overruns and malformed trees. All 771
lowering controls fail closed. After independent byte, assembly, ELF,
linked-target and ABI checks the 32 trusted images give 20 returns
and 12 overflow traps. The 6154 mutated images remain data.

### Logical right shift in the compiler reader

SHIFT extends WIDE with the existing `shr` token 19986. The pinned
compiler uses seven shifts. Three are in word(), three in expr() and
one in decl(). The builder imports the exact binary() case from
`bootstrap/compiler.runelle` line 157. The other operations remain
behind the same admission checks. In particular the reader rejects
get, put, read, other shift spellings and unsupported call targets.
The hosted WIDE probe still refuses shr.

Both arguments must be signed Int32 expressions. The left completes
first and is saved while the right executes. The compiler emits
`mov edx,eax`, `pop rax`, `mov ecx,edx` and `shr eax,cl`. The low
five count bits select 0 through 31. The result is the zero-filled
shift of a 32-bit word interpreted again as signed. For example,
`shr(-1,-1)` gives 1 and `shr(-1,32)` gives -1. All Int32 counts are
valid. A literal outside Int32 fails admission. The shift adds no
overflow guard, call-depth charge or tick. Checked argument faults
precede the shift, including a failing count with a zero left operand.
The first fault PC, saved stack and depth remain observable.

The independent reference divides an unsigned BigInt by the appropriate
power of two. GNU assembly supplies a second byte oracle. The closing
sequence is seven bytes with no extra push, so the prior enumeration of
452 shapes still bounds nine nodes, five frames, sixteen compiler cells,
96 runtime stack bytes and 247 image bytes. A tree containing a shift
replaces at least one 24-byte binary call with eight bytes including
the operand push. The largest such fixture reaches 231 bytes. A shift
of two references puts the terminal root at PC 60. The native service
accepts that lower bound only in SHIFT. Arithmetic edges can record
19986 but the target table and all call displacements stay fixed.

The hosted decoder separately tests lines 311, 317 and 329 of expr()
verbatim on initialized internal cells. These 30 observations check
the actual signature, remaining-arity and result-tag shifts with
sp() and top(). Native SHIFT tests the operator on scalar operands,
including `shr(x,mul(6,sub(y,1)))`. Native lowering of these complete
compiler statements still requires checked compiler-cell access.
The separate SIGNATURE probe below covers the packed signature in
cell 65. The dynamic statement at line 317 also needs live stack
reads and a larger tree or a separately verified decomposition.

Per fresh build 779 sites, 782 malformed lowerings, 274 matching
records and 331 empty rejections cover the new reader. Full object,
ELF, linked control, ABI and stack checks precede 56 normal returns
and 12 overflow traps. All 7564 one-bit mutations stay data.

### Native packed signature lookup

The SIGNATURE probe runs exactly the three statements at
`bootstrap/compiler.runelle` lines 309–311 with the pinned bad(), sp(),
top(), find() and lookup() definitions. Both fresh stage-two and
stage-three compilers produce the same 784-byte probe and the same
Runelle lowering pass. GNU assembly independently checks both raw
programs and the specialized instructions. The private Linux adapter
in `signature-direct.S` supplies only the cells needed by this closure.
The separate SHIFT fixture still rejects service calls in source.

The source permits zero through four parameters (lines 405–430).
Each formal contributes an Int tag of zero or a declared record tag
from 1 through 32 (lines 192–233). Multiplication by 64 and addition
append each six-bit tag in declaration order. The first formal is
most significant. Multiplying by eight and adding the arity puts the
count in the low three bits. Even four tags of 32 fit a positive Int32.
The probe starts after declaration resolution. It does not construct
records, parse declarations or invoke the function being looked up.

SIG1 is private fixed test data, separate from RNSB and PCM. Its
32 bytes are eight little-endian words.

| Offset | Meaning |
| ---: | --- |
| 0 | ASCII SIG1 |
| 4 | Live compiler stack depth 1–128 |
| 8 | Top token f (262), g (263) or the miss control h (264) |
| 12 | Number of declared tags 0–32 |
| 16, 20 | Canonically packed f and g signatures |
| 24 | Both table slots initialized, mask 3 |
| 28 | Reserved zero |

The adapter checks both signatures, including every active tag and
unused high bit, before entering the probe. There are exactly two
synthetic declarations. Cells 300–301 hold names, 1400–1401 hold
opaque nonzero descriptor values 11 and 22, and 2500–2501 hold the
packed words. These values never become executable addresses. No
caller can supply an index, pointer, output location or instruction.
The top slot is the only live stack location modeled. Depth 128 is
legal here because this closure replaces that slot without pushing.

The native code copies top() to 12 and clears 13 before the bounded
search. Only a match writes the descriptor to 13 and its signature
to 65. The first read of 65 masks out the arity into 83. A successful
lookup computes the destination 99+sp() before the second read of 65,
then logically shifts by three and replaces the name with the type
fields. A miss takes bad() before any signature can be used. The
hosted controls deliberately prefill 65 with stale data. A packed
zero is a valid initialized nullary signature.

The adapter checks each service return PC and cell against the pinned
layout and enforces the phase of both signature reads. Each invocation
owns a fresh zeroed 384-byte frame. Its immutable input and one excess
byte precede scratch at 40 and a 320-byte trace at 64. Each trace
pair contains the cell index (negative for stores) and value. At most
33 pairs are needed. The deepest call chain is two guarded calls below
main. At most three return addresses, two temporary words and a service
return address use 48 bytes. A sentinel at 80, restored RSP and the
restored depth budget of 512 are checked before publishing the trace.
There is no tick in this system probe. Invalid frames and missed
lookups exit with status 2 and empty output.

The independent model checks 48 successful fixtures and their replay.
Per build the gate also requires 70 empty rejections and 41 invalid
lowerings. The 50 hosted controls include the actual formal packing
expressions and both lookup misses. Missing and swapped events give
65 additional data-only trace rejections. The earlier 30 hosted shift
observations remain separate. PUSHES below covers lines 312–313,
which push the resolved descriptor and remaining arity. General state access
and compiler self-compilation remain outside this test.

### Native descriptor and arity pushes

PUSHES extends the previous probe through lines 312–313 and includes
the actual push() at lines 73–77. Its private SIG2 snapshot retains
the SIG1 offsets and size. Bytes 28 and 29 hold the declared result
tags of f and g, respectively. Both must be in 0..types and the
last two bytes must be zero. The adapter combines each tag with the
fixed opaque PC 11 or 22 in the low 24 bits. The hosted controls use
the result packing expression at line 463. The resulting positive
Int32 descriptor is data throughout this probe.

Stack entries have positional meaning. Starting with depth s in
cell 7, lookup replaces the name at 99+s with the six-bit formal
fields. The probe stages the descriptor from 13 in cell 8 and calls
push(). It then stages the remaining arity from 83 and calls push()
even for zero arguments. Each push checks depth below 128, computes
100+depth before reading cell 8, stores the staged value there and
only then rereads and increments depth. The final two cells are
100+s and 101+s. No lower stack value is accessible.

A depth of zero has no name and fails admission. No pop occurs in
this closure. A lookup miss aborts before either push. Depth 126
fits exactly. At 127 only the first push fits and at 128 neither
fits. The private adapter checks the abort phase and full depth for
capacity failures. Source failures and invalid snapshots return 2
with empty output. Adapter invariant failures after admission return
99. Neither a staged value nor a partial trace escapes on failure.

Each invocation owns 512 zeroed bytes. Input and the excess-byte
check precede scratch at offsets 40–79. The current depth, staging
cell and two new slots occupy fixed words at 64–79. Logical stack
indices are checked against the site and phase and never used as
addresses. A trace of up to 49 pairs fits 52 slots at 96–511. The
1,107-byte probe retains the two guarded call bound (main to push
to sp or bad), the sentinel and the restored RSP and depth checks.
There is no tick in these statements. GNU assembly, pinned object
and linked text, segment permissions, disassembly and the three
allowed syscall locations are checked before the fixed fixtures run.

Each fresh build checks 96 native traces including replay, 76 empty
refusals and 56 malformed lowerings. The 54 hosted controls check
packing, final slots and depth or abort. Deleting or swapping events
gives 95 rejected traces kept as data. SIG1 remains independently
pinned. The bootstrap witness below covers the argument loop at lines 314–318.
It checks for a premature closing parenthesis, evaluates expr() and
uses the restored stack at 97+sp() to compare the next six-bit tag
with cell 60. This probe stops before that loop and never calls a
resolved descriptor. It does not establish self-compilation.

### Native recursive argument traversal in the bootstrap

The TRAVERSAL test uses the full pinned Linux x64 bootstrap compiler
and its existing private runtime. It leaves SIG2, the direct service
specializations and the restricted scalar compiler unchanged. Both
fresh stage-two and stage-three binaries compile the same 11 fixed
programs with two one-field forms, five earlier arts and a closed root.
A separate observation build inserts a buffered snapshot immediately
after line 318 and a flush after line 526. All the original statements
run, including scan(), recursive expr(), the type test and emit().
The fixture images are compared as data and never run.

At entry the three live cells at 97+sp(), 98+sp() and 99+sp() hold
the formal fields, descriptor and remaining count. With count zero the
loop consumes no argument. Otherwise a closing parenthesis fails before
recursion. The child consumes its expression and leaves its result tag
in 60. A nested lookup can overwrite 65, 13 and 83. The parent instead
reads its stack copy after sp() has been restored. It shifts by six
times (remaining minus one), in 0..18. Cell 64 holds the entire shifted
prefix. Only its low six bits are compared with 60. Formal zero means
Int. The two declared tags are 1 and 2. Comparison result 63 fails.
Only a match emits the argument push and decrements remaining. Another
argument requires a comma. Count zero requires the closing parenthesis
before cleanup, guarded call emission and result-tag restoration.

Each fixture is at most 1024 bytes. Each recursive descent consumes
a token before its child and each successful iteration decreases a
count initially at most four. No fixture contains a recursive art,
loop or recursive body. A pending ordinary call occupies three compiler
cells, a one-field constructor one and a literal none. Depths 41 and
42 use 123 and 126 cells. At 43 the name and descriptor fit but the
remaining count would need cell 129 of the 128-slot stack. The other
fixtures have at most 17 pending four-argument calls plus a constructor.
Recursive edges in this corpus suspend a standalone expr() statement,
with one native return address and no operand temporarily pushed by
the parent. There are fewer than 50 such edges. All other active arts
are distinct in the 55-art compiler, well inside its 512-call budget.
Even charging one eight-byte temporary per byte of the 30639-byte
compiler for those distinct frames bounds the private operand stack
below 246 KiB. Runtime bridges realign the system stack separately.

The independent parser derives expected argument order, signature
prefix, descriptor, remaining count, tag, depth and pre-push PC.
GNU assembly resolves all fixture call targets and cleanup sizes.
All original compiled images fit below 4096 bytes at cell base 4096.
Trace scratch uses fresh zeroed cells 60000–60449. A count below 64
permits seven stores at 60001+7*count through 60007+7*count. The last
cell is flush scratch. A 60-event and a 64-event image fit. A 68-event
program succeeds on both unchanged stages and fails closed on the
observer before event 65. Each build replays a successful fixture
after rejection to check isolation.

All 17 malformed, arity, type, numeric and stack failures require
status 2 and zero output on all three native binaries. A separate
hosted diagnostic encodes the first failing token, depth and completed
comparisons in the abort status. Native failures expose only status
and empty output. The independent assembler checks both full compiler
blobs, permitting self references only for the pinned expr and body
definitions. The linked gate checks the toolchain-specific executable
hashes, section bytes, permissions, service ABI and branch targets
before these tests. A changed toolchain needs separate qualification.

RECUR below adds a checked recursive scanner and
stack frame transition across line 316, including restoration before
the live formal read. The full-bootstrap witness still depends on the
private runtime. It does not establish direct scalar self-compilation.

### Direct SIG2 argument scanning and restoration

RECUR extends the pinned SIG2 service path through recursive arguments.
It uses the actual compiler's bump, scan, digit, number, push, pop,
find, lookup, guard, emit and immediate writers. The source selection
in recurSource keeps the literal path, ordinary name push, opening
parenthesis and scan, lines 309–331 verbatim, closing scan and final
pop. Only the selected ordinary call path can recurse. The fixed
entry requires the root token to match the snapshot key and requires
EOF on return. The native Runelle pass specializes 283 service and
trap sites in the 7078-byte slice. The direct executable needs no
libc or C service adapter. Its pass and seed still use the existing
private bootstrap. The original SIG1, SIG2 and full traversal tests
remain separate.

The first 32 bytes use the same SIG2 header, including two canonical
signatures, declared result tags, ready mask, f/g keys and h miss.
The next word is the source length in 0..128, followed by exactly 128
source bytes with zero padding. An excess byte rejects the frame.
The scanner reads a private copy, returns -1 at exhaustion and checks
the original compiler byte count. The adapter starts one slot below
the supplied name depth so the source itself pushes the root name.
It fixes the two opaque descriptors to PC 11 and PC 22 with result
tags in the high byte. Data emission starts at PC 32. Neither target
denotes an executable function in this test.

A 2944-byte zeroed invocation frame contains input through offset 164,
private cells from 192 through 1103, the report at 1120 and a bounded
1024-byte fragment at 1904. The adapter checks each service site
against its permitted cell or computed live range. It derives table
indices only from the bounded two-entry lookup. The protected stack
floor is the initial depth minus one. Only a push can write one slot
above the current top, with depth below 128. Pop clears the live word
and cannot cross the floor. A child can overwrite 13, 65 and 83. The
parent then reads the saved fields at 97+sp() after the child's pops.
The adapter checks that three entries remain live, recomputes the
shifted prefix with count 1–4 and captures the actual state at get(64).
The original source compares the low six bits with 60, emits the push
and decrements only on success. Each report contains final depth,
result tag, byte and record counts, then 48 fixed 16-byte slots for
depth, remaining count, actual tag, token, formal fields, descriptor
and pre-push PC. The emitted bytes follow. The report stays private
until the entire call returns with balanced RSP, depth budget 512,
intact sentinel, restored floor, EOF and matching final PC.

Each descent consumes input before the recursive call, suspends no
binary operand at line 316 and reserves three cells. Each successful
iteration consumes one of at most four arguments. A chain of 42 calls
fits from depth 3 and fails from depth 4. A 43rd opening also fails
before the missing suffix in a 128-byte control. At most 43 pending
expr frames plus 24 distinct nonrecursive arts are live. Even charging
six eight-byte words per active art for return and pending operands
(the selected expressions have fewer than six nested pending operands)
fits below the 4096-byte sentinel. Stack exhaustion here concerns the
128 compiler slots. No user-defined recursive function runs.

Each build checks 15 independent parser and GNU assembler results plus
their replay, 25 source faults, 34 framing and state refusals, and 286
malformed lowerings. Signed extrema, nested calls in successive
positions, nullary results, record tags 1 and 32, whitespace, bad
arity, type order, unknown names and stale state are covered. A hosted
initializer runs the same selected source and reports the first token
and depth on failure. Native refusals require status 2 and empty output.
They do not expose a diagnostic token. All 876 damaged report variants
and every generated fragment stay data. The independent assembler,
object, linked bytes, direct target checks and ELF gates precede native
fixture execution.

LIVE below replaces the fixed two-entry declaration
snapshot with checked live declarations and actual body offsets.
Constructors, variable references, intrinsic dispatch and field selection
remain outside this slice. This evidence does not establish full scalar
self-compilation.

### Direct live Int declarations and entry fixup

LIVE extends the direct recursive path with the actual bootstrap scanner,
slot(), formal(), params(), finish() and declaration and entry statements.
The separate RECUR executable keeps its original text hash. LIVE consumes
a private LIV1 frame with a four-byte magic, a little-endian source length
and 256 bytes of source with zero padding. It takes no names, signatures,
offsets, instructions or addresses from a side table. The PC, symbol count,
formal count, stack and completion count all start at zero.

The closed corpus uses the system header, one or two ordinary arts with
zero through four Int formals and an Int result, then a top-level return.
A body contains only a return with a signed literal or ordinary call.
The direct source retains the compiler's reserved-name and duplicate
checks. The named-type branch refuses input. The actual formal loop
writes name tokens in 84–87 and Int tags in 66–69. slot() searches only
the current parameter prefix. params() clears its counters each time.
The six-bit tags are all zero here, so the packed word equals the arity.
The source emits the real prologue when needed and finish() emits the
matching frame cleanup and RET 8*n, or plain RET for a nullary art.
These tests do not yet load formal values in the body.

For each declaration the source stores the name at 300+i and the
current PC at 1400+i before incrementing 11. It subsequently stores
the signature at 2500+i. The adapter maps just those two slots per
column and checks the expected index, token, current emitted length
and arity. The current declaration can be found by name, but the
descriptor read requires a completed body. Completion advances only
at the final reset in finish(). This additional restricted-profile
check rejects self-calls that the original bootstrap permits. A forward
or unknown name fails lookup. Nested arguments use the existing RECUR
stack and comparison checks, with the actual descriptor PC in each
record. On return both the frame floor and the formal count must be zero.

The first 11 bytes initialize depth and reserve the entry jump. A
separate check allows only its four consecutive displacement bytes at
offsets 7–10 to be overwritten, once, with a displacement equal to the
current PC minus 11. All other emission appends within 1024 bytes. The
3136-byte invocation frame holds the input and excess-byte check below
320, cells through 1231, the table at 1248, trace header at 1280 and
image at 2064. The first 32 report bytes contain the name, offset and
signature columns, completed count and fixup byte count. The original
RECUR report follows. Its 48-event limit, 128 compiler slots, guarded
calls and empty-output abort contract remain in effect. Only expr()
recurses, with no pending parent operand. The independent assembly
has at most four pending operands. Even 43 recursive levels plus the
other 35 distinct arts at six words per frame fit below the sentinel.

Each fresh build checks 14 complete images and their replay. A separate
parser derives the ordered table and expected comparison records from
source. GNU assembly resolves calls and the entry target, and the
unchanged hosted bootstrap must emit identical bytes. The direct pass
specializes 522 sites in the 13228-byte slice. All 525 malformed
lowerings and 992 mutated reports stay outside execution. Only the
verified compiler runs on the new fixtures. The images it produces
remain data.

The 42 native refusals cover 22 shared invalid sources, eight additional
profile exclusions and 12 malformed frames. They include 42 versus 43
pending calls, 48 versus 50 comparison events and images either side
of the byte limit. Native failures require status 2 with empty output.
Seven hosted diagnostics additionally check the first token and depth.
LOADS below adds actual parameter references via slot() and
param() within this same live scope. Named types, local bindings and
general statements are not supported by this path. The bootstrap seed
and lowering pass still require their existing toolchain.

### Direct formal value loads and checked fixture execution

LOADS is a separate LIV2 profile. It keeps the 264-byte source frame,
two live Int declarations, four-formal limit and all other LIVE bounds.
Reassembling LIVE and RECUR retains both historical text hashes. The
source moves slot() before expr() and selects the Int branch of param()
from bootstrap/compiler.runelle lines 235–244. Without a following
opening parenthesis, the token saved on the compiler stack is a value
reference. Functions with local statements and named types are still
excluded, so only the formal branch of value() is reachable here.

slot() searches the active prefix of cells 84–87. For formal i counted
from zero in a list of n, it sets cell 82 to n minus i. A miss aborts.
param() reads cell 66+i and requires Int. The adapter checks the live
declaration index, arity, name at the current stack top and zero type
tag before permitting this read. It independently checks the emitted
displacement. Left-to-right argument pushes place the last argument
at RBP+16 after the return address and saved RBP. Thus the four
possible signed Int32 loads use byte offsets 16, 24, 32 and 40.
finish() still clears the active count and emits callee cleanup.
A new declaration can reuse a name. In f(f) the call and argument
resolve separately when the earlier function and the current formal
are both named f. Duplicate formals, local shadowing, undeclared names
and references after scope exit are refused.

For each fresh build the compiler must return 19 exact reports and
replay them after the refusals. The independent parser resolves values
from an ordered formal list and evaluates calls in source order. It
tracks argument pushes, return addresses and frame saves. A depth of
42 nested source calls in the identity fixture still evaluates the
inner call before entering its parent. The maximum live runtime stack
across all 19 images is 80 bytes. The linked witness places a sentinel
at 104 bytes and checks restored RSP, RBP, service base and depth 512.

Only the first 19 exact reports can reach the execution gate. The
ordered image digest is pinned. Both the hosted bootstrap and GNU
assembler must match each image. Before execution the existing Linux
x64 witness verifies the object, linked bytes and segments, direct
targets, depth guards and trap sites. Disassembly must match the
expected formal reads, return instructions and cleanup. All 19 signed
results must match the source evaluator, including both Int32 extrema,
all ten positions for arities one through four, permutation, repetition
and nested calls that retain earlier arguments.

Each build requires 52 native status-2 refusals with empty output
(32 shared source failures, seven narrower exclusions and 13 frame
controls) and 544 malformed lowerings. Twelve first-fault token and
depth checks are hosted only. All 885 modified reports stay data.
This subset has no arithmetic in the generated bodies. No new runtime
overflow or depth trap is claimed.

### Live local bindings and lexical cleanup

SCOPED adds the immutable bind arm of stmt(), body()'s saved floor,
local(), value() and leave() from bootstrap/compiler.runelle to LOADS.
LIV3 keeps the same 256-byte source limit and restricts each art to one
function scope with a final return. Initializers and returns may read
signed literals, live Int parameters, earlier bindings and completed
earlier functions, including nested calls. The closed fixtures use one
or two arts with at most four Int formals each. A call must resolve to
a completed declaration even if a value has the same spelling.

The pending name occupies one of the 128 compiler stack entries.
The compiler refuses a seventeenth live binding, a duplicate local or
a collision with a formal before evaluating the initializer. A new
name becomes visible only after its initializer and scalar check.
The pinned backward search tries live locals first, then param().
Each read uses a one-based slot k with displacement -8*k from RBP.
The signed byte reaches -128 at slot 16. For an art without formals
the first initializer runs before the frame pointer is saved.
Each binding pushes RAX. After computing the return value, leave()
pops RCX once per local, preserving EAX, then restores RBP if there
are no formals. Otherwise finish() restores RBP and drops the arguments.

The 3216-byte private frame adds sixteen zeroed token words at offsets
3136–3199 and an active-scope flag at 3200. Only the pinned sites may
access cells 3700–3715 and the floor at 3800. The adapter checks the
live index, pending name, encoded displacement and exact count changes.
Each release clears the corresponding token. A zero count and closed
scope are required before publication. A later art can reuse a released
name but cannot read the previous art's local.

Each fresh build verifies 644 service sites, 647 malformed lowerings,
30 compiler traces (15 images plus replay) and 66 empty-output refusals.
The refusals include 45 shared source errors, seven profile exclusions
and 14 framing controls. The 23 first-fault token and compiler stack
observations are hosted only. Native refusals expose status 2 and zero
bytes. All 971 mutated reports stay data.

The full hosted compiler and independent GNU assembly must agree with
each emitted image. Thirteen fixed images also pass the pinned digest,
object, linked text, disassembly, call target, frame and cleanup gates.
Their signed returns must match independent source evaluation, including
Int32 extrema, nested calls and the nine-local 96-byte stack boundary.
The 15- and 16-local images exceed that runtime cap and stay data.
This scope excludes nested statement branches and loops. Their saved
floors at nonzero compiler stack depths still require separate proof.
The bootstrap compiler remains a dependency.

### One level of nested lexical scopes

The private BLOCK profile (LIV4) extends SCOPED with one statement
if/else per function. It uses save(), hole(), fix() and the recursive
if path of body() from bootstrap/compiler.runelle lines 80–87 and
382–404. The native bootstrap compiles this source slice, then its
native Runelle lowering pass specializes 713 service sites. Both
stage outputs must match before linking. No fixture supplies a local
table, scope depth, branch plan or code offset.

The condition runs with two compiler stack entries, the saved PC and
the if token. The conditional jump pushes its reserved field as a
third entry. The first arm saves its local count in logical cell 3803.
After leave(), the compiler emits an unconditional jump, fixes the
conditional jump and drops all three entries. The else arm runs with
only the new jump field on the stack and saves its count at 3801.
Its leave() precedes the second fix. The enclosing scope still owns
the zero floor at 3800. Both arms must compile even when the condition
is a literal. Runtime executes one arm and resumes after the join.

The private 3232-byte frame adds a phase, two reserved positions,
the nested local count and stack depth at entry, and a byte counter
at offsets 3204–3227. The adapter checks the JE and JMP opcodes,
the saved top, zero placeholders and forward displacement to the
current PC. Only four consecutive writes per field may replace
existing bytes, in addition to the separately checked entry patch.
The compiler must release locals back to the saved count before
each fix. Shadowing a live formal or local fails before evaluating
the initializer. A name released by leave() can be reused in the
other arm or after the join. A reference to the released value fails.

For each fresh build, the unmodified hosted compiler and independent
GNU assembly check 15 full images. The independent parser tracks slot
displacements, call argument depths, cleanup and both branch targets.
The 13 executable fixtures cover both outcomes, including empty arms,
outer locals, sibling name reuse, parameterless frame setup and earlier
calls. They require the same linked text, disassembly, stack sentinel
and return checks as SCOPED. The 15- and 16-live-local cases exceed
the 96-byte runtime cap and stay data. A seventeenth binding fails.

Each build requires 30 traces with replay, 85 status-2 refusals with
empty output (59 shared source errors, 11 profile exclusions and
15 framing controls), and 716 invalid lowerings. All 893 single-byte
mutations of a sample record, including its frame and jump offsets,
stay data. The 37 token and depth diagnostics are hosted only.
Native first-fault evidence is limited to refusal without publication.
Another if in either arm, a second sequential if and while remain
excluded. Further nesting requires separately bounded outstanding
patch pairs and live floors. This still uses the bootstrap compiler.

### Two sequential branch scopes

PAIR (private LIV5) uses the exact BLOCK compiler and Runelle lowering
pass. The pinned body() already loops over statements. The new linked
adapter permits a second statement if/else in each function only after
the first has completed both patches, returned to compiler stack depth
zero and cleared its nested scope and byte counter. The original LIV4
adapter continues to refuse the adjacent pair fixture.

The adapter reads the first join from its checked JMP field and verifies
that the current PC is at or beyond it. The last word of the existing
3232-byte frame at offset 3228 records that join until finish(). The
old fields are cleared before the second condition. Its fresh JE field
must be beyond the first join and its JMP field must follow the entire
JE field. The existing per-byte checks and independent targets still
apply to each patch. A third statement, deeper branches in either arm
and while fail closed. A function boundary clears both fields and the
prior join. This preserves the source, compiler stack, local, output,
fuel and execution stack limits.

The source oracle evaluates conditions in order and keeps enclosing
bindings between statements. Only the selected arm sees its private
copy of the live values. Both arms must be well formed. The fixtures
exercise all four outcome combinations, empty arms, calls in conditions,
parameterless frames, a new enclosing binding between the statements,
two functions with separate pairs and reuse of released names.
A live shadow, duplicate, missing name or a read of a previous arm's
local fails. The independent assembler assigns separate labels and
the disassembly check requires each exact ordered target.

Each build checks both adapter layouts against the same 713 service
sites and tests the shared pass against 716 malformed lowerings once.
The 11 additional complete images must match the hosted compiler and
GNU assembly before linked execution. They produce 22 traces with
replay and 100 empty refusals (70 shared errors, 14 profile exclusions
and 16 frame controls). The 48 detailed first-fault checks are hosted
only. All 288 malformed fixup controls, including cross-statement
target swaps, and 1019 single-byte report mutations stay data.
The report check binds the bytes to the exact fixture, since changing
one literal can produce another otherwise valid fixture.

### Bounded sequential branches

SERIES (private LIV6) qualifies zero through eight independent statement
if/else branches per function. A checked inventory of top-level if
tokens in the pinned bootstrap finds 55 functions. Only binary() and
decl() reach eight, with eight and fifteen respectively. This motivates
the bound and does not imply those functions compile in this subset.
The original BLOCK and PAIR layouts and refusal sets remain pinned.

The Runelle body() and lowering pass are unchanged. Sequential branches
need one outstanding conditional and unconditional field pair. No
per-statement fixup array is needed. The last four bytes of the existing
3232-byte frame hold two unsigned 16-bit values, the previous join PC
at 3228 and the completed count at 3230. The output bound of 1024 and
branch bound of eight fit without truncation. After both arms have
released their locals and the last displacement byte has been checked,
the adapter reconstructs the end target. It must equal the output PC
and strictly advance the saved join before the count increments.
The next save checks the count, rechecks that target from the prior
field and requires zero compiler stack depth, scope level, saved floor
and patch progress. Only then are the two field positions reused.
Function exit clears both halves. Earlier live bindings survive each
join, while names released by either arm can be reused. Source, stack,
fuel and output limits are unchanged.

Each fresh build checks 16 complete hosted and independently assembled
images, 16 linked native returns and 32 compiler traces with replay.
The corpus exercises each count through eight, alternating arm-local
bindings, earlier calls, interleaved outer bindings, eight branches
followed by three in another function, a 256-byte source frame payload
and an exact 1024-byte image. Its 1026-byte counterpart is refused.
All 114 refusals require status 2 and empty output, including 78 shared
source errors, 19 profile exclusions and 17 frame controls. The 56
detailed first-fault checks are hosted only. All 1068 malformed fixup
controls and 984 changed reports stay data. The three linked layouts
share the same 713 verified service sites and 716 lowering refusals.
Nine and ten branches, a branch within an arm, and while remain
excluded. Nested branches would need separate pending fields and
scope floors for each active level. The bootstrap remains a dependency.

### Two active branch levels

The LIV7 adapter (DEEP) retains the eight-statement budget per
function. It counts both arms at compile time. Each arm may contain
sequential branches but a third active level is refused. The pinned
Runelle body() already calls itself. Its source, compiler output and
lowering pass remain unchanged. Four nested fixtures refused by LIV6
are now positive cases in LIV7. The earlier layouts stay pinned.

One suspended parent uses bytes 3088–3115 of the existing 3232-byte
private frame. The output buffer ends at 3088 exclusive and local
name storage starts at 3136. The adapter saves the phase, two field
positions, lexical floor, parent stack depth, live count and previous
join. The completed count remains shared. Before admitting a child,
the adapter reserves one completion for its parent and checks that
the parent field is still at the stack top. No child can suspend a
second parent.

The first arm adds three compiler entries and the other adds one.
The inner condition runs at parent depth plus two. The inner arms
therefore save their floors at logical cells 3806 or 3804 in an outer
then arm, and 3804 or 3802 in an outer else arm. Those reused indices
are never simultaneously active. The inner JMP must finish its four
checked writes and restore the live count and stack depth. Only then
does the adapter restore the outer fields, verify the outstanding
zero placeholder against the actual top and clear the saved state.
Separate join checks allow an inner else and its parent to finish
at the same PC. An independent walk of the emitted control targets
checks that both children fit inside each matching JE/JMP interval.

Each fresh build checks 23 complete images against hosted compilation
and independent assembly, with 46 compiler traces including replay.
Twenty-one pass the linked execution gate. The 15- and 16-local cases
stay data under the existing 96-byte runtime cap. The nested binding
case with 40 unary calls consumes six branch entries, one pending
binding, 120 argument entries and one formal name. This fills the
128-entry compiler stack. A 41st call fails. Cases also include
earlier-function calls in conditions, both arms, released name reuse,
the full 1024-byte output and the shared eight-branch boundary.

All 134 native refusals require exit 2 and empty output (90 shared
source errors, 26 restricted profile exclusions and 18 frame controls).
The 68 detailed first-fault observations remain hosted only. All 936
invalid fixup controls and 1061 report mutations stay data. The same
713 service sites and 716 shared lowering refusals cover the four
layouts. Loops, deeper nesting and general compiler services remain
outside this slice. Native stage reproduction still needs the seed.

### Taken-iteration budget for scanner traversal

The bootstrap scanner uses while, including the loop over space() at
bootstrap/compiler.runelle line 30. The scalar repeat in version 4
requires a pure Int step and charges expression visits. It cannot
perform bump() or express a shared budget on taken while iterations.
The separate optional bootstrap directive system limit N (lines
494–503) initializes R13D. In body() lines 385–394 the condition and
false jump precede tick() (lines 134–140). A true condition decrements
R13D. A negative result traps with status 6 before the body. The back
edge reevaluates the condition. Calls preserve the shared budget across
returns and retain the distinct R14D call-depth checks.

tick-check.js takes bad(), ch(), bump(), space() and that while line
verbatim from the pinned compiler. A small driver calls bump(), skips
whitespace, consumes one delimiter with bump() and skips again. It
returns the final lookahead. The two calls share one limit. Empty input
and EOF still count the explicit bumps. The closed Linux harness admits
only 256 bytes per immutable snapshot, so at most 256 taken iterations
can consume whitespace. A completely blank snapshot reaches that bound.
The source budgets are 0, 1, 2, 255, 256 and 2147483647. The last checks
the legal directive maximum with bounded input. No test runs billions
of iterations. The original 65537 bump check remains in the source.

This is a new specialization of mixed-lower.runelle. Node prepares a
fixed Runelle source schedule from the hashed and independently assembled
629-byte template. The pass compares every input byte, including an
exact four-byte budget whitelist, before specializing. It converts the
12-byte R14/R13 service wrappers into direct calls with padding. The
private targets preserve both registers. The four overflow, twelve
depth and one tick traps keep the same positions and become direct
jumps. Both native stages compile the same checked pass and six scanner
sources. Node compares their bytes and supplies each unchanged native
image to the native pass. The linked pass and all six linked scanner
hashes must match across two fresh builds.

The independent tick-reference.S assembles both forms from labels.
The execution gate also checks the pinned runtime, relocations, ELF
segments, linked text, service targets, conditional exits, tick and
sole backward jump. tick-runtime.S reads exactly one private test
record with a length and terminal error bit (two little-endian u32s),
256 payload bytes and zero padding. It has no external destination
or caller-provided pointer. Only lookahead and count cells are mapped.
The signed budget, depth restoration and stack sentinel are checked.
Success publishes four words (lookahead, bump count, cursor and budget).
A simulated read failure exits 3. An exhausted true condition exits 6
even when the following read would fail. Faults publish no record.

Each build checks 192 runs against an independent two-pass cursor model,
including 108 successes, 36 simulated read failures and 48 exhaustions.
There are also 36 malformed frames, seven malformed directives per
compiler stage, and 634 refused lowerings. The latter include a changed
byte at every offset, framing errors and the valid bootstrap forms with
no budget or limit 257 outside this fixed whitelist. None of these
controls enters linking. Prior profiles and their limits are unchanged.

The pinned native bootstrap compiles these scanner sources.

### Optional budget in the native declaration compiler

LIV8 includes the optional directive from bootstrap/compiler.runelle
lines 494–503 verbatim in the restricted Runelle compiler. Its native
pass reuses the first 672 unchanged service sites from BLOCK and checks
the suffix against header-sites.inc. The 18284-byte compiler has 730
service sites. Both native stages must reproduce the compiler and pass.
Earlier versions retain their own source hashes and entry layouts.

After system, limit requires whitespace, unsigned decimal digits in
0–2147483647 and whitespace before the declaration. Leading zeroes
are legal. An explicit zero still emits 41 bd and four little-endian
bytes for R13D. Cell 18 records presence before emission. Cell 19
holds the entry displacement position after the checked depth prefix
and jump opcode. The only valid positions are 7 without the directive
and 13 with it. The four ordered writes must cover that reservation
and encode the exact positive difference from its end to the root.
The 256-byte source and 1024-byte image bounds stay fixed. Adding the
header to a full 1024-byte image is a private refusal even though the
hosted compiler can emit the 1030 bytes.

The independent decimal model and GNU assembler check complete images
against the hosted compiler and the native declaration traces. The
linked witness verifies the entry, calls, branch destinations, depth,
stack and return value. With a directive it also compares R13D on
return to the verified immediate. Nested branches and calls consume
no ticks. Each build checks 28 successful traces, 154 empty refusals,
733 malformed lowerings and 14 linked results. The 85 first-fault
token and stack observations are hosted diagnostics only. The 1067
damaged record variants and 228 invalid fixups remain data.

LIV8 still refuses while. The separate LIV9 slice below keeps the
header machinery and selects the loop arm instead of the if arm.

### One budgeted loop in the restricted native declaration compiler

The fixed LIV9 family uses the following bootstrap source shape.

    system limit 2 art f(a:Int)->Int{
      while a{bind x=a bind y=x}
      bind x=a return x
    }return f(1)

The pinned source supplies tick() and the while path through body(),
including save(), hole(), leave(), the signed back edge and fix().
Two native stages must reproduce the 18649-byte compiler and its
Runelle service lowering pass. The private adapter requires an explicit
budget up to 256, the existing scanner fixture ceiling. A second or
nested loop fails even if the first would never run. The 256-byte
source, 1024-byte output, 128-entry compiler stack and depth limit of
512 are unchanged. Only the exact fixed family passes the execution
gate. LIV8 keeps its original optional directive and full Int range.

The adapter saves the head in one previously unused word at byte 3116
of the private frame, below the local names at 3136. It checks the
three live compiler stack entries for the head, while token and exit
field. After the two locals leave scope, E9 precedes a four-byte
append of head minus the PC after that field. The adapter checks the
negative displacement against the saved head before fixing the exit.
fix() reads the field while all three entries are live, pops it and
writes the exact forward displacement in order. Two pops restore
the outer stack. The following binding reuses the released name x.

The independent assembler resolves the head at 21, false exit at 61
and root at 73. In these 102-byte images the back edge at 56 encodes
-40. The false path preserves R13D. Every taken path decrements R13D
before the first binding. The condition is immutable, so nonzero
inputs complete exactly the budgeted number of bodies before the
next tick traps. This follows from the checked control flow. The
runtime observes the trap at return PC 46, R13D equal to -1, R14D
equal to 511, restored body slots, a 40-byte stack distance and no
output. The two live bindings peak at 48 bytes. No counter or tracing
service is added to the generated program.

Each build checks 30 traces and 28 empty refusals, plus 751 malformed
lowerings. Budgets 0, 1, 2, 255 and 256 paired with 0, 1 and Int
minimum give five normal returns and ten status-6 traps. Complete
hosted and GNU assembly bytes, the linked image, control targets,
stack accesses and private ABI are checked before execution. The 45
bad displacement cases and 102 byte mutations stay data.

### Changing the loop condition through private compiler cells

LST1 extends the restricted loop compiler with a closed family of
bootstrap system programs. For example, this fixture takes the back
edge twice and returns 2 with zero ticks left.

    system limit 2 art f()->Int{
      put(0,2) put(2,0)
      while get(0){
        put(0,sub(get(0),1))
        put(2,add(get(2),1))
      }
      return get(2)
    }return f()

Cell 0 holds a synthetic byte countdown. Cell 2 uses the count update
from bump(). The pinned compiler supplies check(), hold(), load(),
the selected binary() arms, get emission and the expression statement
path. The restricted Runelle compiler itself requires a nonnegative
literal index equal to 0 or 2 before emitting the service call. It
refuses computed indices, read, write and unsupported operations.
Public bindings remain immutable. This proof does not consume input
bytes or advance a scanner cursor.

Both native stages reproduce the 21714-byte compiler. The first 275
and last 373 service sites reuse the LIV9 schedule with the suffix
shifted by 3065 bytes. The pass omits redundant consecutive writes of
the same site kind to cell 7, which bind() only reads. This keeps the
pass at 57061 bytes within the bootstrap output span starting at cell
4096. The pass uses disjoint source and output spans beginning at
cells 64 and 24000, both inside the existing 65536-cell store.

The native compiler writes a record with a complete 290-byte image.
Each image must match the pinned hosted compiler, independent GNU
assembly and family digest. Before execution the harness checks the
runtime hash, object, linked ELF, relocations, control destinations,
service sites and syscall locations. It excludes all 290 one-byte
mutations of the first image. Each execution starts in a fresh process
with no stdin and a cleared private frame. The only populated service
slots are get, put and trap. The harness checks call-site identity,
cell order, stack depth, saved registers and exact state transitions.
There are no caller-provided addresses.

The private envelope uses budgets 0–256, byte values 0–255 and
counts 0–258, the last matching the scanner fixture's two extra
bumps. A false test leaves the budget unchanged. A true test ticks
before either update. Exhaustion exits 6, even when the count is
already 258. With a tick left, exceeding 258 exits 2 at the count
store. This is a private capacity refusal. The full bootstrap's
65537 check and EOF handling are outside this fixture. Checked signed
arithmetic guards are verified in the assembled bytes. The envelope
makes signed overflow unreachable. A fault publishes nothing, while
success publishes the final byte, count and remaining budget.

Each build checks 32 native traces including a replay after 34 empty
refusals, 870 malformed lowerings and 16 linked executions. Eight exit
normally, five exhaust the budget and three reach the count cap. The
six out-of-envelope seeds are rejected by the model before linking.
The largest successful countdown performs 255 updates. The separate
scanner proof still owns actual reads and simulated I/O faults.

### Snapshot reads through the restricted native compiler

LST2 adds the read arm of bootstrap/compiler.runelle line 308 to
LST1. It emits the original limited service ABI, saving R14 and R13
and restoring them in reverse order. The Runelle compiler and its
service lowering pass are 22018 and 57853 bytes. The read arm adds
12 service sites and shifts the ordinary call suffix by 304 bytes.
The old declaration profiles retain their own schedules and hashes.

The following fixed driver uses the actual read and count statements
from bump() at lines 5–7 and its return at lines 9–10. Its only other
declaration is the traversal helper. The full compiler's line 8 guard
needs lt, bad() and a conditional. The private 256-byte snapshot and
two EOF observations bound the count to 258, below that guard.

    system limit 2
    art bump()->Int {
      put(0,read())
      put(2,add(get(2),1))
      return 0
    }
    art f()->Int{bump() while add(get(0),1){bump()}bump() return get(0)}
    return f()

Each execution gets a separate immutable snapshot in a read-only,
non-executable ELF segment at 0x402000. It contains a little-endian
length, a terminal error flag (both u32) and 256 zero-padded bytes.
The harness accepts no stdin and installs no write service. It checks
the frame, service and caller return sites, call depth, saved registers,
stack sentinel and order of the lookahead and count stores. Each byte
stored is compared back to the snapshot using the previous bump count.
The compiler input frame is separate from this program data.

The first read is free. The condition adds one to the unsigned byte
or signed EOF sentinel. Thus both NUL and 255 take the loop and only
-1 exits. Each real byte costs one tick before the next bump. If the
budget is short, status 6 precedes any pending read error. Otherwise
a terminal error returns status 3 before either store. Faults publish
nothing. Ordinary EOF stores -1 without advancing the cursor. A final
bump repeats that observation and increments the count a second time.
The result is four signed words for lookahead, count, cursor and fuel.

Seven budgets from 0 through 256, nine fixed payloads (including all
byte values) and two terminal modes give 126 native runs per build.
The independent length model expects 37 normal returns, 37 simulated
I/O errors and 52 exhaustions. Each build also checks 14 compiler
traces, 21 empty refusals and 882 malformed lowerings. All 299 changed
image bytes and eight damaged snapshot cases are rejected as data.
Before execution each 299-byte image must agree with the hosted
compiler, GNU assembly and the pinned family digest. The gate checks
relocations, separate segment permissions and contents, linked jumps,
calls, service slots, runtime bytes and syscall sites.

This driver traverses to EOF. It does not yet implement scan()'s
whitespace predicate, token recognition or the full bump() guard.
Those require comparison emission, conditional and loop composition,
the original error path and a larger set of checked helper declarations.
The earlier scanner proof stays independent. Public bindings and
production entry points remain unchanged.

### Complete bump guard through the restricted native compiler

LST3 compiles the exact definitions of bad() and bump() from
bootstrap/compiler.runelle lines 2 and 5–10, with system limit 0
or 256 and a top-level return bump(). Both declaration slots are
occupied. The 22260-byte Runelle compiler uses the if arm, signed
lt and the existing read, put and get operations. Its abort arm
admits only literal 2. The 57821-byte lowering pass specializes
883 sites. The entry reservation requires an explicit limit in
0–256 even though there is no loop head in these two functions.

The harness owns a 268-byte read-only snapshot of the unread suffix.
Three little-endian u32 words give its length, pending terminal error
flag and count of completed bumps. The remaining 256 bytes have zero
padding. The count is a synthetic checkpoint for one call. This tests
the exact limit without materializing a 65538-byte input. The suffix
cursor starts at zero. No caller addresses, stdin or write service
are available to the image.

A terminal error on an empty suffix exits with status 3 before either
store, even at count 65537. Otherwise the read delivers an unsigned
byte or EOF (-1). Only a byte advances the cursor. The first store
updates cell 0. The checked increment then writes cell 2, and lt
reads that updated count. Exactly 65537 succeeds. At 65538 the call
to bad() aborts with status 2. Both faults leave stdout empty. A
successful bump returns zero with the original budget and restored
depth. The harness checks service PCs, phases, saved registers,
stack depths and the stack sentinel, and reports lookahead, count,
cursor and remaining budget. Only a taken loop would spend a tick.

The hosted compiler and independent GNU assembly must agree on both
236-byte images. Each native build verifies the resulting records,
linked text, snapshot, segment permissions, dispatch slots and branch
targets. Five starting counts (0, 1, 65535, 65536 and 65537), five
suffixes and two terminal modes at each budget give 72 returns, 18
guard faults and 10 read errors. There are four compiler traces with
reset, 23 empty refusals, 886 invalid lowering controls, 236 static
image mutations and ten damaged snapshots. No damaged image runs.

The original LST2 traversal remains a separate fuel test. The full
hosted compiler accepts ch() and space() with a main declaration.
Direct top-level return space() fails because numarg() records Bool
arithmetic in cell 71 and the top-level return checks that marker.
LST3 refuses the main fixture. Actual whitespace skipping still needs
eq, checked main entry and more declarations, and composition of the
guard with the budgeted while arm. Token recognition also needs the
token cell, classification and suffix accumulation. Neither the
standalone scanner witnesses nor these profiles compile the compiler
itself.

### Equality and named entry for the whitespace predicate

LST4 compiles these three fixed declarations under explicit limits 0
and 256. The first two are lines 3 and 13 of bootstrap/compiler.runelle.

    system limit 0
    art ch()->Int { return get(0) }
    art space()->Int { return add(add(eq(ch(),32),eq(ch(),9)),add(eq(ch(),13),eq(ch(),10))) }
    art main()->Int { put(0,read()) return space() }

The restricted compiler uses the original eq arm at line 159. It
compares two 32-bit operands, zero-extends the equality flag to 0
or 1 and marks the result with Bool tag 63. The checked add operations
consume those flags in source order and produce an Int. numarg() marks
cell 71. The named entry uses lines 518–519, which allow this compiler
pattern. The top-level expression entry is unavailable in LST4.

The 22017-byte compiler and 57287-byte lowering pass share the first
863 service positions with LST3. In the existing 3232-byte frame,
the expression stack ends at exclusive offset 1232. Three names,
three offsets and three signatures occupy bytes 1232–1267, followed
by the finished count and patch count. Four padding bytes precede the
unchanged report at 1280. The entry patch rechecks the nullary main
token (427566), completed slot, code extent and displacement from PC
17. The fixed scanner declarations start at PCs 17, 37 and 245.
Single-slot signed Int32 comparisons and a two-slot program with main
first check zero displacement. Those seven images stay data.

Each build compares nine images and their reports before and after
31 empty refusals. GNU assembly and the hosted compiler must agree.
All 1135 single-byte mutations of one complete report and image,
four damaged snapshots and 877 malformed lowering controls remain
outside execution. Only the two 303-byte predicate images pass the
closed linker gate. The harness checks the read and store before
the four ordered lookahead loads, their return addresses and saved
operands, depth restoration, stack sentinel and unchanged budget.
No loop tick occurs. EOF stores -1. Empty input with a pending error
exits 3 before the store. A real byte precedes any pending error.

The 278 runs per build include every byte at budget 0, whitespace
neighbors at 256 and terminal and maximum-length cases at both.
Only tab, LF, CR and space match. This classifies one lookahead.
Skipping a run still requires combining the guarded bump, equality
and signed comparison, and the budgeted while path. The unmodified
helper graph needs at least bad, ch, bump, space and a driver, plus
room beyond this profile's 256-byte source frame. Token storage and
suffix recognition remain separate work.

### Native whitespace skipping with the pinned bump guard

LST5 compiles bad, ch, bump and space verbatim from lines 2, 3,
5–10 and 13 of bootstrap/compiler.runelle. The fixed driver calls
bump once, uses the exact loop from scan at line 30 and returns ch.

    art main()->Int { bump()
      while space() { bump() }
    return ch() }

The restricted Runelle compiler retains both comparison arms, the
complete body routine, the tick and both fixup paths. Only expression
statements are needed. Its 22123-byte output has 883 service sites.
The 58181-byte lowering pass fits the existing 61440-byte ceiling.
The native adapter checks the five names and nullary signatures, a
completed guard in bump and exactly one loop in main. It checks the
signed back edge against the saved loop head before fixing the exit.
Every candidate record must then match the independent reference.
Only five pinned images with budget immediates 0, 1, 4, 255 and 256
are eligible for the shared linker.

At the largest budget the exact source occupies 349 ASCII bytes.
The little-endian length follows the four-byte LST5 tag. The complete
357-byte frame and one excess-byte check fit below offset 368. The
private runtime snapshot remains separate and holds up to 256 bytes.
The 3312-byte compiler frame has these half-open ranges.

| Bytes | Purpose |
| --- | --- |
| 368–1280 | 100 compiler cells and the original 128 stack entries |
| 1280–1360 | Five names, PCs and signatures, two counters and padding |
| 1360–2144 | Report header and 48 bounded observation slots |
| 2144–3168 | Generated code data, capped at 1024 bytes |
| 3168–3216 | Reserved branch state, loop head and guard completion |
| 3216–3312 | Local slots and checked control state |

Assembler assertions check non-overlap and alignment. The source
length is compared unsigned before padding scans or indexed reads.
The source frame, expression stack, declaration table, generated
image and runtime byte cursor have independent bounds. The output
record contains 864 bytes of metadata and a 557-byte image. The
named entry jumps to PC 441. The backward jump at 529 targets 463,
the exit is 534 and the tick at 493 precedes the next bump.

Each build compares six source records, including lengths 347,
348 and 349, with the hosted compiler and independent GNU assembly
before and after 29 empty refusals. These include a 350-byte source,
four and six declarations, wrong names, missing guard, duplicate loop,
invalid limits and malformed inputs. All 1421 single-byte record
mutations and four damaged snapshots stay outside the linker. The
verified lowering pass also refuses 886 damaged compiler inputs.

The first read is free. Only space, tab, CR and LF take the loop.
Each consumes a tick before the next read. A terminal error precedes
either store. EOF stores -1 and increments the count without moving
the cursor. Successful runs report lookahead, count, cursor and fuel.
The harness checks the service sequence, all four lookahead loads,
saved registers, pending operand positions, call depth and stack
restoration. It accepts no stdin or caller-provided addresses and
installs no write service. Per build, 15 fixed suffixes in two terminal
modes at five budgets yield 91 successes, 17 read errors and 42 fuel
traps. With 256 whitespace bytes, 255 ticks exhaust before the last
read. With 256 ticks the pending terminal outcome is observed.

This is the whitespace prefix of scan. Token recognition still needs
the token cell and tok(), the classification and suffix helpers and
a separately checked source and declaration layout for that closure.
The public language and host capabilities remain unchanged.

### Native byte classification after whitespace

Run the focused Linux x64 test from the trusted checkout root with
`node --max-old-space-size=256 compiler/experimental/linux-x64.test.js --bridge-classify`.
It rebuilds the pinned stages twice and compares all 95 raw and linked
programs. It also checks the ordered hashes of all 94 earlier linked
programs through `f8cddaa`. The focused run exercises the five-declaration
whitespace driver, the six-declaration classifier and token cell. Use `--bridge`
for full historical replay, including the scalar executions and reader
mutation suite.

The private LST6 source frame adds exactly one nullary declaration to
LST5. The ordered names are bad, ch, bump, space, alpha or digit, and
main. Each driver takes the original classifier from compiler.runelle
and calls it after the existing budgeted whitespace loop. The compiler
includes the original binary arm for token 67268. It evaluates both
Int operands in order, restores the saved left operand and emits
`21 d0` for the bitwise intersection of the two 32-bit patterns.
There is no arithmetic overflow trap for this operation. Signed lt
still produces a canonical zero or one. No additional effect is needed.

At limit 256 the digit driver occupies 410 ASCII bytes and alpha takes
411. The eight-byte header and excess-byte check end before offset 432.
The 100 private cells and 128 stack words end at 1344. Three six-word
arrays and two four-byte counters end at 1424. The report precedes the
unchanged 1024-byte image area at 2208 in a 3376-byte private frame.
Assembly assertions enforce separation. The distinct read-only runtime
snapshot still holds at most 256 bytes. Its first read is free and each
whitespace byte costs one tick before the next read. Exhaustion prevents
a pending terminal error. EOF presents -1 to both classifiers.

Per build the native pass checks 890 sites and refuses 893 corrupt
lowerings. Four budgets per classifier and six signed mask controls
give 14 fixed images. Independent GNU assembly and the hosted compiler
must agree with the complete native output before linking. Each image
is compiled twice around 24 empty-output rejections. All 1506 single-byte
record mutations stay outside execution. The ELF verifier pins each
image family and checks service and branch sites and linked bytes.
For single-byte inputs the harness additionally calls the verified
classifier with the original byte so all 256 values, including skipped
whitespace, reach both predicates. The harness checks both ch calls,
their saved operands, return addresses, depth, fuel and stack restoration.
The independent model checks lookahead, count, cursor, remaining fuel
and both results. Per build the 646 classifier and mask runs cover
578 successes, 20 terminal errors and 48 fuel traps.

This qualifies the lowercase and digit decisions individually. The
next dependency is the compiler-owned token cell 1, including tok()
and the initial put before suffix(). Accumulating names still needs
checked multiply and subtract, the pinned name bound and the special
suffix path. Full scan dispatch and compiler self-compilation remain open.

### Native token cell and tok()

The private TKT6 profile takes the existing six-slot compiler and
substitutes the exact nullary tok declaration for the classifier slot.
The identifier is 21227 including the 256 name offset. Only an unsigned
decimal token can enter cell(), which checks for values below two or
equal to two after checked conversion. This admits indices 0, 1 and 2.
The earlier profiles retain their original restrictions. No dynamic
index, pointer or external output service is added. Compiler services
retain their existing positions and reuse the pinned native lowering
pass. The new compiler body and linked adapter are independently pinned.

Each fixed driver performs bump and the whitespace loop, then one of
the scanner's three token stores and a call to tok(). The fixture
selects the store before compilation. The native code does not yet
choose between them. The zero case covers all lowercase letters and
digits. The byte case covers the 32 printable punctuation characters
and stops before the next bump. The EOF case stores signed -1. The
runtime owns a separately zeroed four-byte word at offset 64 in an
80-byte frame. Both the store and load require index 1, the expected
phase, service return address, stack depth and call budget. Only the
byte store evaluates ch with a pending index. Success requires the
returned value to equal the stored token. Read error or exhaustion
must precede the store and produce no output.

Each fresh build checks 12 images at budgets 0, 1, 255 and 256 with
the hosted compiler and GNU assembly. All 24 compiler records around
30 empty rejections must match. The three representative records
yield 4424 single-byte mutations rejected before linking. The native
compiler pass rejects 893 malformed lowerings. The drivers run 196
times per build, including 134 successes, 14 terminal errors and
48 tick traps. The 256-byte snapshot, 411-byte source cap and
1024-byte generated image cap are unchanged.

The next step is to select the initial store inside the compiled
scanner and qualify repeated token updates in suffix(). Checked
multiply and subtract, name limits and the special suffix path
remain outside this closure. No public mutable binding is introduced.

### Native initial token dispatch

The focused test now includes a single scanner driver for every
category. It enters bump, runs the pinned whitespace loop and takes
the actual nested tests from scan in source order. It stops each arm
after its first store and returns tok(). The same verified image
handles every byte at a given budget. Lowercase letters and digits
store zero, uppercase letters store 1 through 26 by checked subtraction,
EOF stores -1 and printable punctuation stores its byte. Other bytes
after whitespace call bad(). Neither punctuation nor uppercase consumes
its following byte at this boundary. In particular the test does not
establish the final uppercase token, suffix, or next-token cursor.

The six-slot direct adapter checks a specific guard and loop layout
and cannot encode the nested scan arms. The separate compiler in
dispatch-check.js derives from the pinned TKT6 Runelle slice. It
uses the original subtraction arm and final bootstrap output loop.
Both native stages compile this slice. It runs with the existing
private bootstrap test runtime, independently checked against hosted
compilation, GNU assembly and linked section bytes. The scanner images
it produces run with the private snapshot harness and no write slot.
This step does not extend the six-slot direct adapter.

The fixed driver adds alpha and digit to the previous six declarations.
At budget 256 it needs exactly 839 ASCII bytes and 1310 code bytes,
including 8 nullary declarations and the five nested levels reached
by a punctuation guard. Only the separate compiler slice gets these
bounds. Its read count includes the final EOF, so count 841 fails.
Before writing it checks each byte position or four-byte word range.
It requires the final size and declaration count, a restored expression
stack and EOF before serializing output. Stack capacity stays at 128,
call depth at 512 and the snapshot and budget at 256. These checks are
for the fixed corpus only. Equal-sized code is never sufficient for
execution. The independent assembler, image digest, linked control
targets, runtime digest and separate read-only data segment must agree.
The larger harness places this segment at 0x403000.

Budgets 0, 1, 255 and 256 give four images per build. The same native
compiler refuses 14 controls with empty output, including excess input,
an extra declaration, invalid cell access and both short and oversized
images. All 1310 single-byte image mutations stay outside the linker.
The 336 executions include every byte, 136 successful results, 164
invalid-byte aborts, 10 read errors and 26 tick traps. Each live
lookahead load checks the saved operands, phase, call depth and return
address. The runtime verifies the selected store and subsequent tok()
read, and faults expose no result. The next dependency is repeated
checked multiply, subtract and add in suffix(), including the name
bound and special suffix handling. Full historical replay remains
separate from the focused command.

### Complete one-token scan

The focused developer command from the trusted root is

    (ulimit -c 0 -t 480 && timeout 1150 node --max-old-space-size=256 compiler/experimental/linux-x64.test.js --bridge-scan)

It reproduces the native stages and scanner twice with a shorter
snapshot corpus. Use the separate full command below to include
the byte sweep, all terminal-mode pairs and the historical tests.

The driver uses compiler.runelle lines 2–55 verbatim, including suffix
and scan. It calls bump, scan and tok once. A ten-declaration compiler
slice adds the pinned checked multiplication arm to the dispatch
compiler. The longest input is 1448 ASCII bytes. Count 1449 permits
the terminating EOF and count 1450 rejects excess. The output must
occupy exactly 2318 bytes, with each byte checked before append and
word offsets restricted to 0 through 2314. The earlier eight- and
six-declaration profiles keep their own bounds. The compiler still
uses the private bootstrap test runtime. The new scanner image has
only read, constrained get and put, and checked trap slots.

The separate reference builds a spelling and recomputes its base-32
value. A seventh ordinary lowercase character hits the source guard
before multiplication. Even the largest permitted intermediate is
at most 33554431 times 32 plus 26, leaving room for 256. An arithmetic
overflow trap therefore fails the witness. The special prefix genera
consumes te within one taken suffix iteration and rejects a trailing
lowercase letter. The complete lowercase generate yields -2. Int maps
to 255, other valid uppercase names negate the biased token and
Generate fails the uppercase range check. A digit returns zero without
consuming the digit. Punctuation and uppercase consume their initial
byte before the next stage. Only taken whitespace and suffix iterations
consume ticks. A missing tick can precede a terminal error or name
guard. All failures must have empty output.

The native result includes lookahead, read count, cursor, remaining
fuel, final token and the ordered token stores. Ten trace words cover
the initializer, six ordinary updates, special marker, bias and final
conversion. The harness checks the read and store sequence, saved
registers and bounded stack, with an independent image digest, GNU
assembly, ELF, linked target, service and arithmetic checks. The
snapshot is still a separate read-only 256-byte payload with length
and terminal mode. Per full build, ten budgets cover 786 executions
including 294 successes, 212 syntax aborts, 132 read errors and 148
fuel traps. Fifteen compiler refusals emit nothing and 2318 damaged
images are excluded before linking.

This qualifies one token on a fresh cursor. Chaining scans without
losing the existing lookahead, numeric consumption and the rest of
the compiler still require integration. The restricted compiler
does not compile itself.

### Three token positions with checked decimal consumption

Run the focused `--bridge-scan` command above. The sequence profile
uses the original scanner and compiler.runelle lines 88–103 (digits).
The small next helper takes the numeric discriminator from expr,
consumes digits instead of emitting a number instruction, then calls
scan. The driver uses one bump and three outer scans. A minus triggers
the helper's extra scan, so spaces after a minus share the same fuel.
The third position is lookahead. A digit there is still unconsumed.

The restricted compiler supports the existing signed accumulator
and sign literals (cells 6 and 9) in addition to cells 0–2. The exact
fixed source has 12 declarations and occupies at most 1951 bytes.
The image is 3262 bytes with checked emit and word bounds. The earlier
profiles retain their original limits and hashes. The private harness
uses a 160-byte frame, a separate read-only snapshot with at most 256
bytes of input and no write service. The deepest checked path goes
through next, digits, scan, suffix, alpha and ch. Only the two guard
loads and the final tok call can record a checkpoint. Each records
token, lookahead, completed reads, cursor, remaining ticks and cell 6.
Cell 6 retains the prior number until digits resets it. On any failure
the harness returns a status and no checkpoint bytes.

A digest-pinned hosted decoder and an independent magnitude-based model
compare every outcome with the verified native driver. The model
resumes from the already loaded byte. The source uses a negative
accumulator, checks each digit before multiply and subtract, and
negates only nonnegative results. Out-of-range decimal input aborts
with status 2. Insufficient fuel for that digit fails earlier with 6.
An error on the following read gives 3 only after a valid digit.
Status 99 is a harness failure, including unexpected machine overflow.

Per build, 11 budgets cover 326 executions with 98 successes, 46
syntax or range aborts, 102 read errors and 80 tick traps. Cases
include both Int32 limits, both one-past values, reset between numbers,
EOF, punctuation, the special suffix and full snapshots. Nineteen
malformed compiler inputs produce no bytes. All 3262 damaged images
stay outside linking and execution. The next parser dependency is
number() composing the checked value with emit(), imm() and the
following scan on this same cursor. No general parser or self-hosting
claim follows from this fixed driver.

### Native literal emission on the scanner cursor

Run `node --max-old-space-size=256 compiler/experimental/linux-x64.test.js --bridge-scan`
from the trusted checkout. The litnum profile keeps the original
number(), digits(), pc(), emit(), imm(), word() and scanner bodies.
Its private main calls bump, scan and number, then applies the pinned
outer EOF guard. number itself scans once after emission. The guard
belongs to this single-literal driver, so a second token is refused.

The compiler admits 16 declarations and at most 2350 source bytes.
The final image must occupy exactly 3967 bytes. Compiler cell 90 tracks
the ordered address bases 4096, 4096, 4097, 4098 and 4099, outside the
128-entry stack starting at 100. Only the first destination uses pc().
The remaining four use get(5). The private Linux harness checks the
service sites and keys against fixed frame offsets. It stages opcode B8
and four little-endian bytes at offsets 96–100 in the zeroed 160-byte
frame. It verifies the accumulator, PC, EOF and cursor before returning
any data. No write service or executable output mapping is available.

Per build, the hosted decoder and independent magnitude oracle check
290 native results across 11 budgets. There are 69 five-byte returns,
66 aborts, 85 read errors and 70 fuel traps. All failures yield zero
bytes, including a tick trap on trailing whitespace after staging and
terminal read failure while consuming punctuation. Twenty-four invalid
compiler inputs also yield no output. All 3967 single-byte image changes
are checked as data only. The bytes remain data even on success.
General expr dispatch and composing multiple emissions at a nonzero
PC on this scanner path remain unqualified.

### Native numeric operands before binary dispatch

Run the same `--bridge-scan` command. The pair profile takes the numeric
arm of bootstrap/compiler.runelle lines 273–275 and the two-operand
sequence on line 297 through its second numarg(). The fixed driver
starts at the first argument, rejects other expression arms and checks
EOF. It compiles the actual scalar, truth and numarg definitions.
Cell 60 is reset to the Int tag before each number. The Bool store to
71 remains unreachable and the runtime rejects it. General dispatch
still needs the operator token on the compiler stack for two() and
binary(), then delimiter, pop and suffix handling.

The profile caps source at 2758 bytes and requires 20 declarations
and exactly 4607 image bytes. The deepest scanner call chain from
main goes through expr, number, digits, scan, suffix, alpha and ch.
Seven return addresses, the entry return, two pending operands and
three service words use at most 104 bytes above the 128-byte canary
boundary. The same 160-byte frame holds a separate checked append
count and the saved first accumulator. Each key must match 4096 plus
that count. Only offsets 96–106 can receive data. Two B8 immediates
start at 0 and 6 with a 50 push at 5 (hex opcodes). No fragment runs.

Per build, 288 fixed executions across 11 budgets yield 47 exact
eleven-byte results, 78 aborts, 65 read errors and 98 fuel traps.
Three additional executions use a separately pinned ten-byte harness.
The final append fails before the following scan can consume fuel
or encounter a terminal read error. Every fault returns empty output.
Twenty-eight malformed compiler inputs emit no bytes. The 4607
single-byte mutations stay outside linking and execution.

### Checked native binary expression

The arith profile in `--bridge-scan` and `--bridge` compiles one ordinary
add, sub or mul of two signed literals. It takes the operator path from
bootstrap/compiler.runelle lines 278, 294–298, 335 and 338. The numeric
expr arm handles each operand. The complete two() classifier runs first,
then the driver refuses every tag except the three arithmetic tags.
It includes those three binary() arms and the original check() bytes.

The restricted compiler accepts 27 declarations, up to 4029 source bytes
and exactly 7289 driver bytes. Only push's add(100,sp()) and top's
add(99,sp()) add computed stack addresses. The private runtime verifies
the saved token and a single live slot at key 100. It checks all 14
top reads (eight in two, three in the filter and three in binary),
clears the slot at pop and requires an empty stack before publication.
The source retains its 128-entry guard. Only depth one is qualified.
Even seven calls plus four pending operands, the entry return and
three service words fit in 120 bytes above the canary at minus 128.

The 160-byte frame stages up to 28 bytes at offsets 96–123. The
operator state starts at 128. After the earlier operand sequence, the
driver emits the pop and arithmetic operation, then the overflow guard.
It requires a closing parenthesis and EOF. A literal outside Int32
aborts compilation. Arithmetic overflow instead traps at evaluation.

Each build checks 224 driver cases over 11 budgets (39 successful,
60 rejected, 49 read errors, 76 fuel traps), three extra 26-byte
capacity refusals, 34 malformed compiler inputs and 7289 static
mutations. All failures suppress staged output. Twelve fixed successes
also enter a second gate with a fixed entry and return. The complete
image must match the hosted bootstrap and GNU assembler, including
the trap target. The harness verifies linked bytes, layout and call
sites before execution. Seven signed results and five empty overflow
traps must match BigInt arithmetic. No arbitrary input is accepted.

### Recursive numeric operands

The nested profile in `--bridge-scan` and `--bridge` moves the same
arithmetic operator path into expr. The two calls on pinned line 297
now target expr itself. A private guard checks sp below two before
saving an operator. Only numeric leaves are accepted at that limit.
Every recursive edge has consumed an operator and opening parenthesis
and keeps one additional live stack slot until its closing delimiter.
This bounds traversal to seven expressions and four leaves. A closed
subtree releases its slot before the next sibling reuses it.

The compiler accepts at most 4063 source bytes and requires exactly
27 declarations and 7363 driver bytes. The 224-byte private frame
keeps output at offsets 96–169, operator slots at 184 and 188, and
read counts at 192 and 196. Each pop checks 14 reads of its own
slot, then clears both fields. Success requires both slots released,
an empty stack and EOF. A conservative bound of nine checked calls,
four pending operands, entry return and three service words uses 136
bytes above the canary at minus 160. Existing fuel, call-depth and
bootstrap stack limits remain in force.

For k operators and m multiplies the emitted body occupies
5 + 22k + m bytes. The largest tree needs 74 bytes. A separately
pinned 73-byte runtime accepts a 73-byte tree and rejects a 74-byte
tree. A terminal read error while scanning the last closing parenthesis
precedes the final reduction. With one trailing space the capacity
failure comes first. All failures return empty output.

Per build, 176 fixed compiler cases cover 32 successes, 42 aborts,
42 read errors and 60 fuel traps, plus four short-buffer controls.
There are 37 rejected compiler inputs, two modified guard images
and 7363 byte mutations. Damaged images never enter the linker.
Twelve successful body fixtures also match the hosted compiler
and GNU assembly inside the fixed entry frame. Seven return values
and five overflow traps are checked against BigInt evaluation.
The trap checks the first failing instruction and stack depth,
including a pending parent push during right operand evaluation.

### Typed recursive predicates

The typed profile uses the pinned system return path (compiler.runelle
lines 514–515 and 521). Its private input starts at the expression.
The binary arms at lines 159–160 emit cmp, sete or signed setl, then
movzx. Line 299 sets cell 60 to 63 for Bool. Arithmetic leaves it
at zero for Int. A comparison can take arithmetic expressions on
both sides. The operands of both comparisons and arithmetic must
be Int for system return. Even a Bool equal to 0 or 1 sets the sticky
cell 71 in numarg. The pinned main rejects this after expr and truth.
A later scan or tick can therefore fail before that rejection. The
bootstrap art main path has a different rule for cell 71 and is
outside this profile.

The 27 declarations fit 4569 source bytes and produce exactly 8587
driver bytes. The runtime keeps the two-slot and 74-byte limits,
checks 18 top reads per arithmetic operator and 20 per comparison,
and uses frame offsets 212 and 172 for cells 60 and 71. Each
comparison shortens the body by five bytes relative to add. The
largest accepted Bool body uses 68 bytes with two multiplications.
A separately pinned 67-byte harness verifies exact fit and refusal.

Each build covers 234 cases across 11 budgets (44 successes, 48
aborts, 74 read errors and 68 fuel traps), four short-buffer controls,
41 malformed compiler inputs, two changed guard images and 8587
static byte mutations. Seven mixed-type refusals also match the full
hosted bootstrap. Fourteen fixed comparison outputs pass the second
gate against system return and GNU assembly. Ten return canonical
Bool results and four trap at the first overflowing operand.

### One typed statement branch

The private choice driver consumes the body of a fixed main art. For
example, `if lt(1,2) { add(1,2) } else { sub(2,1) } return 7`.
It specializes compiler.runelle lines 386–399 with the original save,
hole, fix and word routines. The predicate must yield Bool. Bootstrap
truth alone admits Int, so the driver checks cell 60 explicitly and
retains the stricter system return guard on cell 71 after scanning the
signed literal continuation. Each arm contains exactly one discarded
Int expression. No bindings are admitted, so leave has no slots to
release. Both arms compile before publication. Only the selected arm
runs and an earlier arithmetic trap bypasses the continuation.

Thirty nullary declarations fit 5425 source bytes and compile to 10483
bytes. Cell 14 sets an absolute two-operator ceiling above each saved
stack base. The predicate has the start and if tag below it, the first
arm also has the conditional hole, and the second arm has only the jump
hole saved via cell 15. The runtime checks five slots, their top reads,
ordered release and two forward rel32 writes into zero reservations.
Inside a fresh 560-byte frame the slots and read counts occupy bytes
224–263, bookkeeping ends at 292 and output occupies 320–553. The
maximum is 68 predicate bytes, 8 conditional bytes, two 74-byte arms,
a 5-byte jump and a 5-byte return literal. The first displacement
includes the jump. The second ends at the final mov. An independent
233-byte variant tests exact fit and transactional refusal.

Per build 138 cases across eleven budgets give 17 complete bodies, 68
aborts, 25 read failures and 28 fuel traps. The shortest fixtures need
21 scanner ticks. Four additional short-buffer checks cover the last
read before and after capacity failure. All 45 malformed lowerings
produce empty output. Two changed guards and 10483 byte mutations stay
outside the execution gate. Eight fixed images match the full hosted
art and GNU assembly before linking. Four return and four trap at the
expected first overflow site. Eighty damaged branch targets receive
static checks only. Run the existing Linux x64 `--bridge` entry point
for both builds and the historical replay.

### One immutable local per arm

The private arms driver compiles a fixed two-statement sequence in
each arm of the typed branch. For example,

    if eq(1,2){bind x=1 add(x,2)}else{bind x=3 add(x,4)}return 1

The nullary frame starts empty. The specialization in arm-source.js
uses the bootstrap stmt binding path, number for each signed literal,
and the existing local, value, binary and leave routines. The only
reachable name entry is 3700. There are no formal parameters to fall
back to. The runtime maps cells 40–42 to offsets 292–303, the name to
304 and the completed release count to 308. Declaration happens after
initialization. Lookup searches the live slot once. The load uses
[rbp-8]. Both branches emit pop rcx and pop rbp before transfer and
leave clears the live name before the next arm. Stack occupancy peaks
at five entries including the condition hole, add token and reference.

At most 6814 source bytes and 34 declarations produce 13335 driver
bytes. The 160-byte output bound includes a 68-byte predicate, 13
branch bytes, two 37-byte arms and a five-byte return literal. A second
159-byte harness verifies exact fit, refusal and terminal error order.

Run `--bridge-scan` for two clean builds. Each covers 144 cases across
11 budgets with 17 successful bodies, 67 aborts, 23 read errors and
37 fuel traps, plus four short-buffer cases. Lookup needs tick 20 on
the first miss fixture. On truncated input a read error precedes the
first leave tick at 22. The minimal whole example needs 49 ticks.
There are 50 malformed compiler inputs, two changed guards and 13335
static driver mutations. Eight fixed outputs match the full hosted
compiler and independent GNU assembly. Four return, two trap in the
predicate and two trap in a live local addition. The latter check RBP
16 bytes below the entry stack pointer and a 32-byte trap depth.
Eighty damaged jumps and 64 invalid slot displacements stay unexecuted.

Nine rejected bodies also match the hosted bootstrap, including
duplicate, shadowing and out-of-scope examples. The restricted native
driver refuses additional declarations, nested blocks and nonliteral
returns by shape. Only lookup misses inside add exercise live native
name resolution.

### Two simultaneous immutable locals

The separate dual profile calls the same specialized stmt twice per
branch, then emits a checked sum of two live references. For example,

    if eq(1,2){bind x=1 bind y=x add(x,y)}else{bind x=3 bind y=4 add(y,x)}return 1

The name search in compiler.runelle lines 245–255 checks the newest
slot first. Each visit charges one tick, including a failed match.
The second declaration searches for a duplicate before consuming the
equals token. Its initializer can be a signed literal or the first
name. Publication follows successful initialization. The two allowed
name cells are 3700 and 3701, stored at fixed frame offsets 304 and
312. A name never supplies an address. The five-entry compiler stack
still holds the branch state plus either the declaration and reference
or the operator and reference. Leave ticks once for each live slot,
clears the names in reverse order and emits two pops and a frame
restore before control leaves either branch.

The 36 nullary declarations fit 7171 bytes and produce 13940 driver
bytes. A maximum 68-byte predicate, 13 branch bytes, two 42-byte arms
and a five-byte literal fit 170 bytes. A dependent initializer uses
three bytes instead of five. The 169-byte variant checks exact fit
and refusal with terminal read errors on either side of the last write.

Each build covers 224 cases across 13 budgets, with 21 successful
bodies, 107 aborts, 34 read errors and 62 fuel traps. Four extra
short-buffer controls check transactional output. The duplicate
fixture reaches rejection at tick 22 and the missing reference at
tick 30. Truncating the first arm exposes read error before release
ticks 33 and 34. The minimal literal pair needs 73 ticks and copying
the first name into the second needs 74. Thirteen rejection cases also
match the full hosted bootstrap. Duplicate resolution is native.
Nested shadowing and nonliteral returns still fail by shape.

The native pass refuses 53 malformed lowerings. Two changed guards
and 13940 mutated drivers stay outside execution. Twelve fixed bodies
match hosted and GNU assembler bytes, including loads at RBP minus
eight and sixteen. Six return, two trap in the predicate and four
trap during the selected sum with two live locals and a 40-byte trap
depth. Mutated slot displacements and branch targets are static
checks only. General statement lists, nested scopes in this scanner
path and compilation of the whole compiler remain open.

### Ordered outer bindings and branch statement lists

The private `outer` driver uses two token-driven loops. It accepts one
or two immutable Int declarations before a typed conditional. The
second initializer may copy the first slot. Each arm has its own
one or two checked additions of live locals, with discarded results.
Either local may supply the return value after the join. Only main
owns this frame. It publishes a name after its initializer, loads
the result while the frame is live and releases both slots in
reverse order when present. Duplicate declarations, forward reads,
unknown names and nested declarations fail with empty output.
The last restriction follows from the supported statement shapes.

The pass accepts up to 38 declarations and 7423 driver source bytes.
Each verified driver has 14411 bytes. The private list count uses
cell 43 at byte 316 of the 560-byte frame and resets per arm.
The five-entry compiler stack stays fixed. At offset 320 the
195-byte output holds up to 16 declaration bytes, 68 predicate bytes,
13 branch bytes, four 23-byte sums and six bytes for the final load
and cleanup. The scanner and declaration, list, lookup and leave
loops share the driver budget. The one-slot and dependent two-slot
controls finish at 46 and 61 ticks respectively.

Each build compares 250 cases across 16 budgets with hosted execution
and an independent model. There are 24 successes, 115 aborts, 40 read
errors and 71 fuel traps. Five extra 194-byte controls test exact fit,
capacity refusal and the order of terminal read errors relative to
cleanup. Ten invalid sources also match the full hosted compiler.
The native pass rejects 55 malformed lowerings. Two changed guards
and 14411 single-byte driver mutations stay outside execution.

Twelve fixed programs match full hosted and GNU assembler output
before execution. Six return, four trap in a selected sum and two
trap in the predicate with locals live. A right operand failure
retains the pending left operand at a 48-byte trap depth.
This earlier driver still requires numeric predicate leaves.

### Live names in typed predicates

Run `--bridge-scan` to exercise both the original outer driver and
the lookup driver. Both are compiled by the same native pass with
38 declarations, at most 7423 source bytes and 14411 image bytes.
The lookup driver places local and value before expr and restores
the bare-name path from bootstrap/compiler.runelle line 336.
For example, `lt(add(x,y),mul(y,2))` resolves both live names.
A following opening parenthesis selects operator dispatch, so a
local named add or eq works alongside the operator of the same name.

Two branch records and at most two operators occupy four stack
entries. The fifth holds the token during lookahead. If it starts
another call, the depth check fails before recursion. Otherwise
value searches the live names from newest to oldest, spending one
tick per inspected slot. The runtime checks the matching name,
read count and Int tag before popping. The independent assembler
checks every displacement, including loads with operands outstanding.
The generated body still fits 195 bytes. A three-byte slot load
replaces a five-byte literal, so the maximum with one local leaf
is 193 bytes.

Per build, 16 budgets give 230 differential cases with 29 successful
outputs, 114 aborts, 37 read errors and 50 fuel traps. Four more
checks use the 194-byte buffer. Ten invalid sources also fail in
the full hosted bootstrap. Five further refusals are private profile
limits. The hosted system dialect accepts them, while this driver
requires a Bool predicate, Int operands and two operator levels.
The native pass rejects 55 malformed driver sources. Two changed
guards and 14411 corrupted images are checked only as data.

Sixteen fixed programs match full hosted and independent assembly
bytes before execution. Nine return and seven trap at the expected
first overflow with the verified live frame.

### Checked binding initializers

The private `init` driver replaces the literal or copy choice with
`expr() scalar()` from bootstrap/compiler.runelle line 367. It uses
the same two-level expression parser for both initializers and the
predicate. For example, `bind x=add(2,3) bind y=mul(x,sub(4,2))`
leaves five and ten available to the conditional and shared return.
The pending name stays off the live list until its initializer and
type check finish. A Bool root fails at scalar. A Bool child sets
the existing mismatch flag checked at the end, so an intervening
read error or fuel trap still wins. The hosted system dialect allows
some mixed expressions that this private profile refuses.

The driver has 38 declarations, at most 7394 source bytes and
14331 image bytes. The new sequence occupies 72 bytes in place
of the previous 152. The compiler stack holds one pending name
and two operators before leaf lookup. Predicate compilation keeps
its existing two reservation records. Both paths fit five entries.
Each initializer resets the seven-node counter and uses the shared
scanner fuel. The program body must fit 195 bytes in total, even
when each individual tree fits the depth limit. A reservation at
offset 192 fails before writing any of its four displacement bytes.

For this driver only, begin and stmt add two private calls to the
deepest scanner path. Eleven checked calls plus four pending operands
and four entry and service words use at most 152 bytes inside the
existing 160-byte canary. The bootstrap depth limit remains 512.
The assembler checks RBP is zero for overflow before the first
publication and points to the saved frame thereafter. It verifies
the exact first trap instruction and pending operand depth.

Each clean build checks 350 cases across 20 budgets, with 33 bodies,
154 aborts, 43 read errors and 120 fuel traps. Three more short-buffer
checks cover exact fit and empty output. Fourteen invalid sources
also fail in the full hosted compiler. Six additional refusals reflect
private limits. The pass rejects 58 malformed lowerings. Two changed
guards and 14331 mutated driver images stay outside execution.
Eighteen fixed programs match hosted and GNU assembler bytes before
execution. Eight return and ten trap on the expected overflow.

The init profile keeps its original bare local return.

### Shared checked return

The private `result` profile uses the return path of
bootstrap/compiler.runelle lines 485–489. It specializes the ordinary
declared Int check to `scalar()`. Both arms join before `expr()` and
the result check precedes `leave()`. For example, after two bindings
and a conditional, `return add(mul(x,y),sub(y,x))` uses both live
names before the two slot pops and the saved frame pop. The driver
accepts Int literals and locals and up to two levels of checked
add, sub and mul. A Bool root fails before cleanup. The existing
deferred check for a Bool child runs after the release ticks.

The hosted bootstrap gives main a special truth rule. Each fixed
positive body therefore also goes through an ordinary Int declaration
named calc, whose emitted body and return must match exactly. That
extra hosted wrapper stays data. The native execution witness still
uses the checked single-body image. The runtime checks every slot
load against the live name, index and emitted displacement. At the
join it reuses the completed arm counter for local leaves. It checks
the node count, byte length of the return tree and cleanup suffix.
Each operator adds a push, a five-byte leaf and a 16-byte reduction.
A multiply adds one byte and each slot leaf saves two. The join
target and every cleanup byte are independently checked before use.

The 38-declaration driver takes at most 7404 source bytes and emits
14353 driver bytes. The private source, output and compiler stack
bounds remain 256 bytes, 195 bytes and five slots. Per build the
focused `--bridge-scan` gate covers 360 cases across 21 budgets.
There are 43 successes, 101 aborts, 100 read faults and 116 fuel
traps, plus three 194-byte buffer checks and 61 rejected lowerings.
Fourteen invalid sources also fail under the ordinary hosted Int
rule. Five extra refusals reflect the private subset. Eighteen
verified programs match independent assembly and hosted bytes.
Nine return and nine trap at the first checked overflow.

The next integration target is a real earlier nullary Int function
and its caller in this scanner path. Record the checked name, result
and code offset from decl (lines 470–485), finish the first body,
reset the lexical frame and resolve a call through the existing
depth guard. Validate both frame lifetimes and the entry and call
displacements against the hosted two-function image. The separate
call witnesses do not yet compose with this driver. The driver
still requires one conditional with one or two sums per arm and
cannot compile the bootstrap compiler.

### Native bootstrap depth boundary

The separate depth witness uses the existing pinned bootstrap compiler
directly. Each native stage two and three receives the same 11 fixed
sources after the isolated stage build. Each source is 19435–19565
ASCII bytes. It fits the bootstrap reader but exceeds the 8193-byte
private reader profile. TOP and RNSB keep their original limits.

`depth-check.js` constructs 511–514 distinct one-Int declarations.
The first returns its own parameter. Every following declaration calls
the immediately preceding declaration with its parameter, optionally
adding 1 or −1 at a single fixed edge. The terminal expression calls
the last declaration with a signed literal. A separate restricted parser
checks the complete chain before compilation. No loop or recursive call
occurs. There is no statement fuel or tick in these programs.

The initial jump is free. Every call evaluates its argument and pushes
it before decrementing R14D. A negative result traps with status 5
before CALL. A normal return refunds one level after RET 8. At 512
active calls R14D is zero and arithmetic can still trap before the next
decrement. The tests check the following cases in each fresh build.

| Chain length | Argument calculation | Result |
| --- | --- | --- |
| 511 | Forward −17 | −17 |
| 512 | Forward Int32 minimum | Int32 minimum |
| 513 and 514 | Forward unchanged | Depth on attempt 513 |
| 512 | Maximum minus one, then add 1 for call 512 | Int32 maximum |
| 512 | Maximum plus 1 for call 512 | Overflow with one level left |
| 513 | Maximum minus one, then add 1 for call 513 | Depth |
| 513 | Maximum plus 1 for call 513 | Overflow with zero levels left |
| 513 | Minimum minus 1 for call 512 | Overflow with one level left |
| 514 | Maximum plus 1 planned for call 514 | Depth before reaching the addition |
| 514 | Minimum minus 1 for call 513 | Overflow with zero levels left |

Before execution the two native images must exactly match the pinned
hosted compiler and independently assembled GNU object text. A decoder
checks every frame, signed displacement, guard, trap slot and cleanup.
The linked ELF must match the pinned private wrapper prefix, four
expected diagnostic words and complete verified image. Checks also
cover relocations, segments, instruction boundaries and all direct and
indirect branches. The 11 malformed plans and 1547 corrupt images stay
outside the linker and execution path.

`depth-runtime.S` only permits the abort trap and publishes a four-byte
result after a successful unwind. Each activation costs 24 bytes for
one argument, return address and saved RBP. Including the outer return
address, frame 512 reaches 12296 bytes. Overflow needs one additional
trap return address. Depth failure needs both a pending argument and
a trap return address, reaching 12312 bytes. The wrapper touches the
bounded stack pages and checks a sentinel at 12320. It verifies the
deepest saved parent on success, or the exact frame, stack, R14D,
status and trap return PC on failure. The three successes and eight
empty-output traps per build are additional to TOP and the scalar cases.
This checks fixed bootstrap images. The smaller Runelle probe still
cannot compile a general declaration graph.

General operand trees, dynamic call targets, nesting beyond five frames, named types,
recursive bodies, tick() and scalar self-compilation remain unqualified.

The current scalar wrapper accepts no input and provides no service
table. The public scalar parser and both hosted version 4 parsers still
reject all five services. Actual compilation also requires checked
scanner and emitter cells beyond the reader subset, bounded output
buffering and the compiler-only write and abort paths.

## Native compiler checks

On Windows x64 and native Apple Silicon, the ordinary bridge test also
builds and runs the compiler, parser and emitter in separate native processes.
On Linux x64 this additional check is part of the explicit command below.
Use a trusted checkout, local tools and an external time limit. The harness
pins the seed, compiler stages and component bytes. Each of the three
compiler executables must compile both fixed components identically.
Stage three supplies the programs used for 249 executable fixtures, 33 scope records,
378 parser rejections and 319 emitter rejections. Every prefix and ELF byte must match
the hosted path. Malformed inputs must exit 2 with empty output.

* Windows uses MSVC and the SDK through `bootstrap/runtime/package.ps1`.
  The x64 service table in r15 takes arguments in ecx and edx. The CI
  tool paths RUNELLE_LINK and RUNELLE_KERNEL32 select the installed tools.
* Apple Silicon uses the existing `arm64/repro-check.js` native fixed point,
  validated Mach-O objects and signing path. The A64 table in x28 uses
  w0 and w1. A separate hosted translation of the A64 compiler source
  pins the raw A64 comparison bytes before packaging the components.
* Linux x64 uses the same pinned x64 compiler blobs as Windows and the
  existing Darwin x64 service bridge and C runtime with ELF symbol names
  and GNU assembler macro spelling. Each linked blob must match verbatim.

No new typed operation or service is required. All three use byte read
(EOF -1), byte write, zero-initialized Int32 cells, and abort. On Windows and Darwin, Node
seeds and coordinates the processes. Linux uses the replay below. These programs emit Linux objects
even on Windows and macOS. Those hosts check cross-compilation and reject
local execution of Linux objects. Only Linux runs the final scalar code.
The closed arithmetic subset cannot express its own compiler.

## Optional Linux x64 qualification

From the checkout root with the trusted tools in the parent README, run

    (ulimit -c 0 -t 1050 && timeout 3100 node --max-old-space-size=256 compiler/experimental/linux-x64.test.js --bridge)

The limit on CPU seconds applies per process. The parent uses a 256 MiB
V8 old-space ceiling. Each profile checks its three framing failures
and every recovered service-site mutation in a separate worker with
48 MiB of old space and a 45-second timeout. Each worker submits one
damaged buffer at a time to the verified lowering pass. The test logs
CPU and peak resident size separately from these heap ceilings.

This repeats the hosted checks and uses the native compiler outputs. Each root must match an independent GNU assembly reference.
The test checks every header, symbol, name, padding byte and instruction,
confirms the absence of relocations with readelf, links the unmodified
Runelle object with the fixed C host and checks the linked symbol bytes
before execution. It compares signed results and fault sentinels against
the appropriate reference model and known answers. The test accepts no additional arguments.

## Isolated Linux replay

The same `--bridge` command invokes `reproduce-linux.js`. The harness checks
the fixed SHA256 pins in `bridge.test.js` and `native-bootstrap.js`, decodes
the bootstrap templates and stages a private directory. Two fresh directories
each receive a copy of the same seed blob, three Runelle sources, entry stub,
runtime and fixed corpus. Node and the shell independently verify the SHA256
manifest of these 1018 files. The eight lowering sources and stack probe are pinned separately.
A separate negative control appends one space
to a fixture and requires rejection before any build artifact appears.

One shell process per replay performs all generation using fixed names and
file redirection. There is no Node process between native stages. Stage one
compiles the bootstrap source, stage two recompiles it, and all three stages
compile both component sources. Each raw executable input must match a pinned
digest before linking and the linked .runelle section must match that input
before execution. Stage two and three must match as raw bytes and linked
executables. Stage three's native parser and packager produce 249 prefixes
and objects. Every rejection requires exit 2 and zero bytes. The harness also
requires the arithmetic parser to reject its own and the packager's sources.

After each shell exits, Node compares the results with the independent
oracles. The two runs must agree on all ninety-five raw and linked programs and
all 249 objects. Linked hashes are reported for the installed toolchain.
They are not portable pins across libc or linker versions. Only the second
run's validated objects proceed to the existing assembler and native checks.

### Dependency boundary

* Seed and verification use Node built-ins and the checked repository
  sources. No npm installation, Rust, network or external byte input is used.
* The replay uses Linux x64, /bin/sh, mkdir, cp, sed, sha256sum, cmp, timeout,
  cc with the system assembler and linker, objcopy, the C runtime and loader,
  and private temporary storage. The shell gets only PATH and LC_ALL from the
  harness. The compiler programs use the five existing bootstrap services.
* Final verification also needs GNU as, objdump and readelf, the system C linker
  driver and the fixed eight-byte result host. Toolchain and kernel remain
  trusted. The private directory and time limits do not provide a sandbox.

### Preserved comparison

Commit `c69a397aa052a51ab2d30155a03188bcbe171169` records the earlier
39-object, 44-source-rejection and 54-prefix-rejection corpus and the
original component hashes. Commit `6cab3c04a3b55645c517b5d46ed87d3f1b8ebe99`
extended that baseline to 52 objects and 136 rejections. All still run.
The two-parameter cases add 14 objects and 59 rejections. They test
nested argument evaluation, swapped and shadowed names, overflow, the
10000/10001 visit boundary and both orders of competing faults.
Commit `360f2483e55ca7a1363b0923153fa7f511009798` records that 66-object
and 195-rejection baseline. The conditional cases add 18 objects and 55
rejections, including malformed unchosen arms and truncated branches.
Commit `24a83eda654f7802302f2cfa13ac434744522270` records those 84
objects and 250 rejections. Two-binding tests add 19 objects and 42
source rejections. Commit `0ea845c68a8c670fd648ea8089db87bc8bcf064e`
records that 103-object and 292-rejection baseline. The gated replay adds
one fault-order case. The original 84 ordinary fixtures and 20 helper
replays are counted separately from the 33 scope comparisons.
Commit `214ca33fb9f79d7fec7b54eb5c0b155a1fc65f26` records the 104
executions and 417 rejections. Version 4 adds 37 executions, 32 parser
rejections and 25 malformed records. Commit
`e9486675716bf826d8a30edb64f4809514fcf091` records those 141 executions
and 474 rejections. Repeat adds 29 executions and 44 rejections.
Commit `a3e1460e30f7bfb60dcfac63591abbc4b4677cc0` records those 170
executions and 518 rejections. Standalone calls add 21 executions and
25 parser rejections. Commit `96f4dc1e4e79008c7adffa975fa7d2351bde84bd`
records those 191 executions and 543 rejections. Statement branches add
22 executions, 21 parser rejections and 44 malformed records.
Commit `ae8d0be947b4ea0b75a0311363f5c6e65c11058c` records those 213
executions, 344 source and 264 prefix rejections. Shallow guards add
18 executions, moving one previously rejected nested source into the
version 4 positives. Its ordinary and other private modes still reject.
There are 14 new source and 33 new prefix rejections.
Commit `4789231951902fc532888ebda9dcf5edbe3571ff` records the 231
executions and 357 source and 297 prefix rejections. Ordered arms add
18 executions including two former source negatives with two calls in
one block. Both still fail outside version 4. There are 23 new source
and 22 new prefix negatives. The x64 seed and fixed-point pins are unchanged.

### What the arithmetic compiler still lacks

Run `node compiler/experimental/bridge/inventory.js` for the fixed source
census including per-operation counts. Count syntax once, including unused
bodies. Statements here are standalone expressions. The earlier column
counts standalone calls to previously declared arts, excluding self calls.

| Source | Bytes | Nullary arts | Expressions | Statements | Earlier | if | while | Self calls |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| parse.runelle | 8174 | 41 | 1269 | 323 | 171 | 79 | 12 | 9 |
| root.runelle | 8174 | 31 | 1433 | 435 | 165 | 59 | 4 | 8 |
| bootstrap/compiler.runelle | 15986 | 55 | 2167 | 655 | 388 | 149 | 15 | 8 |
| bootstrap/pack.runelle | 1229 | 8 | 184 | 68 | 16 | 2 | 2 | 0 |

At commit 4789231, 118 of 290 if sites matched the available shapes.
The current files have 289 sites. Of these, 115 have at most one call
in each flat arm, one has a longer flat sequence and four have a shallow
guard, giving 120 matching sites. Count each if separately, including
inner sites. The census checks comparison operators and arm syntax only.
It ignores operand services, callee bodies and global limits. No complete
compiler source is accepted. None uses bind or repeat. The real parser
still requires compiler-only cells and input, including ch() reading
cell zero. All four files also need a main entry in place of the scalar
top-level return.

Both component files fit the 8192-byte source bound individually. They use
nullary `art` definitions, names and calls including recursive `expr()`,
statement sequencing, return, if/else and while. The arithmetic grammar allows
nonrecursive calls. Bindings remain isolated in the private test modes above. Further requirements are
bounded recursion, general statement sequencing, deeper branches, while loops, bitwise AND, logical right shift, and the restricted
compiler-only cell and byte services. Neither file needs generic types,
parameters or heap allocation. The 63-node tree format and expression-only
ELF entry also need a separate bounded program representation and compiler
entry ABI. Keep those privileges out of ordinary scalar programs. A native
fixed point for the existing bootstrap does not close these gaps.

## Whole-source reader qualification

Run `node compiler/experimental/linux-x64.test.js --bridge-scan` from the
checkout root on Linux x64. The same check runs in the full bridge suite.
The new pass is a separate private bootstrap profile. JS selects pinned
Runelle source routines and adds bounds before either native build. The
native stages compile the resulting 39-art pass. That pass scans, resolves
and emits the unchanged 2,985-byte `lower-reader.runelle` in a fresh process.
The original stage outputs remain independent controls.

Only `system` with one through fourteen nullary Int arts and a final named
main is admitted. The published table count excludes the declaration under
construction. Lookup can therefore resolve only completed earlier entries.
The operator, offset and zero remaining arity share a nine-cell stack with
control fixups. A direct call consumes one of 512 guarded frames and restores
it on return. Standalone expressions, numeric truth, two control levels,
nine nodes per expression and the five existing private bootstrap services
suffice. No parameters, locals, recursive targets, limit header or public
entry point are added. The source cap includes 2,985 bytes plus an EOF probe.
The pass checks each byte and four-byte write against 6,621 bytes and only
flushes after main resolution and EOF.

The hosted bootstrap and independent GNU assembler check all twelve accepted
images. Only the pinned whole reader reaches relinking. Its raw SHA256 is
`30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504`.
The ELF, control targets, service offsets and complete linked bytes are
checked before that regenerated reader runs. Its 600 output bytes remain
data. The other eleven programs are compile comparisons only. Thirty-two
invalid or over-limit sources must leave empty output.

Hosted high-water checks on the matching images observe 10,717 addressable
cells and nine scratch entries during compilation. Processing the pinned
559-byte template uses 1,240 addressable cells, five active calls, three
pending operands, seven combined and 1,547 completed loop iterations. These
are observations on the successful trace. This historical system profile
uses process time bounds and guarded calls, with no new loop-fuel ABI.
The compiler cannot yet compile its own 9,612-byte source. That needs a
separate capacity proof and bounded recursive expr and body calls, including
a safe declaration publication rule for those compiler-owned routines.

## Recursive whole-source fixed point

`recursive.runelle` is a standalone, private compiler in the historical
bootstrap language. It derives from the previous 39-art reader pass.
The reader profile and all its pins remain separate. The new pass publishes
one declaration after validating its nullary Int signature and opening
brace. Its body can use the current descriptor or an earlier one. The first
instruction can be a guarded call back to that same offset. A duplicate,
forward reference, call to main, nonempty argument list or non-Int return
aborts before the final output loop. Bindings and parameters in the input
language remain unsupported. The historical compiler can itself implement
those operations using nullary helper routines and compiler-owned cells.

The table gives measured sizes for the unchanged inputs. Nodes count each
literal or invocation once per expression. Control depth excludes the art
body. Scratch counts live operators, descriptors, arities and fixups.

| Source | Bytes | Arts | Nodes | Control depth | Scratch | Raw x64 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| root.runelle | 8174 | 31 | 12 | 8 | 15 | 16411 |
| parse.runelle | 8174 | 41 | 15 | 6 | 14 | 16770 |
| recursive.runelle | 9676 | 39 | 31 | 6 | 16 | 17945 |
| bootstrap/compiler.runelle | 15986 | 55 | 31 | 9 | 20 | 29374 |

Each column maximum bounds the new profile. Source accounting allows one
extra EOF probe. The three 55-entry tables begin at cells 300, 1400 and
2500, separate from scratch 100–119 and output 4096–33469. Four-byte writes
start at most at offset 29370. All offsets fit signed rel32. Calls use the
original 512-frame depth guard and restore the counter on return. Each
frame can retain at most 15 pending binary operands in a 31-node tree.
The depth fixture keeps two values across each recursive call and checks
the 511th, 512th and refused 513th frame, including earlier overflow and
unreached overflow. The historical unmetered system header has no loop
ticks. Execution uses fixed inputs and process timeouts. Scalar fuel and
first-fault tests remain in the verified object gate.

Run `node compiler/experimental/linux-x64.test.js --bridge` on Linux x64.
Both native bootstrap stages compile the new source. Its executable
compiles the same file and the resulting executable repeats that step.
Every generation must match the entire independently assembled image and
linked binary. The third generation rebuilds the original bootstrap,
parser and ELF writer. The rebuilt bootstrap reproduces its own image.
The rebuilt parser and writer replay the trusted corpus. Their objects
must match both previous generators before the existing ELF and execution
checks. Rejection data and boundary-only programs never reach the linker.

This demonstrates a fixed point for the private nullary compiler. The
trusted seed, native bootstrap service runtime and entry, system linker
and external qualification harness remain dependencies. This profile
does not compile arbitrary scalar applications or replace the public CLI.

## Runelle-owned compiler object packaging

From the repository root on Linux x64 run

    node compiler/experimental/bridge/package-check.js

The optional comparison uses only the local Git object for draft #219 at
`df5f6756edb3365d3a89fb5b16682f50419ead0e`. It fails if the object is absent.
There is no network fetch, alternate source path or toolchain download.

    node compiler/experimental/bridge/package-check.js --current

The ordinary experimental `--bridge` gate includes the first command's
checks. Both checks use temporary private directories and discard outputs.
They intentionally require the qualified GNU toolchain and exact linked
hashes. A different linker or runtime may fail the qualification.

`package.runelle` is a self-contained derivative of the pinned recursive
compiler. It accepts source and writes an ELF64 relocatable object after
complete successful compilation. It has no raw-code input. The 64-byte
header precedes the .runelle code, zero padding to eight bytes, two
symbols, the symbol and section string tables and eight section headers.
The only defined symbol is _blobcode. There are no relocations. The object
matches GNU as including the empty .text, .data and .bss sections. The
system link explicitly requests a non-executable stack.

The preflight uses Node to run the pinned repository seed generator, verify
sources and images with the hosted decoder and independently assemble
reference code and objects. It also prepares the pinned C runtime and entry
shim, verifies the reference executable and stages the fixed corpus.
Two clean shell runs then perform the native builds without Node or Rust.

1. GNU as wraps the pinned raw seed. That native seed compiles the package
   compiler from source. GNU as wraps this first raw compiler image.
2. The first compiler emits its own object from source. The system linker
   links it directly. The second compiler repeats this step. All three
   executables must match the preflight executable and the fixed hash.
3. The third compiler emits the historical compiler, recursive compiler,
   parser and root writer objects. Their links must match the prior pins.
   Both rebuilt compilers regenerate the original 21,841-byte raw package
   compiler. Runtime, linker, shell, core utilities and binutils remain
   trusted dependencies. The command does not produce a distribution.

The expanded profile retains 31 expression nodes, nine control levels and
the 512-frame call guard. Only the audited #219 requirements increase
the input, declaration, scratch and raw image caps to 31,545 bytes, 91
arts, 27 slots and 54,539 bytes. Scratch occupies cells 100–126. Tables
start at 300, 1400 and 2500. Output occupies 4096–58634. Header, padding
and table sizes fit in checked Int32, with a maximum object of 55,232
bytes. In the comparison-only `--current` command the snapshot stays data.
Only the separate native qualification below links the snapshot.

The focused checks exercise every alignment, over-limit inputs, bad calls,
overflowing decimal syntax, truncated input, a changed staged source and a
corrupt reference object. The snapshot comparison also tests a one-byte
image excess without changing source length. The old 55-art profile and
all historical compiler sources are unchanged.

## Opt-in #219 native qualification

    node compiler/experimental/bridge/package-check.js --current-native

This requires the same local Git object and toolchain as `--current`,
plus Linux util-linux setpriv and prlimit. No download is attempted.
The exact source at `df5f6756edb3365d3a89fb5b16682f50419ead0e` has SHA256
`6f2e675d1905c79dc40d2333cdc3d7da2939ef9a01b5d3b7513287ccb78d5c61`.
The seed, the historical 55-art replay and the 47-art package compiler
stay pinned. Only the two compiler identities below may enter this gate.

| Generation | Raw bytes | ELF object bytes | Raw SHA256 |
| --- | ---: | ---: | --- |
| 1, from package.runelle | 54539 | 55232 | `d520699395480e9618afd0b165140c1b519e5bcb84cd76e2acf96b7aff3ba8f4` |
| 2 and 3, from #219 | 54047 | 54736 | `3b5925c8ddcf01233167feb499df7b78ef509d96f687694a0a88127901904aaf` |

The first compiler emits immediate right operands at 82 sites in its own
source. This accounts for the 492-byte decrease. GNU as independently
assembles both layouts from the source. The historical decoder still
rejects the optimized image. Only the digest-pinned decoder admits the
four immediate forms with their required arithmetic traps. It checks
all 91 entries, guarded calls to earlier or current art starts, operand
balance at branches and returns, and a peak of four operands per frame.
The hosted self-build trace uses 58,143 addressable cells, 27 scratch
slots, 19 pending calls, five pending operands and 97,826 loop back edges.

Two independent native builds start from the Runelle-generated object.
Before linking, the verifier checks the exact object, section layout,
entry symbol, relocation absence, code and trusted runtime object hashes.
Before execution it verifies the complete linked hash, disassembly,
control targets, non-executable stack, segment permissions and the
five-service ABI. Each invocation runs with no new privileges, an empty
working directory, a minimal environment, a 64 MiB address space limit,
2 MiB stack, 16 descriptors, three CPU seconds, five wall seconds and
64 KiB output bounds. These controls apply only to the pinned programs
and fixed test inputs. They are insufficient for arbitrary native code.

Each generation compiles seven synthetic positives and both unchanged
parser and root sources, refuses seven inputs with empty output, and exits
with status 3 on a read error. Only then does it compile its own source.
Those self-builds emit raw bytes, so GNU as wraps the verified bytes
and the trusted system linker creates the next executable. Generations
two and three must match the same complete linked SHA256
`7151c9ee82a23b4b5899bada61e90bc804b7154062de2cc46e8d756aea89523a`.
The third output object is compared as data. Parser, root and synthetic
outputs remain data throughout. Historical scalar execution is separately
covered by `--bridge`. This test does not qualify the optional mutable
profile, replace the seed or remove the runtime and linker dependencies.

## Newer parser and root execution

    node compiler/experimental/linux-x64.test.js --bridge-components

This separate opt-in command needs the pinned #219 source in local Git
and the Linux x64 tools used by `--current-native`. The historical
`--bridge` gate and the comparison-only modes remain available.
The new command repeats the two independent native compiler builds.
Only outputs from their verified third generations may become components.

| Component | Arts | Immediate operations | Raw bytes | ELF bytes | Linked SHA256 |
| --- | ---: | ---: | ---: | ---: | --- |
| parse.runelle | 41 | 31 | 16584 | 17272 | `ae2b2fe5a4a4d40e66bdc6ee3e6c6f94c3b6636aa53bdae99fe7c5a80fa50b27` |
| root.runelle | 31 | 25 | 16261 | 16952 | `519988fe5222bf7d71d320c2fc5c264cfcaf8a4a373732f780ea1f381b19674c` |

The code pins each source, independently assembles it with GNU as and
checks both hosted compiler predictions against the native output.
A separate decoder accepts only these two component hashes. It checks
guarded call targets, branches and balanced operand stacks. The existing
ELF wrapper and link gate check exact object and executable bytes,
relocations, disassembly and the private service ABI. The full fixed
corpus is replayed on the hosted decoder before native component calls.
Observed high-water marks are 492 addressable parser cells, 2,164 emitter
cells and at most 22 pending calls and four pending operands across frames.
The same process restrictions as the compiler gate apply to both tools.

Each build checks 249 complete objects, 33 scope records, 378 source
refusals, 319 prefix refusals and two service read faults. Twenty-two
mutations of raw, object and linked images are rejected as data. Both
builds must agree before the second build's 249 objects reach the existing
independent scalar assembly, ELF, linked-byte and execution checks. The
public interpreter supplies expected outcomes where available. Private
V4 bindings and statements use their separate source model.

The fixed point belongs to the bootstrap compiler. The scalar frontend
rejects its own source, the root writer and #219. A fourth refusal isolates
the first helper's `abort(2)` service in a small program whose literal-only
counterpart parses successfully. The scalar limits of 8,192 input bytes
and 16 declarations also cannot cover the 31,545-byte, 91-art compiler.
The compiler-owned service profile remains separate from scalar code.

## Private scalar refusal experiment

    node --max-old-space-size=256 compiler/experimental/bridge/package-check.js --refusal

Run from the checkout root with the same pinned Git blob, Linux x64
toolchain and runtime as `--current-native`. There are no source, image
or output path options. The original profiles and seed stay frozen.
`refusal-source.js` projects two separately hashed Runelle components from
the pinned sources. Each third-generation #219 compiler builds both.
Hosted decoding, independent assembly, ELF metadata and disassembly checks
and whole linked image hashes precede execution. The experimental source
profile accepts `system`, 1–16 earlier-only nullary Int arts and a scalar
return. Its private prefix starts with 5 and the declaration count.
Only tag 13 adds a service, the exact literal form `abort(2)`.
Dynamic arguments, other statuses and access to the four other services
are refused. The ordinary scalar compiler still refuses this profile.

In `bootstrap/darwin/runtime.c`, `runelle_abort` exits immediately with
the nonzero status supplied, mapping zero to one. The pinned parser and
writer call it through `bad()` before flushing staged bytes. This test
covers only status 2 with no earlier output. The scalar emitter charges
the call and literal separately against its existing 10,000 expression
visits. It zero extends 0x80000003 and branches to the common stack
restore at text offset 58, even from a callee with pending operands.
A private test host translates this result to process exit 2 with empty
stdout. Normal Int results are sign extended, so -2147483645 remains
distinct. Earlier Overflow and Limit keep their scalar results. This
does not reproduce general process exit, I/O or bootstrap loop charging.

Each of two builds checks 15 fixed executions (nine refusals, four Int
results, one Overflow and one Limit), 37 empty source refusals, 13 empty
prefix refusals and two read errors (exit 3). Tests cover 8,191–8,193
bytes, 15–17 arts, depth 16/17, 63/64 nodes, and refusal exactly on visit
10,000 versus Limit on visit 10,001. Damaged images stay data. Two
identical sets of executable hashes establish reproducibility for these
fixtures. The scalar components still reject all three whole sources.

### Capacity inventory

| Pinned source | Bytes | Nullary arts | Call and literal nodes | Literal abort sites |
| --- | ---: | ---: | ---: | ---: |
| parse.runelle | 8,174 | 41 | 1,269 | 1 |
| root.runelle | 8,174 | 31 | 1,433 | 1 |
| #219 | 31,545 | 91 | 4,434 | 2 |

Both components fit the existing source limit. A shared declaration
table would need 41 slots for those two inputs. The exact #219 minima
are 31,545 input bytes plus a separate EOF probe and 91 declarations.
Growing in place would overlap names at 300 with arities at 320 and
offsets at 2,100 with arities at 2,120. The non-emitting inventory checks
two disjoint tables above the old high-water marks, with one extra
entry offset. For 41 declarations this needs 574 parser and 2,247
writer cells, for 91 it needs 674 and 2,347. This accounts only for
declaration storage with existing buffers. No limit has been raised.

The next actual helper uses `get(0)` in the parser and #219, or `get(1)`
in the writer. That needs checked invocation-owned state, followed by
bounded updates and I/O. Named main, recursive calls, statements,
the 63-node, 248-byte prefix and 1,488-byte body caps and separate
fuel contracts still block scalar self-compilation. The pinned #219
self-build alone observes 97,826 loop back edges in the hosted decoder.
A larger table alone cannot establish a safe compilation budget.

## Invocation-owned scalar reads

    node --max-old-space-size=256 compiler/experimental/bridge/package-check.js --cells

This Linux x64 test uses the same trusted seed, Git blob, system tools
and three native generations per build as the refusal experiment. It
adds a separate private v6 prefix. The pinned Runelle parser accepts
only literal `get(0)` and `get(1)` in addition to the v5 subset.
The root writer consumes single-byte tags 14 and 15. Both the call
and its literal index cost an expression visit and count against the
same depth and node bounds. Invalid indices fail during compilation,
even in a dead arm. No dynamic indexing, write, read, put or pointer
is available to the scalar source.

The first calls in the frozen sources read parser lookahead, writer
byte value or #219 token state. This test supplies **snapshots** of
those two signed Int32 cells. A private C test host passes fixed pairs
by value in EDI and ESI, starting and ending with the zero pair. The
only admitted uses in the scalar image are copies into EAX. Calls
are direct to earlier nullary arts, and no emitted instruction changes
the inputs. A separate model owns a checked copy for each invocation.
Neither command line nor standard input supplies any cell data.

Each clean build runs 13 independently assembled, ELF-checked and
hash-pinned fixture cases. Twelve complete seven calls each. One
refuses on the second call, returning exit 2 and discarding even the
first staged result. Checks include the unchanged initial helper
declarations from all three pinned sources, signed extremes, EOF,
reversed values, nested calls, overflow and visits 10,000 and 10,001.
The gate also checks 32 source refusals, 16 prefix refusals and two
service read errors. Malformed images remain data.

The v6 declaration cap is 41, the exact count in parse.runelle.
Names occupy cells 492–532 and nullary arities 533–573. Offsets
occupy 2,164–2,205 including the separate entry, and arities
2,206–2,246. Parameter and local tags fail before slot lookup.
The test reaches both high-water marks, checks 40/41/42 declarations
and 8,192/8,193 input bytes, and stages 1,488/1,489 body bytes as
capacity controls. The larger body must leave no output.

The 63-node cap already prevents 91 declarations plus a return.
The 31,545-byte #219 source remains outside the input limit. The v6
writer source itself takes 8,218 bytes and is built by #219. These
tests establish read-only snapshot semantics. The next operations in
the pinned sources require checked stream reads and invocation-owned
state updates. Scalar self-compilation remains unproven.

## Private scanner state and input

    node --max-old-space-size=256 compiler/experimental/bridge/package-check.js --scanner-state

Use the Linux x64 prerequisites of `--cells`. This separate opt-in gate
pins two new Runelle profiles compiled by the third generation of each
#219 build. It takes no external source or input options. The private
v7 prefix adds read (16), put-lookahead (17) and put-count (18).
The parser requires a single literal index 0 or 1. Tags carry no address.
The writer emits a fuel check for the call, then for the index of a put,
then lowers the value. A failed value cannot commit the outer store.
The selected arm alone consumes runtime fuel. The 10,000-visit scalar
budget, 63 nodes, depth 16 and 41 earlier-only declarations remain in force.

The C test host selects only one of eight fixed snapshots and invokes
the verified code twice with fresh copies. The private SysV arguments
are lookahead in EDI, count in ESI, up to four little-endian bytes in
EDX, a reserved zero in ECX, remaining length in R8D and a terminal
error flag in R9D. RCX is arithmetic scratch inside the image. No
addresses cross this boundary. A read consumes the low byte and shifts
the remaining copy. Exhaustion yields -1 repeatedly or the private
read fault 0x80000004, mapped to exit 3 with empty stdout. There is
no scalar access to stdin, output services or general storage.

The only stores replace the invocation's lookahead (-1 through 255)
or count (0 through 8,192), then return zero. An out-of-range value
uses the v5 refusal exit 2. These domain checks are additional scanner
restrictions on the bootstrap runtime's general Int32 cells. The tests
use the exact `put(0,read())` and `put(1,add(get(1),1))` expressions from
parse.runelle. A separate expression equivalent of the bump guard checks
the read before the count limit, EOF without increment, excess input
and terminal faults. The unchanged bump statement block still requires
sequential statements and statement-level conditionals.

Before scalar execution, the gate compares independent source trees,
prefixes, GNU assembly, full ELF bytes, linked disassembly and whole
executable hashes. Corruptions remain data. Per build, 20 fixtures
across eight snapshots produce 78 Int results, eight Overflow, eight
Limit, 54 refusals and 12 simulated read errors. Both invocations must
agree. The native components also reject 27 source and 13 prefix inputs
with no output and each reports exit 3 for a real descriptor read error.

### Why the larger profile stays disabled

The non-emitting layout audit counts 861 art calls, 1,814 literals and
1,759 other calls in the pinned 31,545-byte #219 source. With one
index per expression node, the proposed parser ranges are 492–582
for names, 583–673 for arities, 674–32,218 for bytes, 32,219 for the
EOF probe and 32,220–36,653 for indices. Separate writer offsets and
arities occupy 2,164–2,255 and 2,256–2,346. The audit checks for
overlap and rejects negative or overflowing sizes. These ranges cover
only the named allocations. They do not size or authorize a full AST,
an emitted image or any external input.

Even 91 literal-only arts plus the scalar entry would need 92 nodes
and 1,840 body bytes. The real 4,434 expression nodes alone would
require 39,906 bytes of visit checks with this encoding. Expanding a
declaration table cannot resolve the 1,488-byte body or 248-byte prefix
limits. Source admission, recursive call and control-flow support, a
verified larger representation and an execution budget remain open.

## Unchanged parser bump body

    node --max-old-space-size=256 compiler/experimental/bridge/package-check.js --bump

This separate Linux x64 gate compiles the exact opening of parse.runelle
through the end of `art bump`, including `bad` and `ch`. The test adds
a scalar entry and, for some cases, earlier-only helper declarations
after that unchanged slice. It retains the v7 by-value scanner snapshots.
The compiler receives source text. No helper name selects a lowering.

In private v8 each declaration carries a statement block before its
required return expression. A count byte from zero through two precedes
each block. Tag 4 invokes an earlier nullary art. Tags 17 and 18 perform
the same checked scanner stores as v7. Tags 7 and 8 compare two Int
expressions with signed lt or eq, followed by two complete blocks.
At most two guards can be live. Empty arms emit a nop. No declaration,
binding, loop or early return is admitted in either arm. Both arms
are checked before an object can be emitted. The scalar entry remains
an expression. Only the selected arm executes, then the continuation
runs once unless a fault has already exited.

Parser cells 280–284 track block depth and count locations beyond the
prefix buffer. Writer cells 2089–2092 track depth and remaining counts
above the last body byte. Cell 2140 is the depth-zero fixup scratch
slot. Expression holes remain in 2141–2156. Two live guard offsets
are saved in 2157–2158 and cell 2159 tracks a single prefetched tag.
No statement overwrites the caller's pending fixup. GNU assembly
independently resolves labels. Before execution the gate checks exact
object and linked bytes, disassembles the object to verify every direct
edge lands on an instruction boundary, and rejects a mutation of each
relative displacement as data.

A block, join or return delimiter costs no visits. Expression and
call charges are shared across the invocation. Each statement guard
charges its comparison and operands. Including the call, bump needs
10 visits for EOF, 20 for a successful byte, 16 to refuse an excess
byte and four to reach a read error. Fixed acyclic call chains leave
exactly enough visits or one fewer for each of the four paths.
The independent reader model reaches the requested count with a
bounded zero prefix and checks one or two bumps. Additional entries
observe both cells, the following byte and ordering against overflow.

Each of two builds exercises 17 verified images on eight snapshots,
twice per invocation check. Per build the 136 outcomes include 58 Int,
14 Overflow, 40 Limit, 10 refusals and 14 read errors. The component
gate also requires 37 empty source refusals, 54 empty prefix refusals
and two descriptor read faults. The statement extension leaves the
41-art, 63-node, 8,192-byte input, 248-byte prefix, 1,488-byte body
and 10,000-visit limits unchanged.

The next parser helper, `eat()`, compares against cell 2. It needs
an independently checked expected-byte slot and the corresponding
initialization and updates. This gate does not qualify that slot,
scanner loops, the whole parser or the 91-art #219 compiler. The
fixed point still belongs to the pinned bootstrap compiler.

## Unchanged parser eat body

    node --max-old-space-size=256 compiler/experimental/bridge/package-check.js --eat

This opt-in Linux x64 gate compiles the exact opening of the pinned
parse.runelle through the end of `art eat`. The test adds a scalar entry
and sometimes small caller declarations. It retains the v8 statement
bounds and v7 four-byte snapshots. Both clean builds use the same
pinned seed and three native #219 generations. No source or fixture
argument is accepted by the command.

The private v9 profile owns the expected byte in R10D. The entry clears
it to zero once before any call, as in the zero-initialized bootstrap
cells. Earlier nullary arts share the register. Neither the caller nor
an input pointer supplies its initial contents. The linked disassembly
must match the independent assembler's register uses including exactly
one clear. Tag 19 reads cell 2 and costs two expression visits. Tag 20
is a standalone `put(2,literal)` followed by one byte. The call, index
and value consume three visits before the register changes. The parser
uses scratch cell 285 for at most three canonical decimal digits. The
parser and writer independently restrict stores to the 12 literals used
by the pinned parser. The test enumerates all 256 possible encoded
bytes. A zero default can be read but cannot be assigned. No new host
argument, addressable memory or external service is available.

A call to `eat()` uses seven visits to reach its branch decision. A
mismatch invokes `bad()` before any read, for ten visits total. On a
match, the unchanged `bump()` consumes the next byte or reports its
fault. Total costs are 17 for EOF, 27 for a successful byte, 23 for
excess input and 11 for a read error. Acyclic call chains exercise
each path exactly at and one visit beyond the 10,000-visit limit.
Checks compare a separate scanner model and reader-state oracle with
the hosted component decoders and verified native executions. They
also observe the following byte, count, lookahead, expected byte across
calls and the order of mismatch versus overflow and pending read errors.

Each build verifies 30 fixed fixture images through independent GNU
assembly, complete object and executable bytes, disassembly, relative
targets and static mutation controls. Eight snapshots per image yield
125 Int results, nine Overflow, 31 Limit, 62 refusal and 13 read-error
outcomes. The host calls each case twice to check reset. The components
reject 36 source inputs and 309 prefixes with empty output and detect
two descriptor read errors. No damaged image is executed.

Next, the pinned `space()` adds the numeric results of four equality
tests. The scalar profile currently admits those comparisons only as
predicates. The following `skip()` needs bounded while execution. No
loop, user recursion, public ABI or capacity change is included. The
91-art source remains beyond this scalar profile.

## Unchanged space and skip bodies

    node --max-old-space-size=256 compiler/experimental/bridge/package-check.js --space

This Linux x64 opt-in gate builds the private v10 parser and ELF writer
twice and checks the opening of the pinned parse.runelle through
`art skip`. The scalar entry and fuel probes are test drivers. Numeric
`eq` in an expression (tag 21) evaluates its Int operands once from
left to right. It produces zero or one using a 32-bit comparison, SETE
and zero extension, as in the pinned bootstrap compiler. A failed left
operand prevents the right one from running. Typed guard equality
keeps tag 8. The predicate costs 24 visits including its call and
recognizes only tab, LF, CR and space. A fixed host checks EOF and all
256 bytes with and without a pending read error.

The sole statement before an art's return may be
`while predicate(){step()}` once per program. Both calls must resolve
to earlier nullary Int arts. Tag 22 carries just their two ordinals.
The parser tracks the loop in cell 286 after its byte scratch. The
writer uses 2093–2095 after the block counters for the loop flag, head
and outer statement count. Both stages count the two static call nodes.
At depth one the existing checked call emitter and forward fixup slot
are available. The writer computes both relative offsets inside the
1,488-byte code limit. The backward edge lands on the guard fuel
charge. Every completed iteration spends at least four of the shared
10,000 visits across the two calls and their returns. No recursive
calls, nested loops or new loop counter service are admitted.

For plain system input the pinned compiler tests numeric truth without
a separate limit-header tick. The scalar profile retains its own
expression budget. A zero-trip skip costs 26 visits. One consumed byte
followed by a nonspace costs 70, EOF after whitespace costs 60, and
excess input fails at 41. Tight call chains check 10,000 and 10,001
visits for both helpers. The cursor tests cover consecutive whitespace,
lookahead preservation, read errors and the 8,192-byte count limit.

Per build, independent assembly, whole-object, linked image, disassembly
and target checks precede execution of 18 fixed images. Eight snapshots
each yield 78 Int, 22 Overflow, 19 Limit, 22 refusal and three read-error
outcomes. The host repeats each case to check isolation. The parser and
writer reject 270 sources and 361 prefixes with empty output, including
the 244 unauthorized cell 2 byte values in each format. All 12 authorized
values remain available. Damaged objects are checked only as data.

The next parser path is the unchanged next/open/end chain combining
eat, skip and cell 2. Beyond it, emit needs owned prefix length and
indexed storage, and digit needs numeric less-than and bitwise AND.
The scalar profile still limits input to 8,192 bytes, 41 declarations,
63 nodes and 248 prefix bytes. It cannot compile the full 91-art,
31,545-byte compiler. The historical seed and public behavior are
unchanged.

## Unchanged next, open and end bodies

    node --max-old-space-size=256 compiler/experimental/bridge/package-check.js --next

This opt-in Linux x64 gate uses the exact v10 parser and writer pins
from `--space`. The first nine declarations of parse.runelle through
`art end` occupy 56 scalar nodes. Only the final test expression is
appended. Both components check the existing limits. The gate accepts
63 nodes and 8,192 source bytes together and rejects either excess.
Separate 41- and 42-art tables both fit below 248 prefix bytes and 63
nodes, isolating the declaration bound.

Each of two builds checks eight linked images against independent
assembly, complete ELF bytes, disassembly, control targets and hashes.
The test host repeats each of 20 fixed snapshots. A private SysV wrapper
calls the unchanged scalar entry and captures volatile registers before
C can clobber them. It returns the scalar value and a 48-bit observation
in RAX and RDX. From high to low, the fields are remaining fuel (14),
expected delimiter (8), remaining bytes (3), count (14) and lookahead
plus one (9). The host checks the observation even on faults. It emits
no trace bytes. The independent cursor model computes the fields from
the snapshot, delimiter sequence and source visit costs.

A call to open or end spends four visits before next. Next spends one
before eat. A mismatch costs another ten and prevents both the read and
skip. On a match the first read occurs after seven visits inside eat.
A read fault preserves lookahead. At count 8,192 EOF is still accepted,
while a further byte replaces lookahead before refusal. After success
skip tests the new lookahead and consumes whitespace. The paired driver
checks replacement of the expected delimiter and preservation of the
first nonspace byte on the same cursor. Ordering probes place overflow
on each side of open.

Per build, 160 observations yield 30 Int results, 30 Overflow, 85
refusals and 15 read errors. The components reject 14 sources and 42
prefixes with empty output and detect two descriptor read errors.
The isolated emit body is among the refusals. It needs checked ownership
of length cell 3, pending byte cell 4 and the 248-byte staging region
starting at cell 32. This profile has no such access. The full parser
and the 91-art compiler still exceed the scalar limits.

## Bootstrap staging ownership prerequisite

    node --max-old-space-size=256 compiler/experimental/bridge/package-check.js --stage

This Linux x64 opt-in gate uses two independent builds of the pinned
#219 bootstrap compiler. Each third generation compiles the first ten
unchanged parser helpers through `emit()` and the parser's final drain
with a fixed test driver. The source, 1,933 code bytes, 2,624-byte ELF
object and linked image are pinned. Independent assembly, service and
control checks and a hosted interpreter preflight precede execution.
Only synthetic data goes through the existing private pipes.

The test driver takes a seed byte and a count byte followed by a pair
of parentheses and optional whitespace inside and after the pair.
It consumes the opening delimiter before staging, and checks the
closing delimiter and EOF before writing. The first byte is the seed,
then each byte is its zero-based position. The only staged store is to
32 plus the current length in cell 3, after checking length below 248.
Cell 4 holds the pending byte. The last possible store is 279. Cells
0–2 retain scanner state, 8 holds the test count and 9 the drain cursor.
Each native invocation gets a new process and the existing runtime's
zeroed cells. The independent model owns a fresh 248-byte array and
clears it on completion or failure. A failed native invocation must
produce empty stdout. No memory erasure after process exit is assumed.

The private test header gives 496 taken-loop ticks. With n staged bytes
and w spaces, success costs 2n + w. On valid framing the scanner count
is 4 + w. The driver checks 2n + count ≤ 500 before the first write,
so the drain cannot exhaust its budget partway through. This is specific
to these fixtures and working test pipes. Each build checks 290 native
runs including all seed bytes, 247–249 appends, malformed framing, EOF,
descriptor failure and exhaustion before or after staging. Expected
outcomes are 269 successes, 16 refusals, one read fault and four loop
limits. The interpreter also checks nine late read-error scenarios.
Only the hosted trace observes internal writes, reads and ticks directly.
Native checks compare exact process status and output bytes.

The separate scalar visitor checks all 19 possible remaining budgets
from zero to 18 at lengths 0, 247 and 248. A successful call consumes
18 visits. The byte store completes at 12 and the length commits at
18. A full buffer refuses at eight. These 57 checks use the existing
10,000-visit model and a bounded acyclic prelude. They do not execute
scalar machine code for the new stores.

The scalar v10 compiler still rejects the isolated helper. A scalar
lowering needs a private frame for length, pending byte and 248 bytes,
with checked indexed store and discard on every trap. Even after that
step, the full helper prefix uses 56 + 18 nodes before the driver,
above the 63-node cap. The 41-declaration limit is unchanged.
