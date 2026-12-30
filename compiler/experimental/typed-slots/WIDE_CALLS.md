# Checked wide helper calls on Linux x64

This separate opt-in experiment starts at edfc2e9941d0e2da2c65fe3418eb8091c5e220ec.
The source parser and typed validator already admit up to 16 parameters.
Only the private Linux x64 helper path gains arities 9 through 16.
The public CLI, nullary program entry, budget and result ABI, 8-function
limit, 32 values per frame and single entry repeat site stay unchanged.
The ordinary and two-repeat profiles keep their eight-argument cap.
No wide static image, Windows, Darwin or Wasm qualification is implied.

From the repo root on Linux x64 with Node 24 and GNU binutils:

    d=compiler/experimental/typed-slots
    echo 'program fn f(a:Int,b:Int,c:Int,d:Int,e:Int,g:Int,h:Int,i:Int,j:Int)->Int{return sub(j,a)} return f(1,2,3,4,5,6,7,8,9)' | node "$d/source.js" linux-x64 --wide-calls --optimize > wide.o
    node "$d/linux-proof.js" --wide-calls > wide.log
    sha256sum wide.log
    node "$d/qualify.js" linux-x64

The first command emits a relocatable object. Omit --optimize for unfused
IR. The separate wide proof takes only fixed fixtures. The historical
qualification remains independent. With Node 24.22.3 and GNU as 2.44 the
wide log SHA-256 was
`9a84c8574b49010d4e6a26480888aef64b27da45350dbfb96979c81fd71b9c2a`.

Argument expressions execute in SSA order. Only their stored words are
pushed in reverse, with padding for odd arities. Parameter indices 14
and 15 need positive offsets 128 and 136 from rbp. Both 15 and 16 words
need an outgoing area of 128 bytes including padding, so cleanup uses
a positive 32-bit immediate. Each active frame uses 128 local bytes,
16 saved frame/return bytes and at most 128 outgoing bytes. Earlier-only
calls bound active frames to eight, including repeat steps.

The proof compares independent GNU assembly with emitted and linked code
before running each trusted program. Sixteen sources in both modes cover
arity 8 through 16, Bool and Int results, forwarded arguments, faults in
different argument positions, a callee overflow and calls in a repeat step.
Each build checks outcomes and remaining fuel against both original and
selected typed IR at 160 budgets, including the transition to completion.
Full-budget expectations also come from the hosted source evaluator.
Refusals include malformed IR and a dead second repeat before optimization.
