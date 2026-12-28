# Deterministic Build Provenance and Ledger

`bootstrap/provenance.js` implements portable, deterministic build provenance
ledger generation and fail-closed verification in pure Node.

## Determinism and Canonical Form

- **Sorted keys:** `canonicalizeJson` serializes all JSON objects with keys
  sorted lexicographically and zero insignificant whitespace.
- **Relative POSIX paths only:** Every source, stage, input, and artifact path
  must be a normalized relative POSIX path (no leading `/`, no `~`, no Windows
  drive prefixes, no backslashes `\`, no `.` or `..` traversal segments, no
  empty `//` segments, no control characters).
- **Zero host leaks or wall-clock time:** No timestamps, usernames, hostnames,
  or absolute host paths are permitted anywhere in the schema.
- **Strict RFC 8259 parsing:** `parseStrictJson` enforces strict UTF-8 decoding
  (rejecting invalid byte sequences, UTF-8 BOM, and lone surrogates), RFC 8259
  grammar, a 32-level nesting cap, a 1 MiB default payload cap, and recursive
  duplicate-key rejection at every object depth.

## Ledger Schema (`runelle.provenance.v1`)

Exact top-level keys (missing or extra unchecked keys fail closed):

- `schema`: `"runelle.provenance.v1"`
- `sources`: canonically sorted unique list of `{ path, sha256, bytes }`
- `stages`: ordered unique compiler-stage records
  `{ name, path, sha256, bytes, inputs, output }`
- `artifacts`: canonically sorted unique list of
  `{ path, kind, stage, sha256, bytes }` where `stage` matches a declared stage
- `verification`: explicit target verification matrix with exact keys:
  - `darwin-arm64`: `{ status, scope }` (marked `"verified"` for interpreter
    and static pre-link validation runs on Apple Silicon `arm64`)
  - `darwin-x86_64`: `{ status, scope }` (explicitly marked `"unverified"` when
    not executed on `x86_64` Darwin)
  - `windows-x64-msvc`: `{ status, scope }` (explicitly marked `"unverified"`
    when Windows x64 MSVC linking/execution has not been run on this host)
- `ledgerSha256`: lowercase 64-hex SHA-256 over the canonical JSON of the five
  content fields (`artifacts`, `schema`, `sources`, `stages`, `verification`).

## Verification Guarantees

`verifyLedger(rawBytes, options)` fails closed on:

- Empty or oversized payloads (`EmptyPayload`, `OversizedPayload`)
- Invalid UTF-8 bytes, BOM, or lone surrogates (`InvalidUtf8`)
- Malformed JSON, trailing data, or excessive depth (`MalformedJson`, `JsonDepth`)
- Duplicate keys at any object level (`DuplicateKey`)
- Missing required fields or extra unchecked fields (`MissingField`, `ExtraField`)
- Non-relative or traversal paths (`InvalidPath`)
- Invalid digests, verification statuses, or broken stage links
  (`InvalidDigest`, `InvalidStatus`, `StageReference`)
- Tampered digests, byte counts, or verification statuses (`DigestMismatch`)
- Non-canonical formatting when `{ requireCanonical: true }` (`NonCanonicalJson`)
- On-disk or in-memory artifact/source mismatch when `rootDir` or `files` is
  supplied (`FileDigestMismatch`)
