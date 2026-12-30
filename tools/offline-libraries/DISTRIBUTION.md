# Optional CPU tensor and PCM16 library archive

Use Node 22.13 or later. This local recipe builds a separate package.
It does not change the Runelle CLI, its installers, PATH or package
registry. Use a trusted checkout and a private local directory under
your control. Keep other processes from modifying it during use.
No elevated privileges or network are needed.

## Build on a trusted machine

From the checkout root, with a new output filename, run

    node tools/offline-libraries/archive.cjs build libraries.rnl
    node tools/offline-libraries/archive.cjs verify libraries.rnl

For offline use, take the archive and a trusted copy of
`tools/offline-libraries/archive.cjs`. Check the tool against a separate
trusted checkout before running it. Keep LF line endings. Use
`sha256sum` on Linux, `shasum -a 256` on macOS or
`Get-FileHash -Algorithm SHA256` in PowerShell.

| File | SHA-256 |
| --- | --- |
| archive.cjs | `044bd298da66841eb0f4bd9109c0751838e334f33c23d4358b49f4c746947a98` |
| libraries.rnl | `3a899e39cb233064f0e19daf681d854d21dbba1d32f498cfa81afcba9dfc94e3` |

This is a fixed 59,661-byte uncompressed archive. It contains the ASCII
line `Runelle offline libraries v1` with LF, the exact 628 bytes of
[SHA256SUMS.txt](SHA256SUMS.txt), one LF and the seven files in manifest
order (53, 29744, 15520, 4683, 1996, 321 and 6686 bytes).
There are no timestamps, host paths or machine-specific fields.
The reader accepts only this pinned revision. A hash detects changes
relative to a trusted copy. It gives no independent publisher identity.

## Install and use offline

From the private directory containing both files, choose a new directory
under an existing parent. Keep your own files outside the install.

    node archive.cjs verify libraries.rnl
    node archive.cjs install libraries.rnl "CPU and WAV"
    node archive.cjs check "CPU and WAV"
    cd "CPU and WAV"
    node -e "const t=require('./runtime/tensor');console.log(t.reduce(t.Tensor.vector([2,3]),'sum',{axis:0}).toArray())"
    node -e "const w=require('./runtime/wav');console.log(w.decodeWav(w.encodeWav([-1,0,1])).length)"
    cd ..

Expect `[ 5 ]` and `3`. The installed [binary converter](../../runtime/wav/README.md)
also works with binary-safe pipes. For example, from inside the install
in a POSIX shell, use a complete nonempty stereo block and new output names.

    node runtime/wav/cli.js encode-pcm16 48000-stereo < ../input.pcm > ../block.wav
    node runtime/wav/cli.js decode-pcm16 48000-stereo < ../block.wav > ../output.pcm
    cmp ../input.pcm ../output.pcm

Use binary-safe subprocesses on Windows. No audio device, Python, compiler
or Runelle interpreter is needed for the JS libraries. The included
sum-block.runelle example requires a separate interpreter. Checkout-only
test commands in the library READMEs require the full source.

## Relocation and removal

Move the entire install including RUNELLE-LIBRARIES.sha256. Keep the
trusted archive tool outside it. Check the new path before each use.
Direct Node imports and the converter do not automatically verify bytes.

    node archive.cjs check "CPU and WAV"
    node archive.cjs remove "CPU and WAV"

Removal checks all names and bytes before unlinking only known entries.
Keep the archive and tool for reinstalling into a fresh directory.
If a check fails, stop using that copy. Preserve user files separately,
inspect the damaged tree manually and use a new directory for recovery.
The tool refuses overwrites, extra entries, linked payloads and altered
files. A filesystem interruption may require manual cleanup.

From the trusted checkout run `node --test tools/offline-libraries/archive.test.js`
for the reproducibility, relocation, refusal and removal tests.
