# Runelle language server

Run `node cli.js lsp` over stdio. The server uses full-document sync and
advertises `definitionProvider` during initialization.

Set `initializationOptions.documentFormatting` to `true` for optional
[open-buffer formatting](../format/README.md#format-an-open-editor-buffer).
Clients must discard replies if the buffer has changed.

## Go to Definition

Open `examples/system/hero.runelle` and place the cursor on `power` or
`Hero` in the final return expression. Go to Definition selects the
name in the corresponding `art` or `form` declaration. Positions are
zero-based UTF-16 line and character pairs. Classic `fn` and `struct`,
generic calls and constructors with or without `generate` are supported.

On the same example, follow the `Hero` annotation in `power` to the form,
or `level` in `hero.level` to its field. Each step in a chain such as
`wand.core.level` uses the checked type of its receiver. Annotations for
local forms, enums and collections and concrete arguments like `Weapon`
in `choose<Weapon>` also link to their declarations.

For an imported function, open both `examples/system/main.runelle` and
`examples/system/math.runelle`. Select `twice` in either `access math.twice`
or the call inside `score` to jump to `export art twice`. Classic
`import` and `export fn` work the same way.

Navigation also works from checked `domain` and `module` buffers. With
`examples/modules/scoring.runelle` and `examples/modules/arithmetic.runelle`
open, follow `scale` in `score` to the export in arithmetic. From there,
follow `twice` to its private declaration in the same module.

Select a parameter use in an ordinary or generic function, or a payload
name in a match arm, to find its declaration in the current scope. In
`examples/system/greet.runelle`, follow `greeting` from the return statement
to its `bind` declaration or `input` from the read to the job parameter.
Job navigation also covers classic `let` bindings and helper parameters.
After a move, each name points to its own source binding.

The request checks the entire current program, module or job with the same
open dependencies used for diagnostics. A sibling module takes precedence
over a same-named module in another directory. The server returns a single
Location in the selected open buffer or null. It never opens a URI or
constructs a path from a module name. Imports of missing or private names
have no target. Invalid units, built-in types, generic type variables,
variant tags, constants, names inside string interpolation and implicit
contract results have no target.
Binding locations exist only for the duration of a definition request.

## Follow a repeat callback

Set `initializationOptions.repeatDefinitions` to the boolean `true` before
starting a session. Open this spell and use Go to Definition on `step` in
the last line.

```runelle
system
art step(x:Int,i:Int)->Int geis lt(i,9) { return add(x,i) }
return repeat(3,0,step)
```

The final argument links to the `art step` declaration. This also works
for classic `fn` callbacks and imported functions when their exporting
modules are open. Invalid programs and unavailable exports have no target.
This option affects only the final function name in a checked `repeat`.
Without it, ordinary call and binding navigation continue as before.

For optional syntax hints see [delimiter diagnostics](../delimiters/README.md).
