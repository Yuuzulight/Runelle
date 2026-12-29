# Checked mixed-threshold loop on Windows x64

[Run 52527371859](https://github.com/Yuuzulight/Runelle/actions/runs/52527371859/job/162511752627)
used harness `81d61d7198fc4c406205cc99ec61f71bc2f0e10e`, baseline #132
`78343140c43cd5a33df013b165dd7cc74688de08` and candidate #134
`9b1319e44c0f7390734372828ec5422526706dc9`. The [artifact](https://github.com/Yuuzulight/Runelle/actions/runs/52527371859/artifacts/18147560794)
and job log contain the inputs, QPC counts, toolchain versions and linked listings.
This is one hosted VM (Intel Xeon 6973P-C, win25-vs2026, MSVC 19.52.37032,
rustc 1.101.0) and one private leaf. The compiler defaults are unchanged.

## Correctness before timing

[Run 52487186771](https://github.com/Yuuzulight/Runelle/actions/runs/52487186771)
stopped on the row boundary check. [Run 52487757723](https://github.com/Yuuzulight/Runelle/actions/runs/52487757723)
captured two seven-byte compares at offsets 6 and 23. DUMPBIN put each
seventh byte on a line of its own. Run `node benchmarks/windows/pair134-check.js PATH_TO_132`
from the harness checkout to replay the captured rows and 32 rejection cases.
The offline byte-free listing is synthetic. Windows obtains both listings
directly from DUMPBIN on the same linked range.

The parser requires six slots before a continuation, a 15-byte instruction
limit, contiguous addresses, matching instruction labels and exact coverage of
the verified PE symbol. Independent MASM, COFF, PE and ABI checks still run.
There were 496 probe calls, 1,148 preflight results and 1,835,008 timed checks.
Each arm used 31 edge cases and the same 256 successful inputs. Each timed
batch repeated those inputs 256 times with checksum 10813636864.

## Seven interleaved rounds

Nanoseconds per checked call include the shared call, result check and
checksum overhead. Columns stay fixed here even though the run varied order.

| Round | #132 | #134 | Checked C | Checked Rust |
| --- | ---: | ---: | ---: | ---: |
| 1 | 449.638 | 433.682 | 457.503 | 422.993 |
| 2 | 451.413 | 428.194 | 438.789 | 420.711 |
| 3 | 467.563 | 443.315 | 500.491 | 443.048 |
| 4 | 556.314 | 463.681 | 529.443 | 420.934 |
| 5 | 451.556 | 448.265 | 460.783 | 420.331 |
| 6 | 455.209 | 431.183 | 484.875 | 443.791 |
| 7 | 665.378 | 440.628 | 467.183 | 456.873 |
| Median | 455.209 | 440.628 | 467.183 | 422.993 |
| Linked bytes | 92 | 80 | 80 | 72 |

#134 won 7/7 against #132 and C, and 2/7 against Rust. Median paired
peer time divided by #134 time was 1.055, 1.060 and 0.983 respectively.
The #132 outliers make the margin uncertain. No general throughput or
cross-platform conclusion follows from this single run.
