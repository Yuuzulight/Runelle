# Native checked-task-v1 launcher review

Linux x64 only, using [the R12 provider](R12.md) and the checked pass from 7d07343d277ae14ffec5ae45b9ec24b7342c85d8. This sibling installer is opt-in. Keep the original 122-file provider and the reference driver as separate installations. Use a trusted checkout, authenticated matching provider, private empty destination and trusted system toolchain. Install requires Python 3.11+, C++17 and the reference build prerequisites. Consumer commands require the matching host linker and libraries, including libstdc++. The Linux launcher uses /proc/self/exe.

    python3 -I tools/stage6/checked-task/install-native.py "$SDK" "$NEW"
    python3 -B tests/checked-task/verify.py "$NEW"
    python3 -I tests/checked-task/native.py "$NEW"
    python3 -B tests/async-v1/installed.py "$NEW"
    python3 -B tests/stage6-installed-taskloop.py "$NEW"
    "$NEW/bin/runelle2" check tests/checked-task/positive.runelle --task-profile checked-task-v1
    "$NEW/bin/runelle2" run tests/checked-task/positive.runelle --task-profile checked-task-v1
    "$NEW/bin/runelle2" build tests/checked-task/positive.runelle --task-profile checked-task-v1 --emit-exe ./fresh-example

The native launcher reserves profile options before the explicit argument separator. Ordinary invocations delegate to the original CLI. The installer reuses all reference bootstrap and provider validations and compiles the new contract digest and component tables into a native binary. Authenticate the whole resulting kit including the launcher independently before use. Local hashes do not sign or authorize distribution. The review assumes an immutable trusted kit, private working directories and normal trusted host tools. No shared cache or caller-supplied object is accepted in checked mode.

The original bytes go to the same checked rc6 pass. The launcher binds its site offsets and callback symbols to the input, compiler and effect policy through the pinned contract. It checks the staged files again before and after linking, retains the object and executable digests in memory, and only publishes a new executable. See README.md for the closed grammar. Historical trusted-only callback probes still expose the original limitations when the selector is absent. The checked denial corpus is complemented by role-marked inner mutations. No claims for owned context moves, helpers, socket operations, arbitrary callback graphs, other operating systems or production signing.
