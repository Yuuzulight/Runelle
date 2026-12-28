# Native forms with one or two Int fields

Typed return extension based on b0dd9f1e. The compiler itself uses only the prior grammar. The
forms.json cases use the existing native status and hex-output schema.
They are independent expectations. The overlap matrix still describes
the earlier compiler. Its Point example here expects process status 42.

Declare up to 32 forms before use, each with one or two distinct lowercase
field names of type Int. Type names start uppercase and continue with lowercase letters,
up to six letters total. Int and Bool are reserved. The scanner represents type
names by negating their lowercase token, and reserves -2 for generate.
The six-letter prefix genera has raw base-32 value 240588353.

Tags 1 through 32 denote declaration identity. Zero denotes the existing
integer representation. Tag 63 denotes Bool (see RESULTS.md). Art and
root results follow the comparison compatibility rules. Form values are
supported as arguments, non-entry art results and expression temporaries. Locals remain Int.
The existing limit of four arguments per call is unchanged.

## Native layout

A single field stays in EAX as before. A pair occupies RAX with the first
signed Int32 in bits 0..31 and the second in bits 32..63. Both layouts
use one eight-byte argument slot. No heap allocation or runtime tag is
required. Parameter loads for pairs use REX.W to preserve both halves
when forwarding to another art.

The constructor evaluates both expressions in declaration order, even
when the result is immediately projected. Each must pass the Int check.
After evaluating the first, push RAX. Evaluate the second, then store
EAX at [RSP+4] and pop RAX. This temporary slot is balanced before the
caller pushes its argument. Existing checked arithmetic applies separately
to each expression. Packing performs no signed arithmetic.

Projection checks the field token against the declared form. For pairs,
mov eax,eax keeps the first field or shr rax,32 selects the second.
Both paths preserve the selected Int32 bit pattern and clear the type tag.
Single-field projection still emits no instructions.

The former rejection of a two-field declaration in forms.json now expects
success. Additional cases cover a third field rejection, distinct names,
same-shape nominal mismatch, forwarding, read order and overflow in
either field. Historical replay logs predate these expectations.

| Cells | Purpose |
| --- | --- |
| 60 | Expression result tag |
| 61..63 | Form count, search cursor, matched tag |
| 64..65 | Shifted argument signature and resolved signature |
| 66..69 | Current parameter tags in declaration order |
| 70 | Signature accumulator |
| 1400..2423 | Low 24 bits are the code offset, upper byte is the result tag |
| 2500..3523 | Existing arity in low three bits plus six bits per parameter above it |
| 3600..3631 and 3632..3663 | Type names and first field names by tag minus one |
| 3664..3695 | Second field names by tag minus one, zero for single-field forms |

The last parameter occupies the lowest six tag bits. Int-only signatures
retain their original numeric arity. The caller saves the tag sequence
in the former callee-name stack cell below target and remaining count,
so inner lookups cannot overwrite it. Cell 83 still holds only arity.
For integration with Int locals, call scalar() after each initializer
and set cell 60 to zero on local loads. No runtime or seed changes.

## Nominal returns and integration

A non-entry art may declare Int or a previously declared form. The
compiler records the result before parsing the body so recursive calls
see the same signature. It checks the final expression against that exact
tag. The entry art still declares Int, so its jump target has tag zero.
A direct root must project or consume a returned form before exit.

The address table stores offset + tag * 2^24. Declaration rejects an
offset that cannot fit. The largest tag is 32, so packing stays within
signed Int32. This encoding does not extend the runtime code buffer.
Nested calls preserve the packed target in the existing parser slot.
Only the low 24 bits enter rel32 arithmetic, and the upper byte supplies
cell 60 before projection. Returning a pair requires the complete RAX.
Local cleanup pops RCX, frame cleanup restores RBP, and the call-depth
increment touches R14D. None of these operations overwrite RAX.

Keep the loop-budget implementation's dynamic entry displacement, cells
18 and 19, R13D budget and runtime save/restore sequence. The return
patch adds no counter, register or stack slot. Apply only the loop changes
from an older one-field branch so the pair loads and projections survive.
A normal call still consumes one depth unit and restores it on return.
Only loop iterations should consume loop budget.

### Pending verification

Use the prior native compiler for the first build and compare stages two
and three. Replay forms.json through the existing forms suite, including
two successive 512-deep calls and the 513th-call failure (status 5).
Replay depth, frames, results and the complete bootstrap suite. The final two forms.json fixtures cover loop
integration using the following source with hex input 0100. Expect hex
output 41 and status 42 with limit 1. With limit 0 expect empty output
and status 6.

    system limit 1 form P(x:Int,y:Int)
    art make()->P{while read(){write(65)} return generate P(1,42)}
    return make().y
