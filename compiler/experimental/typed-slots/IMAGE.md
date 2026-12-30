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

Only the replay command runs images. It accepts only an optional --pairs selector and no supplied artifacts and requires Linux /proc/self/fd plus an executable temporary filesystem. image-pins.json contains source and ordinary and optimized object SHA-256 values taken from the da99af44e947cf2771392444b199fc17f158ae76 source gate. Thirteen pinned examples include digit, pick, sum, geis/invoke, weave, signed minimum, branch laziness, first faults, invalid count, final-fuel success and failed charges. Each API and separate stdin command build must reproduce the same image derived from the pinned object. Only after comparison is a fresh private file written. The runner opens it read-only, unlinks it, rechecks the complete bytes and invokes the same inode by inherited descriptor. Both observations must match the original and optimized typed evaluator and the hosted source outcome.

The negative tests exercise missing or unsupported tools and damaged link output without executing corrupted bytes. They flip one bit at each byte position of a sample image and reject truncation and extensions. The fixed corpus establishes bounded evidence only. This gate does not accept untrusted images or claim a sandbox for arbitrary programs. The earlier variable-budget evidence belongs to the object gate. No release, CLI switch or cross-platform qualification follows from these tests.

## Two-site qualification

    out=$(mktemp)
    echo 'system art s(x:Int,i:Int)->Int{return add(x,i)} art outer(x:Int,i:Int)->Int{return repeat(i,x,s)} return repeat(5,10,outer)' | node compiler/experimental/typed-slots/image.js linux-x64 --two-repeats --optimize > "$out" && readelf -Wl "$out"
    node compiler/experimental/typed-slots/image-proof.js --pairs

The source command above builds only. The fixed replay runs the example as “optimized inner step” and checks 20 with 9,952 units remaining on both calls. Omit --optimize for ordinary lowering. buildPairImage(source,target,optimize) selects the same [bounded profile](LINUX_PAIRS.md). The source-only boundary, driver, linker and whole-image check are identical to buildImage. No third site or recursion is accepted. The variable-budget object proof remains separate.

The replay checks all 22 sources from ../typed-wasm/pair-cases.js in both modes. image-pair-pins.json records their source and object digests from the 216d5b39fdd2b032525452738d17981ca0fd843b Linux qualification. Expected image digests were computed from those checked objects with image-check.js before the linker run. image-hashes.json records the 26 historical image digests in image-pins.json order, plain then optimized, from the 52a16cf75a8a1a7f992c1eca42b6e21e33b324bb replay. Every image must match its digest and expected bytes before execution. Fixture outcomes and hand-counted charges are checked independently of the native output. For example, nested success and exhaustion both leave zero but return true and Limit respectively. Invalid inner count returns Limit with 9,994 remaining.

### Combined review dependencies

Use the existing #219 → #244 → #250 → #252 ancestry. The #244 source checker, typed validator and evaluator, bridge/snapshot-probe.S, bridge/snapshot-elf.js and image-check.js are required. #252 supplies lowerRepeatPair in typed-slots/index.js and the fixed Wasm source fixtures. Apply the Linux object commit 216d5b3 before this image change. Preserve the numbered assembler labels, source-command argument handling, pre-fold checks and final planner. No production dispatcher, new linker ABI, Windows runner, Wasm runtime or self-host compiler is required to build an image. If a combined tree changes the source conversion, optimizer, ABI, driver or layout, replay the object and image gates against the original pins before accepting it.
