# Bounded two-operand Int32 frontend

Use `require('./wide/bridge').compile(bytes)` for the opt-in path. It returns
the same {records,ir} or {fault} interface as the 32-byte Int32 compiler.
The old entry and its adapter retain their 32-byte limit. The host links
trusted compiler fragments, passes raw bytes separately and adapts the
Runelle-produced rows to the existing scalar verifier.

## Derivation and limits

The prefix before a call takes 15 bytes including both separators.
The three-letter operator, parentheses and comma take six. Two signed
decimal Int32 literals require at most 11 bytes each in canonical spelling.
The local bound is therefore 15 + 6 + 11 + 11 = 43 bytes. MAX and MIN in
one call use 42. Two MIN operands use all 43. Extra whitespace or leading
zeroes count toward the same bound. No trailing newline fits at 43.

The maximum canonical two-negative call needs 12 non-EOF tokens including
the header whitespace. Keep the 16-token limit, depth two, two calls and
five nodes. The nested offset radix is 44 so a start offset above 32
remains distinct from a saved parent. Both nested offsets are at most 42,
so even 42 * 44 + 42 fits Int32. The 256-byte input container, compiler
source cap of 8192 characters, 10000 expression units, 4096 copied slots
and result caps (depth 8, 512 visits, 4096 JSON bytes) remain unchanged.

The legacy lexer repeats over the full input for each word or whitespace
token and twice for a number. Simply widening the input would multiply
those scans. The Runelle Walk instead carries one pending token and the
parser state. At most 43 outer iterations classify each new byte or extend
the pending token. A boundary flushes it into the parser. Decimal conversion
revisits only disjoint numeric spans. The scanner counts whitespace and
preserves the original number suffix and arrow rules. It captures the full
17th token for diagnostic 12. It stops processing after an earlier error.
The final flush precedes EOF. Diagnostic 11 spans [43,length) for input
lengths 44 through 256. Larger containers raise InputLimit.

No lexer token collections are copied. The AST and Code each require at
most 1 + 2 + 3 + 4 + 5 = 15 copied slots. A single producer shares fuel
across scanning, literal conversion, parsing and lowering. The structural
bounds do not prove a particular fuel remainder. Limit remains a compiler
fault. No quota is reset between phases.

## Runtime and verification scope

Both extrema are valid constants. Range failures in either operand produce
diagnostic 13 with the signed source span and no instructions. MIN minus
one, MAX minus negative one and MIN plus negative one must instead yield
ordered checked IR, with Overflow only at evaluation. Nearby valid results
include MIN and MAX. A negative immediate or result is distinct from a
negative frontend fault. The native handoff is verified IR only after a
successful compile. This checkpoint includes no native run.

After clearance, run separately under fresh serial offline guards.

    node --permission --allow-fs-read=. nested/nested.test.js
    node --permission --allow-fs-read=. int32/int32.test.js
    node --permission --allow-fs-read=. wide/wide.test.js

The new suite specifies exact rows and IR independently, checks arithmetic
with BigInt and the existing interpreter, and includes malformed operands,
offsets above 32, exact 43/44-byte and 16/17-token boundaries and legacy
rejection. The linked producer measures 6813 ASCII bytes. Padding to 8192
passes and 8193 fails with Source. Under the shared 10000 fuel cap, the
test wrapper repeats an identity step after lowering. Last passing and
first Limit counts are 4567/4568 for edge, 4456/4457 for shifted,
5854/5855 for the numeric lookahead fault and 5655/5656 for MAX minus
negative one. These counts include wrapper overhead and apply only to
those fixtures. Arithmetic overflow occurs when running the target.
