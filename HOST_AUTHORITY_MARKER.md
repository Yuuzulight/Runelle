# Contextual typed host-job authority marker

In a host job that actually opts into the existing themed dialect by an
`art` declaration or a `bind` statement, an existing modern Host capability
parameter may be spelled `authority name : Host.Read<Text>`, for example:

```runelle
job greet(authority input: Host.Read<Text>) -> Result<Owned<PrivateText>, Fault>
limit { elapsed = 2s, live = 64B, calls = 1, tokens = 0 } {
  bind greeting = await input.read(max = 64B)?
  return Ok(move greeting)
}
```

The marker may precede the body's actual `bind` opt-in; it cannot opt in by
itself. The exact four marked types are the existing `Host.Read<Text>`,
`Host.Read<Snapshot>`, `Host.Transform<Compare>` and
`Host.Notify<Completion>`. Marked legacy spelling, wildcard, unknown
types, duplicate names/operations and mismatched calls do not qualify.
Unmarked legacy parameters retain their existing behavior, including the
Folio attestation rule for legacy snapshots.

`authority:` (instead of `authority name:`) remains an ordinary parameter
identifier in classic syntax. Outside the verified marker token position,
the existing themed `authority` and `requires` rejection is unchanged,
including in pure programs. No ambient authority, new operation or
permission is acquired. The marker is erased into the same checked
capability parameter, required operations, instruction list and budgets.
The interpreter and Rust/Wasm code generation see the same checked plan
as the unmarked spelling. Every runtime dispatch still needs an actual
trusted host adapter, authorization, consent and target attestation as
before; denial/revocation, expiry, cancellation, leases and drain retain
their original behavior.

The marker does not introduce a pure-language effect, wildcard permission,
authority value, CLI command, fallback service or new native instruction.
