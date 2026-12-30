# First nm call comparison

Standalone Linux x64 observation on the frozen #240 test. Run
`node tools/nm-order/run.js` from this trusted checkout with the same
GNU tools as the original Forms1 qualification. No caller files or
arguments are accepted.

At the first Forms1 symbol check the preload measures two sequential
`nm -S main` calls with the same options, private directories and
5000 ms deadline. The first file is a pinned relocatable scalar object
for `program return 0`, never linked or executed. The second is the
unmodified test's freshly linked Incantation executable. Its object is
pinned separately because linker output can vary across hosts.

After both calls, readelf independently establishes the unique global
execute function, its address, section and exact size (89 and 356 bytes
respectively). Compare its bytes with the pinned code. Require nm to
report a single T execute with the same address and size for each file.
If either call fails, preserve failure after collecting the other result.
No retry or fallback. Otherwise the original linked validation, objdump,
tamper checks, execution and remaining fixtures proceed as usual.

Only bounded summaries leave the launcher. Null stderr length on success
means execFileSync did not return stderr. Times cover process launch
through synchronous return. This single order tests whether a stall can
occur before nm sees the linked fixture. The object types differ and no
machine cache state is controlled. A fast second call cannot justify a
warmup, a timeout change or a release qualification claim.
