# Offline statistics staging trial

From a trusted checkout on Windows x64 or Linux x64, use Node 22+ and
an existing private parent directory. The destination must be new.

```sh
node tools/statistics/stage.js "../Runelle statistics"
cd "../Runelle statistics"
node cli.js experimental-statistics examples/statistics/digits.runelle --input examples/statistics/sample.txt stdlib/ascii.runelle stdlib/bounds.runelle
```

Expect `bytes=10 digits=4 digitSum=12`. Use `run-modules` in place of
`experimental-statistics` for the ordinary interpreter. The native path
keeps the pinned source graph, regular 0–256 byte input and the original
host checks. Install trusted local MSVC x64 tools and Windows SDK in
standard locations on Windows, or GNU binutils in `/usr/bin` with an
executable local `/tmp` on Linux. No tools are fetched or bundled.

The copy contains 23 shared files plus six Linux files or nine Windows
files. Move it as a unit on the same host. Staging checks the SHA-256
inventory before writing and verifies the copied bytes. The inventory
assumes the staging tool and checkout are trusted. Keep the copy private
and trusted after staging. Only the statistics commands and the example's
interpreter path are qualified here. Other CLI features may need files
that are absent. Existing installation profiles remain separate.

Run `node --test tools/statistics/stage.test.js` from the checkout to
exercise the copy after relocation, refusals and integrity checks.
