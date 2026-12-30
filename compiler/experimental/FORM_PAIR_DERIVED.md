# PairInput2 private source-derived transport

This opt-in Linux x64 experiment extends draft #226 at
0bb853701e8d0d089d743d5637fcc2dd90efe1da. The two PairInput1 codecs
and their 20-byte payloads remain separate. The new codec derives its
identity from checked source without a registry of approved type names.

## Contract

The host chooses a trusted pure source before taking any data. Its
PairInput2 IR must verify and declare exactly one flat nominal record
with two ordered Int or Bool members, a collection of that record and
a collection of Int, in that order. Both working capacities are eight.
Names are ASCII identifiers of at most 24 characters. The source must
satisfy the existing checked Bytes and pair iteration constraints.
The stack validator derives collection and field offsets independently
from parser declarations. The private harness compiles only its fixed
fixtures and checks the complete source binding including callback bodies.

The descriptor D is the ASCII JSON serialization of those three layout
rows with no whitespace. For the parcel example it is

    [["Parcel",[["active","Bool"],["weight","Int"]]],["Parcels","Parcel",8],["Totals","Int",8]]

The existing 264-byte owned snapshot holds an outer version 1 and
length 20 + |D| in two little-endian u32s, followed by this payload.

| Payload bytes | Meaning |
| --- | --- |
| 0–3 | Version 2, descriptor byte length, capacity 2, live count 0–2 |
| 4–11 and 12–19 | Two ordered scalar words per slot |
| 20 onward | Exact D, at most 236 bytes |

Every word is little-endian Int32. A Bool word must be 0 or 1. Unused
slots and the outer suffix must be zero. The host compares the descriptor
byte for byte before making the owned data available. It never parses
received names, selects code by payload, or accepts a callback from input.
Identity describes these declarations and does not authenticate a producer
or identify a function body. The ordinary source still implements the
record constructor and field reads. This experiment does not generate
arbitrary source adapters or expose a public typed input ABI.

## Reproduction

From the checkout root with Node, cc and GNU binutils on Linux x64

    node cli.js check compiler/experimental/parcel-input.runelle
    node -e "const fs=require('node:fs'),s=fs.readFileSync('compiler/experimental/parcel-input.runelle','utf8');const {pack}=require('./compiler/experimental/form-pair-input').derive(s);fs.writeFileSync('parcel.bin',pack(true,12,true,7).slice(8,119),{flag:'wx'})"
    node cli.js run compiler/experimental/parcel-input.runelle parcel.bin
    node --test --test-name-pattern=PairInput compiler/experimental/form-{native,pair-derived,pair-input,span-input}.test.js

The CLI runs ordinary Bytes source and returns 20. It does not enforce
the private transport. The native host independently rebuilds D and
the Bool mask from the parser, validates lengths, bytes and padding,
and uses the existing by-value probe. Reference assembly, object and
linked symbol checks run before fixed synthetic execution.

Six layouts exercise all four ordered kind combinations, same-size
renaming, reversed order, and the previous Reading and Span cases.
Thirteen programs across 201 program/frame combinations give 1,407
hosted comparisons and 29,709 native comparisons. Checks include
cross-schema rejection, all 264 byte positions on empty frames, high
bits of Boolean words, detached copies, budget thresholds, overflow,
bounds, division, old receivers and early faults. PairInput1 remains
qualified independently.
