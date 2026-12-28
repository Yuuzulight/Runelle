# Single-field forms experiment

Based on de88211. The compiler itself uses only the prior grammar. The
forms.json cases use the existing native status and hex-output schema.
They are independent expectations. The overlap matrix still describes
the earlier compiler. Its Point example here expects process status 42.

Declare up to 32 forms before use, each with one lowercase field of type
Int. Type names start uppercase and continue with lowercase letters,
up to six letters total. Int is reserved. The scanner represents type
names by negating their lowercase token, and reserves -2 for generate.
The six-letter prefix genera has raw base-32 value 240588353.

Tags 1 through 32 denote declaration identity. Zero denotes the existing
integer representation. Tag 63 denotes Bool (see RESULTS.md). Art and
root results follow the comparison compatibility rules. A field selection checks its name and clears
the tag. Construction and projection need no extra machine instructions.
The payload stays in EAX or one eight-byte argument slot.

| Cells | Purpose |
| --- | --- |
| 60 | Expression result tag |
| 61..63 | Form count, search cursor, matched tag |
| 64..65 | Shifted argument signature and resolved signature |
| 66..69 | Current parameter tags in declaration order |
| 70 | Signature accumulator |
| 2500..3523 | Existing arity in low three bits plus six bits per parameter above it |
| 3600..3631 and 3632..3663 | Type names and field names by tag minus one |

The last parameter occupies the lowest six tag bits. Int-only signatures
retain their original numeric arity. The caller saves the tag sequence
in the former callee-name stack cell below target and remaining count,
so inner lookups cannot overwrite it. Cell 83 still holds only arity.
For integration with Int locals, call scalar() after each initializer
and set cell 60 to zero on local loads. No runtime or seed changes.
