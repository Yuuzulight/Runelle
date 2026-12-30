# Checked scalar calls with up to four repeat sites

This opt-in Linux x64 and direct Wasm experiment starts from
9c87f2fcc5fc2b14b0002f26b7d259654d738612. It retains the wide profile's
16 parameters, 8 earlier-only functions including the entry, 32 immutable
values and 64 instructions per frame, 4 branch levels, 8192 source bytes
and 10,000 fuel. The default and existing flags keep their original limits.

The planner counts repeat instructions across the entire module, including
unused functions and both arms. Optimized builds check this before folding
and again on the resulting module. Each site may run many times. The IR
validator requires a positive minimum function cost and strictly earlier
step targets with the signature (T, Int) -> T. All activations share fuel.
A suspended iteration cannot be overwritten by a sibling in its own frame.
The body runs in a separate activation, and the result is stored in its
own SSA slot before another site starts. Linux saves the accumulator and
index in a 16-byte outgoing area. Wasm resets both scratch locals per site.
No ABI, instruction encoding, language operator or runtime checks changed.

## Build from checked source

Run from the checkout root with Node 24. The object and static commands
require Linux x64. The static command requires the trusted GNU tools from
IMAGE.md. These commands only build.

    d=compiler/experimental/typed-slots
    printf '%s\n' 'program fn s(x:Int,i:Int)->Int{return add(x,i)} fn a(x:Int,i:Int)->Int{return repeat(2,x,s)} fn b(x:Int,i:Int)->Int{return repeat(2,x,a)} fn c(x:Int,i:Int)->Int{return repeat(2,x,b)} return repeat(2,1,c)' > four.runelle
    node "$d/source.js" linux-x64 --four-sites < four.runelle > four.o
    node "$d/image.js" linux-x64 --four-sites < four.runelle > four.elf
    node "$d/../typed-wasm/source.js" wasm32-unknown-unknown --four-sites < four.runelle > four.wasm

Append --optimize for checked folding. The example has four active loops
at maximum depth. Its result is 9 with 9,907 fuel left at full budget.

## Closed replay

    node "$d/four-refusals.js"
    node "$d/linux-proof.js" --four-sites > four-native.log
    node "$d/image-proof.js" --four-sites > four-static.log
    sha256sum four-native.log four-static.log

The 14 fixed programs each run in both modes. The first replay compares GNU
assembly with emitted and linked instructions and compares native and Node
V8 observations against the selected and original typed interpreters at
160 budgets per build. Full-budget expectations also use the hosted source
evaluator. The static gate requires independent image layout, exact linker
bytes and the pinned source, object and image before executing the same
verified inode twice at fixed fuel. Cases include Bool branches, sibling
and nested calls, count and seed order, competing faults, four sites among
16 arguments, and the success-to-Limit boundary. Four nested identity
sites cost 9 expression visits plus 3 outer steps plus the inner count.
9,988 inner iterations succeed exactly and 9,989 exhaust fuel.

Repeated ordered report SHA-256 with Node 24.22.3 and GNU binutils 2.44:

    bc7ef5ccb5598717db94a0f4461120c100129b89443e163b1376f9518d4a23ba
    bde2ee411cad00c442f2711c1e812aec79aea479959dde490b02750f106a1ebb

No four-site native Windows, macOS, Rust, alternate Wasm engine or
production CLI qualification is implied.
