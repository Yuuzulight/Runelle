# Typed scalar compatibility manifest

Review in first-parent order on top of `8c5cab359eba5f512cf6404f36d93ed4cad31696`. These commits share CLI dispatch, lowering and replay files. Preserve the chain when comparing with other work. No combined branch or public entrypoint is required.

| Profile | Linux object and V8 | Static Linux and Win64 | Intel macOS | Builds | Observations per budgeted backend |
|---|---|---|---|---:|---:|
| [--allocated](ALLOCATED_X64.md) | 48ad847 | 48ad847 static, 2039f24 Win64 | 2039f24 | 48 | 7680 |
| [--local-forms](LOCAL_FORMS.md) | 2dac880 | 1a933a7 | 4e16b16 | 28 | 4480 |
| [--local-match](LOCAL_MATCH.md) | b5a6a4f | 46ebbc6 | this revision | 32 | 5120 |

Each build has 160 budgets. Static Linux instead checks two full-budget observations per build. Counts include both optimization modes. Historical native evidence belongs to the indicated revisions. Check the hosted Intel job on the exact new revision before claiming execution.

| Commit in order | Hosted evidence |
|---|---|
| `48ad8476d551af7d67c6fd2ff1add863603a1a2e` | Local Linux and Wasm |
| `2039f24cce9df8a3b3405c8dc816e92b538e5b33` | [Windows and Intel](https://github.com/Yuuzulight/Runelle/actions/runs/52679769693) |
| `2dac880b69e6bd865cc3132e92ef8b82a82a787d` | Local Linux and Wasm |
| `1a933a7912c222b70c2ffd663c59f53ee171cb41` | [Windows](https://github.com/Yuuzulight/Runelle/actions/runs/52681147069) |
| `4e16b16fe17c3c83e4660552003ec29c306c5b0f` | [Intel](https://github.com/Yuuzulight/Runelle/actions/runs/52681612141) |
| `b5a6a4f7647110bc889c58a810d3d4bed7f294ec` | Local Linux and Wasm |
| `46ebbc6c02c5b6a7a481bba95025a717b2fddb83` | [Windows](https://github.com/Yuuzulight/Runelle/actions/runs/52683002651) |
| Revision adding this file | [Intel replay](https://github.com/Yuuzulight/Runelle/actions/workflows/typed-match-intel.yml) |

Select exactly one flag. All paths validate scalar IR and share repeat-layout.js. Limits are 8192 source bytes, eight functions including entry, 16 arguments, 32 values and 64 instructions per frame, four branch levels, 16 static repeat sites including dead code, at most seven suspended loops and 10000 fuel. A program can reach other limits first.

Forms admit one to four flat nominal declarations with up to eight scalar fields. Matches admit one to four enums with two to four variants, absent or scalar payloads and one conditional constructor leaf per tag. Both keep aggregates local. No mixed profiles, external data ABI, Apple Silicon target or asynchronous unwinding guarantee.

Use linux-proof.js and image-proof.js with the selected flag on Linux. For offline Win64 checks use win64-proof.js and win64-abi.js with --check-only on the latter. For offline Intel use mac-wide-proof.js darwin-x64 with the flag and --check-only. Native gates omit --check-only on their respective hosts. Only fixed fixtures are executed.
