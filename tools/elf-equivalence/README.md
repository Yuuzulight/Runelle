# Linux x64 linked symbol checks

From a trusted checkout, run `node tools/elf-equivalence/local.js` for the
optional local GNU nm comparison. It selects the original Forms1 and Choose1
fixtures (44), PairInput1/2/3 programs (8, 13 and 9), direct scalar fixtures (35) and fixed statistics builder (1).
Each invocation requires the original nm symbol, independent readelf and
objdump reports, the same file offset and identical assembler bytes. It
rejects duplicate and non-global symbols on both paths. This probe accepts
no input binaries. It runs separately from normal qualification and has no
fallback or retry.

The Linux qualification now uses GNU readelf -W -S -s and objdump -h -t.
The ELF global function and BFD global text symbol must independently
match the reference size, with exactly one execute and one .text row per
report. Both tools must agree on symbol address, section address, size and
file position. Require the complete function inside the section and compare
every instruction against independent assembler output before execution.
Existing object validation, execution checks, tool timeouts and platform
refusals stay in place. The statistics builder also requires the pinned
segment bytes, entry point, program headers and exact function offset.

Run `node --test compiler/experimental/form-object-check.test.js` to check
the report and byte mutations without executing any altered input. This
change covers the Linux qualification and statistics builder only. Separate
historical benchmark tooling and other object formats are unchanged.
