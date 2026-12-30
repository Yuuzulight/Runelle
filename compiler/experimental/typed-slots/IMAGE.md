# Static typed scalar qualification images

From the trusted checkout root on Linux x64 with Node 24 and GNU binutils, build a complete static image into a fresh file and inspect it.

    out=$(mktemp) && node compiler/experimental/typed-slots/image.js linux-x64 --optimize < sum.runelle > "$out" && readelf -WlS "$out"

This is an explicit build-only companion to [source.js](SOURCE.md). It accepts the same bounded UTF-8 stdin, host and target, with optional --optimize. It writes the verified ELF bytes on stdout. A compilation or verification refusal exits nonzero before writing image bytes. Use a fresh destination since shell redirection can create or truncate a file and an I/O error can interrupt delivery. The in-memory API returns the checked language type separately.

    const {buildImage} = require('./compiler/experimental/typed-slots/image');
    const {image,type} = buildImage('system return add(40,2)','linux-x64');

There is no binary input, runner flag, user path, tool override, module map or fallback. The ordinary CLI, Windows offline proof and production Rust and Wasm paths are unchanged. The source checker and pre- and post-optimization profile checks in source.js remain authoritative. This is a binary qualification protocol. The ordinary CLI's application protocol and packaging gates remain open.

## Link contract

The trusted /usr/bin tools are GNU as, objcopy, readelf and ld, with fixed arguments, private temporary files, a restricted child environment and timeouts. An unrecognized tool banner, failed tool or different output layout fails closed. These checks assume a trusted checkout, Node, kernel and installed tools. They do not authenticate the toolchain.

1. Compile the source to the checked ET_REL object. Reparse it, verify the scalar tree, derive and validate typed IR again and traverse definitions independently of the slot planner. The existing textual oracle is shared with linux-proof.js. Only fixed mnemonics, numeric labels and validated numbers reach GNU as. Reject reference relocations and verify every object byte against the reference text and closed ELF layout.
2. Hash-check the existing bridge/snapshot-probe.S and take only its original TRACE=0 _start through the size directive. A ten-byte adapter at offset 83 loads EDI with 10,000 and tail-jumps to runelle_slots at offset 96. The snapshot reader, data frame and trace paths are excluded. This reuses the trusted static driver without linking a runtime library or allowing host capabilities.
3. Link with a fixed script using GNU ld. Independently construct every expected byte using the bridge/snapshot-elf.js driver encoding, explicit adapter bytes and alignment, the reference text and fixed ELF fields. Compare exact length and contents including all unused padding and section metadata. The ELF64 ET_EXEC has entry 0x401000, one RX PT_LOAD at file offset 4096 and a non-executable RW GNU stack. No interpreter, dynamic loader, imports, relocations, other loadable segments or trailing bytes are admitted.
4. The driver checks RSP after each of two calls, then writes one 32-byte stdout record and exits. Each 16-byte half holds a signed little-endian 64-bit result or positive Overflow, Division or Limit tag (2147483648 through 2147483650), then an unsigned 64-bit remaining budget. Both calls start with 10,000 units. There are no runtime reads. Language faults are records, distinct from process failures.

## Fixed replay

    node --test compiler/experimental/typed-slots/*.test.js compiler/pure-emission.test.js compiler/scalar.test.js typed-ir-abi-diff.test.js
    node compiler/experimental/typed-slots/image-proof.js

Only the replay command runs images. It accepts no arguments or supplied artifacts and requires Linux /proc/self/fd plus an executable temporary filesystem. image-pins.json contains source and ordinary and optimized object SHA-256 values taken from the da99af44e947cf2771392444b199fc17f158ae76 source gate. Thirteen pinned examples include digit, pick, sum, geis/invoke, weave, signed minimum, branch laziness, first faults, invalid count, final-fuel success and failed charges. Each API and separate stdin command build must reproduce the same image derived from the pinned object. Only after comparison is a fresh private file written. The runner opens it read-only, unlinks it, rechecks the complete bytes and invokes the same inode by inherited descriptor. Both observations must match the original and optimized typed evaluator and the hosted source outcome.

The negative tests exercise missing or unsupported tools and damaged link output without executing corrupted bytes. They flip one bit at each byte position of a sample image and reject truncation and extensions. The fixed corpus establishes bounded evidence only. This gate does not accept untrusted images or claim a sandbox for arbitrary programs. The earlier variable-budget evidence belongs to the object gate. No release, CLI switch or cross-platform qualification follows from these tests.
