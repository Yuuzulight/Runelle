# Checked allocation for the private V3 leaf backend

    node --test compiler/experimental/bytes-allocation.test.js
    node --test compiler/experimental/bytes-explicit-native-v1.test.js

This experiment adds compileAllocated beside compileRepeat. Both consume the
same [V3 schedule](BYTES_EXPLICIT_V3.md). No compiler default, public input
contract or generated host call changes. Only closed fixtures run.

## Plan and independent validation

The canonical JSON plan contains version 1, a digest of the verified schedule
and ordered [definition, location] pairs. The digest prevents accidental plan
mix-ups. Both the planner and validator first verify V3 against the wire.
A valid digest alone cannot authorize an assignment.

The linear scan places reads before writes at each row. Constants stay
immediate and the input token never enters the pool. Parameter and return
aliases extend their original definition's interval. The root has a final
read. Both arms are serialized conservatively, so arm-local values can reuse
locations when their intervals end but a later sibling use can keep an
outer value alive longer than necessary. Loop count, accumulator and index
stay reserved through exit. A first-free search uses R10D, R11D, ESI then
slots 0 through 223. Count is stack-only for the memory comparison.
The existing 1024-byte stack frame and offsets 128 through 1020 stay fixed.
Exceeding the pool fails compilation. No row supplies a byte offset.

The independent checker tracks symbolic owners forward without computing
intervals. Each materialized write replaces a location's owner. A later
read, including through an alias, must find its exact owner. Thus an
overlapping write that destroys a needed value fails even when types agree.
The checker admits any safe assignment satisfying the constraints. The
producer chooses deterministically.

* A branch snapshots entry state. Each yield consumes the selected result
  before the join store. Only equal owners on both paths survive the join.
  The encoder transfers the selected value through EAX.
* At loop entry all three control values must occupy distinct homes. The
  step can see only its two parameter bindings and its own fresh definitions,
  as enforced by V3. The checker requires the carried locations intact
  before the latch commits its two updates. Intersecting the entry and
  completed-body states accounts for zero trips and removes all body-local
  owners. No read can rely on a prior iteration's temporary. Outer values
  needed after the loop must survive both paths. The same argument applies
  recursively to nested loops.
* The generated function is a SysV leaf. Source calls expand inline, so
  there is no machine call that can clobber caller-saved live registers.
  Arithmetic uses EAX and ECX, division also destroys EDX, RDI holds the
  snapshot and R8D and R9D count reads and visits. All are excluded, as
  are RSP and callee-saved registers. Adding actual calls requires a new
  clobber proof. No opcode can insert one here.

The native variant changes only loads, stores and their assignments.
No visits, operand evaluations, conditional edges or fault checks move.
The reference assembler walks the checked source tree, independently numbers
visits, checks assignment IDs in emission order and emits symbolic locations
from the verified assignment. It shares the assignment as a constraint,
not the encoder or its traversal. GNU as text, the full ELF layout and the
linked symbol must agree before execution. The previous V3 backend supplies
a separate native record. The allocation verifier, interpreter and explicit
model provide independent semantic checks.

## Static evidence

All 95 original schedules pass deterministic allocation. Negative controls
include live sibling and parameter conflicts, one-arm clobbers, nested loop
interference, wrong register classes, a stale plan and a forged native entry.
A pressure test reaches slot 223 and rejects one more simultaneously required
location. This last case is a compilation check only.

For pinned PCM the 28 materialized definitions use three registers and
three distinct stack slots. The accumulator and index occupy R10D and R11D.
GNU objdump -d -Mintel on the two ELF objects shows 68 versus 20 static
RSP-relative references and 1316 versus 1106 text bytes. These counts do
not measure dynamic memory traffic. The code still moves operands through
scratch registers and reserves the original frame.

## Native results

The three original corpora ran unchanged. The allocation variant additionally
ran their 130 programs through the V3 checker and the new native entry.
All 2254 records matched unallocated V3, including 2124 present inputs
with 638 language faults and 130 missing inputs. The receiver rejected
1820 malformed frames. All 577 PCM records also matched the specialized
backend. The combined experimental run passed 62 tests. The additional
spill-boundary case was subsequently added and passed in a separate
four-test allocation run.

Both V3 builds passed the same [batch witness](wav-witness/BATCH.md) on
76 synthetic decisions and four cross-batch cases. The main corpus used
2099 dispatches for 65754 executed chunks in each build. Both runs used
the same external Mana pin. No source from Mana is included here.

## Matched timing

From wav-witness with the external file specified in its README, run

    taskset -c 2 node run.js --allocation < /path/to/pinned/whisper-guards.js
    taskset -c 2 node run.js --allocation-confirm < /path/to/pinned/whisper-guards.js

[Six quick pairs](wav-witness/allocation-quick.csv) and
[twelve confirmation pairs](wav-witness/allocation-confirm.csv) used CPU 2
on one cloud AMD EPYC 9V74 Linux 6.18.64 host with Node 24.22.3, GCC 14.2.0
and binutils 2.44. AB runs unallocated V3 first and BA reverses both pairs.
Each method had one warm-up batch. The quiet and late cases use 32 frames
of 256 bytes. Early uses the first frame of the same 8192-byte payload size.
The signed pattern alternates ±1 with +2 at offset 0 or 8190 for loud cases.
The raw clock covers 65536 calls plus checksum accumulation over already
owned frames. The wrapper clock includes the pinned container checks,
batch transfer, frame preparation, native calls and result handling.
It does not include I/O or decoding.

The late raw kernel won all six quick pairs, prompting one confirmation
run. The following table reports confirmation medians only. Ratios are
medians of paired allocated/prior times. Wins count lower allocated times.

| Case | Prior ns/call | Allocated ns/call | Raw ratio | Wins | Prior µs/WAV | Allocated µs/WAV | Wrapper ratio | Wins |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Quiet | 896 | 790 | 0.894 | 10/12 | 36.76 | 32.41 | 0.928 | 8/12 |
| Early | 187 | 171 | 1.008 | 6/12 | 3.03 | 2.88 | 0.944 | 8/12 |
| Late | 955 | 877 | 0.904 | 12/12 | 36.58 | 32.55 | 0.949 | 9/12 |

The clearest signal was the late raw kernel, with confirmation ratios from
0.691 to 0.953. Early raw results were mixed. All wrapper ranges straddled
parity, including 0.691 to 1.674 for quiet. The results support further
compiler testing, with no general wrapper gain or application migration
conclusion. The comparison is solely between the two V3 builds.
