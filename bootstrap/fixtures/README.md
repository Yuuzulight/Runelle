# Bootstrap fixtures

Each cases.json source is the complete ASCII text of the corresponding .runelle file in order below. Supply each source separately, with fresh zeroed memory for each program run. Decode input and output as hex bytes without adding a newline. Empty strings mean zero bytes.

* literal and changed differ by one digit. Recompile each and expect 2a then 2b.
* branch runs twice with different input. loop independently counts from zero.
* echo runs with binary data and empty input. The final read checks for a spurious zero at EOF.
* order consumes 9 then 4, computes 42 minus 3 and compares negative one to zero.
* helpers calls through two earlier definitions. Status 7 is normal completion.
* cells checks the last valid cell, the put result and isolation from cell zero.
* high and low must compile and abort at runtime with any nonzero status. The string "nonzero" denotes this predicate.
* overflow and product must compile and abort at runtime with status 3. All four abort cases must emit only 41. The following write of 42 hex must never run.
* late, semicolon and arity have invalid set to true. Expect compiler status 2. Discard all compiler stdout on failure, even if a valid prefix already produced bytes. Never package or run a failed compilation.

Every case without invalid requires compiler status zero before packaging. Its output and status refer to the resulting program. Expectations are hand-derived.