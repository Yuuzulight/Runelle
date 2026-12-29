# LastUse1 input-size sweep

Keep #201 opt-in. The extra twelve stack transfers on an empty repeat are real. Their whole-call cost was small and inconsistent across the two workloads in the longer empty-only check. A zero-trip selector would add control flow on every invocation and would need to preserve count and seed evaluation, including faults. Neither workload has a compile-time trip count. In general the repeat count can differ from input size. These measurements give no dependable basis for switching versions. Statistics stays on #196 and was outside this experiment.

## Seven paired rounds per cell

Cells show median paired percent time saved by #201 versus #199, then rounds faster out of seven. Negative values mean slower. At 16 bytes and every larger sampled size all four medians favored #201. Shorter results varied, including the 8-byte full meter. This is a sampled pattern on two programs, with no universal break-even point.

| Bytes | Meter prepared | Meter full | Threshold prepared | Threshold full |
|---:|---:|---:|---:|---:|
| 0 | 1.95% (4/7) | -26.4% (1/7) | 27.07% (5/7) | 15.42% (5/7) |
| 1 | -3.01% (3/7) | -7.43% (2/7) | -20.55% (2/7) | 4.07% (4/7) |
| 2 | -0.24% (3/7) | 16.91% (4/7) | 27.4% (6/7) | 17.09% (5/7) |
| 4 | 21.48% (5/7) | 2.71% (4/7) | 23.06% (7/7) | -5.98% (3/7) |
| 8 | 10.37% (5/7) | -23.7% (3/7) | 26.89% (6/7) | 11.61% (5/7) |
| 16 | 9.65% (5/7) | 11.74% (5/7) | 24.47% (5/7) | 3.05% (6/7) |
| 64 | 6.14% (5/7) | 5.15% (5/7) | 23.24% (7/7) | 23.78% (7/7) |
| 128 | 16.89% (6/7) | 24.13% (7/7) | 35.59% (6/7) | 28.68% (6/7) |
| 256 | 24.23% (7/7) | 17.77% (7/7) | 26.62% (6/7) | 12.61% (5/7) |

## Empty-only follow-up

The initial full meter loss of 26.4% and simultaneous scan gain of 15.42% prompted one longer check. Twelve new balanced rounds used 144,000 calls per sample. The two runs are reported separately. Deltas are paired #201 minus #199 in ns per call.

| Empty | Median delta | Median time saved | Faster |
|---|---:|---:|---:|
| Meter prepared | +1.0 | −1.64% | 5/12 |
| Meter full | +4.6 | −2.13% | 5/12 |
| Threshold prepared | +2.9 | −7.16% | 5/12 |
| Threshold full | −3.5 | +1.51% | 7/12 |

The archived #201 [meter](../stats-last-use/meter-last-use-trace.csv) and [scan](../stats-last-use/scan-last-use-trace.csv) traces and their forward counterparts show six extra vector stores for the seed and six extra loads for the detached return at zero iterations. Meter transfers rise from 40 to 52 and scan from 24 to 36. Both add 14 instructions with unchanged calls, fuel checks and payload reads. For these loop bodies the per-iteration saving is 13 transfers (six spill, six reload and two head transfers replaced by one store). Thus the predicted net extra count is 12 − 13 × iterations. One iteration already saves one transfer. Both archived 256-iteration traces per program save 3,316. Counts explain the opportunity, without isolating instruction latency.

## Qualification and timing

The harness checks the unchanged meter and threshold sources and all four emitted objects against [pinned hashes](../stats-last-use/confirm.json). It assembles separate references, checks ELF and linked code and uses the existing ABI probe and checked host. Each size uses twelve synthetic rows (0, 127, 128 and 255 fills, four ramps and four seeded streams). Empty rows coincide. The meter alternates two rates from the first bytes with missing rates zero. The scan counts bytes above 127.

Each qualification covers 216 source/input rows at 16 budgets including cuts before and inside atomic formatting, exact success and 10,000. Some cuts coincide. The interpreter runs unchanged sources at full budget and burns spare visits with a pure prefix at lower budgets. The closed value formula and interpreter agree with the IR across 3,456 records including 2,972 Limit cases. Both native paths match all 6,912 encoded records combined, including fuel spent and cleared failures. checks.csv gives outputs, costs and hashes over each row's 16 records. The follow-up rechecked identical records. Timing uses successful full-budget inputs only.

CPU 2 on one AMD EPYC 9V74 Linux host. See sweep.json for tool versions, commits and corpus hash. The original stats-bench host clock excludes compilation and startup. Prepared includes the by-value ABI probe, program, formatting and light result consumption. Full includes fresh input preparation, validation and copying plus result copying and full consumption. Each round shuffles jobs and runs ABBA or BAAB per cell, equal calls within a cell. The report averages each variant's two samples within the round and computes median paired savings as 100 × (1 − last-use / forward). Independently reported medians can differ from paired deltas. There are 252 initial and 48 follow-up balanced comparisons. Shared-host noise limits precision.

From compiler/experimental on Linux x64, audit archived data or reproduce in a fresh directory with an available logical CPU.

```sh
python3 stats-sweep/report.py
python3 stats-sweep/report.py --empty
here=$PWD
cd "$(mktemp -d)"
taskset -c 2 node "$here/stats-sweep/run.js"
taskset -c 2 node "$here/stats-sweep/run.js" --empty
cp "$here/stats-sweep/report.py" .
python3 report.py
python3 report.py --empty
```

Use --check on the first node command for qualification alone. No compiler, default or public interface changes.
