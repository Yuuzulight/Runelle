# Bounded ASCII CSV lexical validation

`stdlib/csv.runelle` is a standalone pure scalar library for a strict ASCII
subset of CSV field/record syntax, inspired by the public grammar in
[RFC 4180, section 2](https://www.rfc-editor.org/rfc/rfc4180.html). It is
not a full RFC-compliance claim, field decoder, row parser, spreadsheet
importer or schema/approval/security check.

Accepted lexical choices:

- Comma separates fields outside quotes. An empty input is accepted,
  as are empty fields/records, including a final empty field after a comma.
- CRLF separates records outside quotes, including optional final CRLF.
  CR or LF alone is invalid outside quotes; a truncated final CR fails.
- A double quote may open a field only at its first byte. A quoted field
  may contain raw CR, LF, commas, or doubled quotes. After a closing quote,
  only a comma, CRLF, end of input, or the second quote of an escape is valid.
  Spaces after the closing quote are rejected; spaces within a field are data.
- Ordinary printable ASCII bytes (32..126) are accepted except that comma
  and double quote have their lexical meanings. Other control bytes, TAB,
  DEL, and **all non-ASCII bytes** are rejected, even inside quotes. The
  module neither decodes nor validates UTF-8; a future separately qualified
  Unicode profile would need UTF-8 validation across chunk boundaries.
  A Chinese-language CSV or UTF-8 BOM is not accepted by this ASCII profile.
- The caller supplies a complete snapshot. No equal-column-count, header,
  required-field, formula-injection, numeric or data-meaning check is made.
  Lexically valid input may still violate application or spreadsheet policy.

## API

| Export | Meaning |
|---|---|
| `csv_init() -> Int` | Begin a fresh lexical stream. |
| `csv_step(s:Int,b:Int) -> Int` | Validate/advance one unsigned byte. |
| `csv_finish(s:Int) -> Bool` | True only if ending in a complete lexical state. |
| `csv_field_break(s:Int,b:Int) -> Bool` | True only on a delimiter comma outside quotes. |
| `csv_record_break(s:Int,b:Int) -> Bool` | True only on the LF completing a CRLF record delimiter outside quotes. |

Pass the state returned by the previous step, starting with `csv_init`.
Break predicates inspect the state **before** the byte is advanced; they
do not split or emit fields and do not certify the rest of the document.
State codes are implementation tokens: 0 start, 1 unquoted, 2 quoted,
3 possible closing quote/escape, 4 awaiting LF, -1 rejected. Invalid state
integers and out-of-range byte integers fail closed, and rejected state
is sticky. A caller must not fabricate a state to claim earlier input
was checked.

```runelle
program input Bytes
import csv.csv_init
import csv.csv_step
import csv.csv_finish
fn feed(s:Int,i:Int)->Int { return csv_step(s,byte(input(),i)) }
return csv_finish(repeat(length(input()),csv_init(),feed))
```

```sh
node cli.js run-modules stdlib/examples/csv.runelle --input INPUT_FILE stdlib/csv.runelle
node --test stdlib/csv.test.js
```

The host opens only the identified input file, and the entry retains the
256-byte snapshot limit and shared 10,000 expression fuel. Representative
256-byte ASCII cases are covered; no unbounded stream, bulk file parser,
or throughput promise. The module exports only Int/Bool, owns no input,
and cannot read a file, network, clock or host callback. No package
manager edits: an offline manifest can declare `stdlib: ["csv"]` and
pin the module digest using the existing package flow.

Tests compare the actual interpreter with a separate bounded grammar
matcher over every single byte, 810 short punctuation combinations, seeded CSV rows and corrupt/arbitrary sequences, invalid
states and lexical break behavior. Native/Wasm module code generation
and module proof/replay remain rejected on the current main branch.
This is an interpreter library only, not a production migration.
