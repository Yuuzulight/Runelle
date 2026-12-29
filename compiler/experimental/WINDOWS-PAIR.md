# Experimental Windows x64 private Int32 pair leaf

This is a deliberately narrow opt-in native experiment:
`compilePair(source,'windows-x64')` in `windows-pair.js` produces a COFF
object and an Int type. It does not execute source, expose the default CLI,
change the closed native emitter, import host services, accept pointers,
or promise the more general Linux experimental pair implementation.

The existing scalar parser and typed IR verifier run first. The closed
root must be a direct call to the last function, with two literal Int zero
placeholders, two Int parameters and an Int result. Supported shapes:

* direct checked add/sub/mul/div of two bare Int parameters, including
  swapped or repeated parameters;
* direct Int atom (literal or parameter) or a checked add/sub/mul leaf
  with one Int literal and one bare parameter;
* signed division of a bare parameter by a positive power-of-two Int literal
  (1 through 2^30), truncating toward zero with a sign-selected bias;
* terminal lazy conditional comparing two Int atoms with signed `lt` or
  `eq`, and each arm exactly one of the non-repeat leaf forms above.
  The comparison uses EAX/R8D and does not modify RCX/RDX parameters.
  Emit a conditional branch before evaluating either arm; only the chosen
  arm can return or fault. No nested conditionals, user calls, compound
  expressions or loops in the arms;
* terminal repeat of the two distinct parameters as count and seed, with
  exactly one step art adding its distinct accumulator/index formals.
  No continuation or other operation follows the repeat;
* one bounded compound terminal repeat over distinct count/seed formals,
  with an earlier two-Int step whose body is a lazy `lt`/`eq` of Int atoms
  and both arms exactly one checked `add`/`sub`/`mul` of Int atoms
  (at least one param in each arm). No nested control, division, extra
  expressions or calls in the step. The same fixed cost applies on
  every selected path.

Other shapes reject rather than fall back to a not-yet-qualified ABI port.
In particular, general function calls, compound loop steps, arbitrary
divisors as literals, Bool results, effects and external inputs are
outside this private leaf experiment.

## ABI and checked semantics

`int64_t pairi32(int32_t a, int32_t b)` uses the Windows x64 calling
convention: low halves of RCX and RDX carry signed Int32 inputs. The result
is sign-extended in RAX. Positive 64-bit words 2147483648/2147483649/2147483650
mean Overflow/Division/Limit. Only volatile EAX, ECX, EDX, R8D and R9D are
used; the leaf never reads or writes stack or memory, invokes another
function, or uses caller shadow space. The compound step additionally
uses volatile R10D for an index; R8D holds count, R9D accumulator,
EAX/ECX scratch. LEA is register arithmetic only.

Direct arithmetic forms spend six nodes from the fresh 10000 fuel budget;
identity or constant uses fewer. A terminal simple conditional with one
binary comparison and one selected binary operation spends at most ten
nodes. The unselected arm is never evaluated, including any division or
overflow fault, and no continuation observes fuel. There is no stack,
call or speculative branchless evaluation in these forms. The
terminal repeat shape is the same mathematical special case as the
verified Linux terminal-leaf draft #116. The root, arguments, repeat and
inputs spend six units; each successful step spends three. A count
greater than 10000 (including negative signed counts via unsigned
comparison) faults before the loop. At count <=3331, triangular
`n*(n-1)/2` is representable as Int32. Monotonic prefix sums and a checked
final addition prove all step additions safe. Potential overflow or fuel
exhaustion takes the bounded checked replay, preserving the first fault.
The signed positive power-of-two bias follows #122's verified rule; only
negative dividends select the bias, then arithmetic right shift
truncates toward zero. No general division guard or fuel rule is weakened.

The compound terminal repeat charges six root/repeat nodes and exactly
seven nodes of each selected step: one `if`, one comparison and its two
atoms, one checked arithmetic operation and its two atoms. The two arm
costs are independently derived from verified typed IR by the fixture
checker. As with the source semantics, count outside 0..10000 faults
before a step. Completion is tested before exhaustion at index
floor((10000-6)/7)=1427. At that index a further step cannot complete,
and Limit precedes its arithmetic fault; earlier selected operations
still perform their signed hardware overflow checks immediately after
operation. Both arm guards remain, accumulator bounds are entirely
unknown and no arithmetic/fuel guard is elided. The only loop is this
fully checked replay, not a speculative range/formula optimization.

