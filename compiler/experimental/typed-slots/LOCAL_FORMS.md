# Checked local form projection

Separate draft on 2039f24cce9df8a3b3405c8dc816e92b538e5b33. Run from the repository root with Node 24 on Linux x64 and GNU binutils plus cc.

```sh
d=compiler/experimental/typed-slots
printf '%s\n' 'system form P(a:Int,b:Bool) return P(3,false).a' > example.runelle
node "$d/source.js" linux-x64 --local-forms < example.runelle > example.o
node "$d/../typed-wasm/source.js" wasm32-unknown-unknown --local-forms --optimize < example.runelle > example.wasm
node "$d/local-form-check.js"
node "$d/linux-proof.js" --local-forms
```

All five compiler commands accept the optional trailing --optimize. The outputs use the existing allocated scalar ELF object and import-free Wasm conventions. No public CLI, foreign record, module loader or target ABI changes.

## Admission and order

SPEC_1_0.md and README.md define positional nominal forms and complete receiver evaluation. runelle/pure.js parse checks all declarations and both arms with an empty module list. parseScalar still refuses data. local-form.js accepts one through four flat forms with one through eight Int or Bool fields each. Only constructors and same-nominal conditional receivers can supply a projected form. Scalar projections may themselves be arguments. All helper signatures and the entry result stay scalar. No enum, aggregate storage, aggregate calls, input, imports, strings, constants, contracts, traits or generic definitions.

The projection visit charges before its receiver. A conditional charges and evaluates its test once, then passes the same field selection into the chosen arm. A constructor charges before evaluating every argument once in declaration order. Only then does the selected SSA id become the result. Discarded fields can exhaust fuel or fault. The compiler validates the resulting scalar module and checks the allocated profile before folding and again on the final schedule. Existing bounds include 8192 source bytes, eight functions including entry, 16 helper arguments, 64 instructions and 32 values per function, four branch levels, 16 static repeats and 10000 fuel.

## Replay

Fourteen fixed programs in both modes cover projection in helpers and repeat steps, positional selection, conditionals, competing faults, invalid counts, and exact and exhausted 10000 fuel. The hosted interpreter runs original programs and source wrappers that consume a known prefix of the budget near exhaustion and near each short program's completion. Hand-counted visits predict remaining fuel for every tested budget. The typed evaluator, verified Linux probe and actual Node V8 observe result and remaining fuel at 160 budgets per build. The Linux proof checks GNU assembler bytes, ELF layout and linked symbol before calling the fixed probe. Source, object and Wasm hashes are pinned in local-form-pins.json.

Expected totals are 90 empty-output CLI refusals and 4480 observations per backend. The independent source oracle checks values and faults. The hosted API does not expose remaining fuel. Apple Silicon, Rust and other Wasm engines have no qualification for this new flag.

## Static Linux and Win64 extension

Based on 2dac880b69e6bd865cc3132e92ef8b82a82a787d. Use the same example and d variable above.

```sh
node "$d/image.js" linux-x64 --local-forms < example.runelle > example.elf
node "$d/win64-source.js" windows-x64 --local-forms < example.runelle > example.obj
node "$d/image-proof.js" --local-forms
node "$d/win64-proof.js" --local-forms
node "$d/win64-abi.js" --local-forms --check-only
```

The static command verifies the object against separately assembled instructions and the complete linked file against an independent ELF layout. Replay binds all 28 builds to the original source and object pins and local-images.json. Only the verified fixed images run, each returning two observations with the full 10000 budget.

The Linux-hosted Win64 checks require GNU ld with i386pep. They compare GNU assembly, CLI COFF, reproducible PE links and unwind tables, then model the disassembly at 160 budgets. win64-local-pins.json binds each source, COFF hash, frame starts and packed trace. Native qualification requires a separate Windows x64 VS 2022 developer prompt run from repository root with Node 24.

```cmd
node compiler/experimental/typed-slots/win64-abi.js --local-forms
```

Require all 4480 register-canary calls and 280 controlled virtual unwinds across 40 frames. The probe verifies reproducible MSVC links and the linked code and unwind metadata before execution. No asynchronous exception handling claim.

## Intel macOS extension

Based on 1a933a7912c222b70c2ffd663c59f53ee171cb41. The private Darwin command emits a single-section x86_64 Mach-O object using the existing scalar register convention. From the repository root, use the same example and d variable above.

```sh
node "$d/darwin-source.js" darwin-x64 --local-forms < example.runelle > example-mac.o
node "$d/mac-wide-proof.js" darwin-x64 --local-forms --check-only
```

The offline check compares all 28 CLI objects with fresh builds, validates headers, section, symbol, padding and code, checks stack arguments and compares 160 budgets per build with independently counted source visits and frozen Win64 traces. The text pin is SHA-256 of the newline-joined ordered sha256 values from the 28 JSON rows of linux-proof.js --local-forms, with no final newline. That Linux replay compares every instruction with GNU as. The object pin uses the same scheme on Mach-O bytes.

For native replay on Intel hardware with Xcode command line tools, run the following without --check-only.

```sh
node "$d/mac-wide-proof.js" darwin-x64 --local-forms
```

The fixed probe rejects translation. It links twice, verifies ad hoc signatures, compares complete images and checks linked guard and function bytes before execution. Require 28 signed reproducible images and 4480 comparisons, including alignment, stack restoration, six nonvolatile registers, result or first fault and remaining fuel. Reproducibility applies to the same toolchain. No Darwin unwind guarantee or Apple Silicon local-form support.
