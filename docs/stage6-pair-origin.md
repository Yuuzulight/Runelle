# Trusted pair export checks

The [version 2 contract](stage6-pair.md) still requires host approval of the
library, its path and every dependency before loading. The selected adapter
must export both names itself. A wrapper may call its dependency normally
from inside its own typed function. Keep the dependency's symbols distinct
from the wrapper's two exports.

* On glibc Linux x64 and ARM64, compile the runtime as its own translation
  unit with R6_TRUSTED_PAIR defined before system headers. The bridge uses
  dlinfo and dladdr1 to compare each symbol's link map with the selected
  module. It accepts an eight-byte ELF data object and an ordinary function.
  Indirect functions or ambiguous alias metadata can fail this check.
* Darwin limits pair lookup with RTLD_FIRST. Avoid re-export directives.
* Windows x64 requires the resolved addresses to belong to the selected
  module's image allocation. Export forwarding to a second DLL is refused.

Only Linux checks symbol type and data width here. No platform checks the
C prototype from machine code. Compile adapters against a matching header.
The host must guarantee the signature data is readable and the function
obeys its prototype. No loader check authenticates executable code or
prevents constructor effects. The generic discovery API stays separate.

Open failures return zero, with no runtime output containing loader errors
or private paths. The host should use a generic unavailable-library message.
Check the call handle before reading the result. A zero handle signifies
failure, while status 2 or 3 is a completed checked call with a zero value.
The program still owns the result after unloading the adapter.

Run `python3 tests/stage6-pair-origin.py` for the focused local fixture.
It builds a temporary dependency and adapter, checks refusal of missing or
inherited exports and recovers from filling the resource table. The Linux
cases also reject wrong ELF tag width and a data export in the call slot.
The positive producer deliberately writes a value even on failure so the
test can verify fault redaction. For a real Runelle consumer on Linux x64,
run `python3 tests/stage6-pair.py /absolute/path/to/rc6_3` with the matching
trusted compiler.
