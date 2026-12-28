# Immutable strings and interpolation

Use the strings header after program, program input Bytes, or module NAME
and before imports. It enables String as a type in that unit. Without this
header existing identifiers such as String keep their meaning.

    node cli.js run examples/strings/report.runelle
    node cli.js run examples/strings/label.runelle

The expected first result is "count=42/64 ok=true" followed by a space and
U+2713. The second is "item #7". The JS run API returns the string without
the CLI's trailing newline.

## Syntax

    program strings
    fn display(x:Int,b:Bool)->String { return "value=${x} enabled=${b}" }
    return display(-7,true)

Each hole names exactly one parameter, match binding or local constant.
Int uses signed decimal and Bool uses true or false. Holes reject expressions,
whitespace, property access and calls (Interpolation), missing names (Unknown)
and non-Int/Bool values including String (InterpolationType). No host expression
evaluation occurs. A dollar not followed by an opening brace is literal.

Double-quoted literals support the following escapes.

    \"    quote
    \\    backslash
    \$    literal dollar, so \${x} is literal text
    \n    newline
    \r    carriage return
    \t    tab
    \u{1F642}    Unicode scalar with one to six hexadecimal digits

Preserve scalar values without normalization. Raw C0 controls and DEL fail
with StringControl. Unpaired surrogate code units in literals, escaped
surrogates and values above U+10FFFF fail with StringUnicode. StringEscape
reports malformed escapes and StringEnd reports a missing closing quote.
The CLI rejects malformed UTF-8 text files with InvalidUtf8 before decoding.
Binary input remains a separate Bytes view with no automatic conversion.

## Work and storage

The existing 8192 UTF-16 source-unit limit bounds tokenization per unit.
The scanner counts decoded literal UTF-8 bytes before appending each scalar.
Static text above 4096 bytes in one literal fails even in dead code.
At most 32 holes per template are admitted (StringHoles).

At runtime all calls and modules share a cumulative 4096 UTF-8 byte allowance
and the existing 10000 fuel units. Evaluating a template charges one visit
plus one per hole in order. Before formatting or joining, the interpreter
computes exact output size using premeasured literal bytes, bounded integer
digit counts and Bool widths. It checks remaining bytes (StringLimit) then
charges one extra fuel unit per output byte (Limit). A discarded result
still consumes both budgets. Returning or passing an existing immutable
string incurs ordinary expression visits without another rendering charge.
Untaken branches do not render. These are logical limits, not heap measurements.

String values can be passed through functions, records and collections and
returned at the root. Module exports remain Int and Bool only. Constant
initializers, string-valued holes, indexing, concatenation, text decoding
and general formatting are outside this increment. The scalar verifier,
replay and shared emitter reject a standalone strings header, even unused,
with UnsupportedStrings. Modules retain UnsupportedModules. The separate
job backends reject pure program syntax with Syntax.

Fixtures are in strings.test.js and compiler/verify-input.js.