One narrower instruction-selection case is permitted when **both**
checked arm results are exactly the original accumulator plus one Int32
atom. A checked `add(x,t)` or `add(t,x)` qualifies because their two
atom reads have no effects or faults. A checked `sub(x,k)` qualifies only
for a literal k whose negation is representable as Int32; the mathematical
integer operation is then exactly `add(x,-k)`. No sample/range assumption
on the accumulator is made. An independent affine coefficient proof over
source/typed IR (accumulator, index, constant) checks the algebraic identity
for all signed inputs. The conditional branch chooses only its own addend,
then executes one checked `ADD R9D,ECX` with the original immediate `JO`
trap. The accumulator register is volatile and any wrapped value on JO is
unobservable because the original operation faults before any continuation.
The exact seven-node fuel cost and prior count handling remain intact. An
ineligible arm (e.g. variable subtraction, literal INT_MIN subtraction,
wrong accumulator identity, multiply) makes the *entire* previous loop code
fallback byte-for-byte. No unselected arithmetic is executed and each
iteration still has exactly one executed overflow check.

## Qualification

The regular x64.js object emitter is untouched. Compare all 27 closed
objects to the historical native COFF SHA256s in CI run 52444713445,
Windows job 162236071880 (#63), and preserve all 15 previous private
leaf COFF and instruction SHA256s from exact #128 run 52479906600,
Windows job 162351638000, plus all 25 prior #131 COFF and machine-code
hashes from exact run 52482252341, Windows job 162359473017. The previous #132 exact head
78343140c43cd5a33df013b165dd7cc74688de08, run 52483419625,
Windows job 162363404843, pins prior thirty objects: 26 remain byte-for-byte
unchanged; the four algebraically eligible compound shapes change. The new module checks every COFF field,
a single RX-compatible .text section, no relocations/imports and exactly
one pairi32 symbol. An independently authored trusted MASM reference is
assembled by ML64. The independent bounded instruction decoder compares
normalized machine instruction streams and each relative branch's exact
instruction-boundary target; it permits only equivalent exact scalar
forms. The linked map plus PE section mapping must identify the original
bytes of both leaf functions before the trusted executable can run.

Only fixed trusted numeric fixtures are executed. The independent BigInt
oracle and source interpreter cover 888 numeric pairs across 36 leaf
objects, including signed extrema, negative/nondivisible values, zero,
first overflow/division/limit faults, count/step fuel boundaries and
both outcomes of every lazy conditional, and compound repeat counts
0, 1, 1427, 1428, 10000, 10001 and negative, first/later signed MAX/MIN
faults, and first-fault order at the exact exhausted-step boundary.
Additional normalized and fallback shapes cover commuted/doubled
accumulator addition, subtraction of a negative representable literal,
unrepresentable negated literal, variable subtraction and a different
base. The independent typed affine proof distinguishes the six eligible
selected-adjustment cases from the five exact fallback compound shapes.
Explicit witnesses verify
unchosen division-by-zero and underflow are inert, while selected faults
return their original codes. Compare all old fixture bytes, exact
instruction groups/relative targets for new fixtures, and inert malformed
controls before executing native code. The
trusted caller probes both candidate and reference with clean and dirty
upper input halves. It reserves and checks 32-byte Windows caller shadow
space and pre-call 16-byte alignment; checks exact RSP preservation;
checks distinct full-width RBX, RBP, RSI, RDI, R12–R15 and XMM6–15 lane
canaries on each call. The caller uses a fixed table, not external
executables, files or byte inputs. Malformed object/decoder controls are
never packaged or executed. MSVC and Windows SDK absolute tool paths
come from the existing CI discovery step. No performance timing is
collected, no generic Windows pair support is claimed, and no production
compiler/CLI behavior changes.

### Monotone signed threshold experiment on #134

For a terminal compound repeat, each complete step still costs seven nodes
and whole-call overhead is six. The only potentially failing part of a step
is its selected checked integer operation. With an unsigned count at most
1,427, all steps fit. An invalid count or a larger count enters the original
checked loop with the original arguments. An earlier overflow can still win
over exhaustion.

For a strict comparison between the accumulator and a fixed signed cut,
the upper side must add a nonnegative constant or the zero-based index.
The lower side must add a nonpositive constant. Equality belongs to the
side determined by the original operand order. Successful updates stay
on the selected side by induction. The mathematical delta is then either
n times a constant or n times (n - 1) divided by two. Constant magnitudes
above 1,504,893 are excluded because the product must fit at every legal
fast count. The largest index product before division is 2,034,902.

A zero count gives zero delta. For other counts every partial sum is between
the seed and the mathematical endpoint. A fitting endpoint proves every
step fits. On signed overflow the original loop replays from the untouched
seed and count, preserving the first fault. All unproved shapes retain
the previous code. This private leaf exposes only the final result or fault.

The tests pin #134 output for all 36 previous fixtures and 11 new cases.
Four shapes receive a prefix after the argument loads. Removing just that
prefix must recover the exact prior text. The other 43 require exact COFF
and text equality. The original #134 benchmark fixture stays unchanged.
Additional native probes cover the last successful step and overflow on
either side of exhaustion. Run from the repository root with
`node --test compiler/experimental/windows-pair.test.js`. Native execution
requires Windows x64, ML64, RUNELLE_LINK and RUNELLE_KERNEL32.

#### Measured scope

[Windows job 162516260852](https://github.com/Yuuzulight/Runelle/actions/runs/52528698586/job/162516260852)
ran campaign `12a60549ede5d158b27decb788dd6561a1efaa31` using
candidate `f9e47a12820f993bc3597bf8e2beb5fcf51843f7`, #134
`9b1319e44c0f7390734372828ec5422526706dc9` and the #187 harness
`ac23802e22e8cd46da3e8276a7c2824d68688b94` with the checked-in
pin and metadata patch. The [raw results](https://github.com/Yuuzulight/Runelle/actions/runs/52528698586/artifacts/18148350880)
are also in the job log. The earlier #187 run used a different CPU.

The #134 linked loop loaded the threshold, moved the accumulator,
compared and selected an addend on every iteration. The previous Rust
control used a sign test and direct decrement or checked add. This
experiment removes the repeated decision and linear replay for all
256 successful benchmark inputs. The retained slow path increases
the measured leaf from 80 to 130 bytes (26 to 42 instructions).

Windows x64, hosted Xeon Platinum 8573C, QPC nanoseconds per call.
Seven interleaved rounds include call, result validation and checksum.
Every arm used 256 passes over identical data in each round.

| Round | #134 | Range | Checked C loop | Checked Rust loop |
| --- | ---: | ---: | ---: | ---: |
| 1 | 702.589 | 1.682 | 573.567 | 491.602 |
| 2 | 675.008 | 2.191 | 576.503 | 494.722 |
| 3 | 689.482 | 1.671 | 581.084 | 494.209 |
| 4 | 677.448 | 1.683 | 572.893 | 493.138 |
| 5 | 689.626 | 2.142 | 573.039 | 580.919 |
| 6 | 690.117 | 1.671 | 577.257 | 493.224 |
| 7 | 674.750 | 1.680 | 566.623 | 496.223 |
| Median | 689.482 | 1.682 | 573.567 | 494.209 |

The median paired #134/range ratio was 402.5. All 28 batches produced
checksum 10813636864. The benchmark retained 496 ABI calls, 1,148
preflight comparisons and 1,835,008 timed checks. Separate native
tests verified 47 objects, 1,782 inputs and 7,128 calls with MASM,
COFF, linked PE and ABI checks. Overflow and exhaustion are tested
outside the timed samples. No timing claim applies to those paths.

This compares different algorithms. A separate Linux x64 check with
the same leaf bytes under the Microsoft calling convention gave medians
of 738.68 ns for #134 and 1.86 ns for range. A GCC 14.2 C version using
the same closed form and checked replay took 1.73 ns under the host ABI.
The two constant-time cases used 16,384 passes per batch and #134 used
256. This check supports the effect of eliminating the loop. It cannot
establish a general advantage over equivalent C or Rust code.
