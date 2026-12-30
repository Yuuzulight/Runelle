# Wide calls and two repeat sites

Opt in with a single flag on top of b7136b80b0b2fef545b48a3bc1d0d27c23c68fd5.
The existing one-site --wide-calls and eight-parameter --two-repeats
profiles retain their limits. No flags compose. The new profile admits
up to 16 parameters, two static repeat sites across frames, eight
functions, 32 values and 64 instructions per function, branch depth
four and the existing scalar source and typed validator bounds.
Both original and optimized modules must fit. No recursion or effects.

From the repository root with a trusted checkout and Node 24:

    d=compiler/experimental/typed-slots
    printf '%s\n' 'program fn f(a:Int,b:Int,c:Int,d:Int,e:Int,g:Int,h:Int,x:Int,i:Int)->Int{return add(x,i)} fn s(x:Int,i:Int)->Int{return f(0,0,0,0,0,0,0,x,i)} return repeat(2,repeat(2,1,s),s)' > example-wide.runelle
    node "$d/source.js" linux-x64 --wide-pairs < example-wide.runelle > wide.o
    node "$d/image.js" linux-x64 --wide-pairs < example-wide.runelle > wide.elf
    node "$d/../typed-wasm/source.js" wasm32-unknown-unknown --wide-pairs < example-wide.runelle > wide.wasm

Append --optimize after --wide-pairs for checked folding. The commands
only build. Linux x64 uses the same GNU tools and fixed static snapshot
driver as IMAGE.md. The ELF reports two 16-byte little-endian observations
(signed 64-bit outcome and unsigned 64-bit remaining fuel, starting at
10,000 each time). No arbitrary image or module is accepted for replay.

## Closed qualification on Linux x64

    node "$d/wide-refusals.js"
    node "$d/linux-proof.js" --wide-pairs > wide-native.log
    node "$d/image-proof.js" --wide-pairs > wide-static.log
    sha256sum wide-native.log wide-static.log
    node "$d/qualify.js" linux-x64

The first three gates are separate from historical qualification.
The fixed corpus includes 16 prior wide sources and eight additional
two-site sources in both modes. The latter cover sequential and nested
steps, zero, either first fault, bad inner count, exactly 10,000 fuel and
one iteration over budget. Object-linked Linux execution and import-free
Node V8 each compare 48 builds at 160 budgets to original and selected
typed IR. The hosted evaluator checks full-budget outcomes. The 48
static executables use only the full budget, giving 96 observations.
The image check compares CLI and API builds against the independent ELF
layout and pins before executing the checked, unlinked inode.

The fixed driver starts with aligned rsp, reserves 32 bytes and checks
rsp after both calls. The additional static audit walks the generated
GNU assembly for each frame, including unselected arms. It checks saved
rbp, 128 local bytes, reversed argument loads, odd padding, 16-byte
alignment before calls, parameter offsets, loop accumulator/index,
normal cleanup and carry exits through leave. Exact GNU text equality
binds this audit to the emitted bytes. This is a check of the closed
emitter templates, not a verifier for arbitrary machine code or an
independent live register probe. Refusal mutations are never executed.

Repeated report SHA-256 on Node 24.22.3, V8 13.6.233.17-node.63, GNU
binutils 2.44 (native and Wasm together, then static):

    6b0f717183b967be84b399dab2e7fcc069ca045d40461682e126d5457f7eb291
    c1c0864693a95b4b719645e51b13ced56db9d409ecd3fdb81fc8b2b46e1e9dd1

No wide-pair Windows, Darwin, Rust or other Wasm engine qualification.
