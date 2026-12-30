# Checked repeat allocation

Opt-in experiment based on 8c5cab359eba5f512cf6404f36d93ed4cad31696.
Only the Linux x64 object, Linux static image and direct Wasm commands
accept --allocated. The ordinary CLI and all previous profiles retain
their limits. Use Node 24 in a trusted checkout, from the repository root:

    d=compiler/experimental/typed-slots
    printf '%s\n' 'program fn s(x:Int,i:Int)->Int{return add(x,i)} fn r(x:Int)->Int{return repeat(2,repeat(2,repeat(2,x,s),s),s)} return repeat(2,repeat(2,r(1),s),s)' > loops.runelle
    node "$d/source.js" linux-x64 --allocated < loops.runelle > loops.o
    node "$d/image.js" linux-x64 --allocated < loops.runelle > loops.elf
    node "$d/../typed-wasm/source.js" wasm32-unknown-unknown --allocated < loops.runelle > loops.wasm

Append --optimize to request checked folding. The five-site example
returns 6 with 9,957 fuel remaining. Linux requirements are in IMAGE.md.
No source command accepts executable input or runs the output.

## Bound and storage

The planner validates all functions, assigns immutable slots, then scans
instructions in definition order, visiting both arms of each conditional.
The representation uses a 16-bit mask per conflict row. Each repeat owns
one bit and a distinct loop/exit label pair. Sixteen is a conservative
representation limit, not a language guarantee. The seventeenth site is
rejected before optimizing, even in unused functions or dead arms.
Optimized IR is independently validated and allocated again. Existing
limits still apply, including eight functions, sixteen arguments, 32
values and 64 instructions per frame, four branch levels and 8192 source
bytes. Some source shapes hit these limits before filling the mask.

Each earlier-only call contributes its callee's reachable sites. A repeat
can overlap every site reached by its step, including through ordinary
calls. Both directions are recorded. The planner rejects any conflict
inside one frame. A count or seed finishes before its enclosing loop
starts. Sequential loops also finish before the next begins. The planner
takes the maximum live depth across alternatives and adds one only on
a repeat edge. This is a conservative static bound even for zero counts.

Wasm allocates two i32 scratch locals only in frames that own repeat sites.
The index and accumulator are reset at each site. All final values stay
in separate immutable SSA slots. Linux uses the existing aligned 16-byte
step argument area while the loop is live. Each activation has a distinct
stack or local frame. Seven simultaneous loops are possible across eight
frames. For Linux, including the outer return address, at most eight
144-byte frames plus seven 128-byte outgoing areas consume 2,048 bytes.
For the seven-live-loop fixture the bound is 1,264 bytes. The 16-site
split fixture has a live bound of one and 464 bytes of stack.

The validator requires a positive minimum cost per completed function.
All activations share the original 10,000 fuel budget. No extra loop
charges are inserted. Invalid counts retain the remaining budget and
fault propagation stops before later work.

## Independent checks

    node "$d/allocated-check.js"
    node "$d/linux-proof.js" --allocated > allocated-native.log
    node "$d/image-proof.js" --allocated > allocated-static.log
    sha256sum allocated-native.log allocated-static.log

The first command independently enumerates static call paths over checked
IR, including shared callees and both branches. It compares frame, slot,
reachability, conflict, stack and live bounds. The 96 seeded generated
graphs and 17 capacity cases are data-only. Rejected inputs are never
linked or executed. The other commands run only the closed 24-source
corpus in both modes. They compare GNU-assembled and linked instructions,
pinned CLI and API bytes, hosted outcomes, original and optimized typed
results, native Linux and V8 results and fuel over 160 budgets. Separate
static verification checks the independent ELF layout and observes each
verified image twice at full fuel. The exact-budget success and one-over
fault use ten sequential identity loops with 9,970 or 9,971 inner steps.

Ordered report hashes on Node 24.22.3 and GNU binutils 2.44:

    e0ee757c595f82aa69da5f7d4edd1e9f27bb7dc77b92009957a3e6a7664bc2fd
    560021950610b9da1ce009175996fd0dd779b6e6604efa828b751bb4056e80ef

Windows, macOS, other Wasm engines and Rust are outside this proof.
