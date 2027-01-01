# R10 installed meter acceptance

[Targeted run 53160424722](https://github.com/Yuuzulight/Runelle/actions/runs/53160424722)
uses harness `0d013e23aa2be30cfd0fa8010ed6c2199cdac89c` and frozen
candidate `08f72d86e055485290f8ac0e19e7275bdb1539ad`. The push trigger
is limited to the review branch. No release artifacts are published.

The kit job bootstraps on Linux x64. Each native job verifies the archive and
inventory, links the compiler on its target, packages and verifies it again,
runs install-native.py and moves the prefix. It builds the existing software
consumer from that installation in a temporary directory. For SDL it reuses
the same entry and canvas objects after comparing the two backend interfaces
byte for byte. The session adapter comes from the pinned source checkout.
The hosted harness builds SDL 2.32.4 statically from digest-checked source.
The example's own dynamic SDL build script remains Linux x64 only.

Each passing host ran the unchanged check.py against three relocated binaries.
Each binary rejected five malformed invocations. The software and dummy
executables matched the independent RGB and PCM model for A, B, B, A
(`11251367061841384949` and `17842470703561853109`). The failure build
refused the second queued block in all four runs and closed with status 4
and empty output. These checks use synthetic events, surface readback and
accepted queue bytes. Physical display, OS input, GPU rendering and audible
playback remain untested.

SHA-256 values identify this run only.

| Native host | Target-linked archive | Software | SDL dummy | Queue refusal |
| --- | --- | --- | --- | --- |
| [Linux ARM64](https://github.com/Yuuzulight/Runelle/actions/runs/53160424722/job/164619649977) | `b91ba6bddde695fe682b1067026f31279d1ac4e5613933507cfb925592705e29` | `af0c7670c63f29d67cf960f8060ed8906c972bd897d550f83f17ab719345dc1d` | `f02966751ec80dde15c600dac107d4711676f5be63fa40fe6238cd24d9ec2700` | `f4dc944dfdfe788481c5ef2b244c790d4238cd01299d408d1a98f30830d06ec8` |
| [Windows x64](https://github.com/Yuuzulight/Runelle/actions/runs/53160424722/job/164619649996) | `1d782b2f4c01ac02f4824e840b98a57c7143a85f54512664031857c7b69f0a78` | `3172506e2c429b3fe49ecf0d99b2c168cd2c7fdea6d3b5029b442abbe447879e` | `b93934f1dbe89a06bc777913b402cd45437987a8a8fde26104a7fcd2f3c70f64` | `9aac52acab12960a8c3a57f1bd3b325d06f294985dae67248fc0a386da362e8f` |

[macOS ARM64](https://github.com/Yuuzulight/Runelle/actions/runs/53160424722/job/164619649934)
was queued at the initial evidence checkpoint. The cross-emitted kit alone
does not establish native execution.

Local Linux x64 also passed the existing software, dynamically linked SDL
dummy and sanitized queue-refusal checks against the R10 seed archive
`b8e9aab425c4dd7a52f1f2d043769ea0b4c724c7b729a46101edb86953576a2f`.
See the [meter instructions](../../../examples/stage6/meter/README.md).
