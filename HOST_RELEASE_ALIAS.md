# Contextual host-job ownership alias: `release`

In a host job that has already opted into themed syntax with a parsed `art`
declaration or `bind` statement, `release binding` is a spelling of
`drop binding`. For example:

```runelle
job reclaim(input: Host.Read<Text>) -> Result<Owned<PrivateText>, Fault>
limit { elapsed = 2s, live = 3B, calls = 2, tokens = 0 } {
  bind first = await input.read(max = 3B)?
  release first
  bind second = await input.read(max = 3B)?
  return Ok(move second)
}
```

The same program can instead use `let` and `drop` in classic syntax;
`drop` is also valid in themed jobs. A later `bind` cannot retroactively
enable an earlier `release` statement. Using `art`, `bind` or `release` as
an identifier does not opt into additional syntax. `release` remains an
ordinary identifier in declarations, grant names, call positions and
ownership arguments, including `release release` after a binding named
`release` in a themed job.

The checker emits the existing `drop` operation with exactly the same
slot, statement location, ownership checks and diagnostics. The host
runner and Rust/Wasm generation use their existing slot release path:
the occupied UTF-8 bytes are released; no capability, host call,
permission, or new runtime operation is introduced. A moved or already
dropped binding still raises `OWN02` with its prior drop/move location.

This is only a contextual host-job statement alias. It is not a CLI
subcommand, scalar expression, implicit destructor, permission revocation,
or new lifetime rule. It does not add a new native compiler instruction.
