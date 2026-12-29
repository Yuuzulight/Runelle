# Sixteen1 and ModuleSixteen1

Private Linux x64 experiment on #178 at 7c0bd65edda0608d286ab0d5342fcf2170bb7f0c.
Run in a trusted checkout with Node, GNU binutils and cc.

    node --test compiler/experimental/form-*.test.js collections.test.js iterators.test.js data.test.js system.test.js compiler/scalar.test.js generics.test.js traits.test.js modules.test.js compiler/module-profile.test.js
    node compiler/experimental/linux-x64.test.js

## Statistics slice

The fixed module suite supplies the original ascii and bounds sources
explicitly. It checks these declarations and callbacks against the
pinned statistics example.

    struct Sample(code:Int)
    collection Samples(Sample,16)
    collection Values(Int,16)
    fn digit(s:Sample,i:Int)->Bool { return isDigit(s.code) }
    fn value(s:Sample,i:Int)->Int { return sub(s.code,48) }
    fn plus(total:Int,v:Int,i:Int)->Int { return add(total,v) }

The entry builds Samples from synthetic codes and evaluates
`filter(digit).map(Values,value).fold(0,plus)`. For digits 0 through 9
followed by 0 through 5 the sum is 60 in 389 visits. Fuel 388 gives
Limit. A mixed 16-code input gives 45 in 339 visits. Index 15 of the
full mapped output is 5, index 16 faults with Bounds and the seventeenth
push faults with Capacity before iteration. Empty input returns zero.

## Bounded representation

The new profiles require at least one capacity in 9–16. Every collection
in such a program uses the same 80-byte by-value layout, even if its
own declared capacity is smaller. That capacity and its nominal element
type still control operations. Existing profiles retain their prior
limits and layouts. The unchanged interpreter accepts 64 and rejects 65.
The default compiler continues to refuse these programs.

The length and 16 fields occupy 17 little-endian words. The smallest
16-byte-aligned size is 80 bytes. Live element i starts at 4 + 4i,
so the last word ends at byte 67. The unused lanes and final 12 bytes
are zero. A field is an Int, canonical Bool or the complete single
scalar field of a nominal record. Typed constructor and projection
visits are retained. Test codecs check independent decoding, ownership,
malformed lengths, nominal mismatches, bounds, padding and shared
storage refusal. No external collection bytes enter generated code.

A private call pushes arguments in source order. A scalar or Sample
occupies 16 bytes and a collection occupies 80. For (N,Int,N,Bool)
the offsets above the frame pointer are 128, 112, 32 and 16. Collections
return through XMM0–XMM4. Callers preserve all live operands on the
stack. The source audit counts blocks independently from the IR's byte
calculation and the emitter tracks actual stack changes. In the alias
fixture two extensions of the same 15-item receiver survive together,
giving 1523 in 68 visits with a 544-byte entry peak.

Filter and map keep a separate 80-byte builder below the 80-byte
receiver. The length guard precedes each receiver load at 84 + 4i.
Offsets 128, 132, 136, 140 and 144 require signed disp32 encoding.
The highest read ends at byte 147 inside the receiver. Map stores
directly at the corresponding result offset. Filter checks its cursor
against the number of earlier steps before storing. These callbacks
need 160 bytes plus 32 argument bytes and a 16-byte call frame plus
callee peak. The full statistics slice peaks at 320 bytes below the
entry frame pointer. Fold keeps the receiver across seed evaluation
and passes three 16-byte arguments. Text and stack remain capped at
64 KiB each. The wrapper and entry frame are included in the stack gate.

One construction of a 15-element receiver costs 120 slots. Another
31 groups of eight length-16 copies cost 3,968. Eight singleton pushes
fill the final eight slots. One further copy faults. The suite checks
both sides of these visit boundaries and the 10,000-visit ceiling.
Independent AST assembly and complete ELF, linked symbol and mutation
checks precede trusted fixture execution under the ABI probe.

## Limits

Only the bounded collection expression qualifies. The full statistics
program still needs Batch with a collection field, two-field Stats,
aggregate repeat state, validated Bytes and string output in one profile.
There are no changes to public grammar, ABI, host access or production.

## Observed Linux x64 results

All 112 tests passed without skips, including the previous 106 tests.
34 standalone programs gave 1,312 interpreter comparisons and 4,760
native matches. Eight closed module programs gave 1,960 interpreter
comparisons and 1,168 native matches. All 62,704 earlier native records
and 35 direct scalar executions matched. The eight-code Sample and
scalar controls still returned 13 in 165 and 145 visits respectively.
