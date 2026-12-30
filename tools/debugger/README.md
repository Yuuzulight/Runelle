# Experimental scalar trace inspector

Start the standalone command from the repository root.

```sh
node --permission --allow-fs-read=. tools/debugger/stdin.js
```

Paste one JSON string containing the complete Runelle source, including
the surrounding quotes. Use `\n` for line breaks. Then send a command
per line. This sample stops twice in the same function with different
parameter values, steps into an argument, rewinds, and finishes with 3.

```text
"system\nart tick(total:Int,i:Int)->Int {\n  return add(total,i)\n}\nreturn repeat(3,0,tick)"
break 3
continue
continue
step
back
clear
continue
quit
```

The inspector checks the whole program and records **one complete run**
in memory with the Runelle profiler before responding. Commands move
a cursor through that fixed execution. They cannot suspend a live
runtime, change variables, evaluate expressions or call a host. The
inspector accepts no paths. The regular CLI, certificate replay and
profiler output do not require debugger settings.

## Commands

| Command | Behavior |
| --- | --- |
| `inspect` | Show the current stop again. |
| `step` | Advance to the next expression visit or the terminal result. |
| `back` | Move back one visit, including from a result or fault. |
| `break 3` | Select the first expression visited on line 3 as the single breakpoint. |
| `break 3:10` | Select the visited expression starting at that exact position. |
| `clear` | Remove the breakpoint. |
| `continue` | Advance to the next visit to that expression, or the end. |
| `quit` | Close immediately. EOF also ends the session. |

Each input line gets one JSON reply. A `paused` reply describes the
expression **before** its fuel charge. `step` counts completed charges.
`fuel` is the remaining budget at that point. Lines and UTF-16 columns
start at one. `function` is null at the root. `locals` lists only the
current frame's checked Int and Bool parameters. For a repeat callback
these include its accumulator and index.

A `done` reply contains the final value. A `fault` reply identifies the
first failing operation and its frame after charged visits. For exhaustion,
it identifies the visit that could not be charged. A runtime fault is an
inspectable outcome, so the process can still exit successfully. Unvisited
branches and contract clauses have no breakpoint sites. A bad command or
missing site returns an error without moving the cursor or replacing a
breakpoint.

## Limits

Only standalone `program` and `system` sources accepted by `parseScalar`
are supported. Jobs, imports, byte inputs, strings, nominal data,
collections, constants, traits and generics are excluded. The ordinary
8192 UTF-16 source limit and 10000 fuel budget apply. The trace holds at
most 10000 charged visits plus one failure location. The source frame
allows 49155 bytes and command frames allow 64 bytes, counting a trailing
CR but excluding LF. The session allows 1024 commands. Invalid source,
bad UTF-8, oversized frames, extra CLI arguments or exceeding the command
budget close the session with exit code 1.
