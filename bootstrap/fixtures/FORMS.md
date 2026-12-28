# Native forms with one or two Int fields

Two-field extension based on a418507c. The compiler itself uses only the prior grammar. The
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
supported as arguments and expression temporaries. Locals remain Int.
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
| 2500..3523 | Existing arity in low three bits plus six bits per parameter above it |
| 3600..3631 and 3632..3663 | Type names and first field names by tag minus one |
| 3664..3695 | Second field names by tag minus one, zero for single-field forms |

The last parameter occupies the lowest six tag bits. Int-only signatures
retain their original numeric arity. The caller saves the tag sequence
in the former callee-name stack cell below target and remaining count,
so inner lookups cannot overwrite it. Cell 83 still holds only arity.
For integration with Int locals, call scalar() after each initializer
and set cell 60 to zero on local loads. No runtime or seed changes.
